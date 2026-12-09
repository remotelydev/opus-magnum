"""Transcribes reception calls that Asterisk recorded on tmpfs and deletes the audio.

Asterisk (recording-done.sh) leaves per call in /recordings/done:
  <id>-in.wav   what the caller said
  <id>-out.wav  what reception said
  <id>.json     {"callId", "startedAt", "endedAt"} (epoch seconds), written last
Each side is transcribed on its own (Polish, faster-whisper on the CPU), the turns are merged by time and
POSTed to reception-api /phone/transcripts, which encrypts and keeps them 32 days. The audio is deleted as
soon as the text exists (and anything left over after MAX_AGE_SECONDS); while reception-api cannot be
reached the text waits in memory only.

  python -I transcribe.py            watch the folder (container default)
  python -I transcribe.py FILE.wav   print the text of one file (test calls)
"""
import json
import os
import sys
import time
import urllib.error
import urllib.request
import wave
from datetime import datetime, timezone
from pathlib import Path

DONE = Path(os.environ.get("RECORDINGS_DIR", "/recordings")) / "done"
API = os.environ.get("PHONE_API", "http://127.0.0.1:8788")
KEY = os.environ.get("PHONE_API_KEY", "")
MODEL = os.environ.get("WHISPER_MODEL", "large-v3-turbo")
THREADS = int(os.environ.get("WHISPER_THREADS", "4"))
MAX_AGE_SECONDS = 3600
# Words the clinic's callers use that Whisper tends to get wrong.
PROMPT = "Gabinet stomatologiczny DentaPlus w Turku. Wizyta, higienizacja, skaling, piaskowanie, ząb, plomba, leczenie kanałowe, recepcja."

_model = None
# Transcribed but not yet accepted by reception-api: call id -> (next try, body). Kept in memory only.
_pending: dict[str, tuple[float, dict]] = {}


def model():
    global _model
    if _model is None:
        from faster_whisper import WhisperModel

        _model = WhisperModel(MODEL, device="cpu", compute_type="int8", cpu_threads=THREADS)
    return _model


def segments(path: Path) -> list[tuple[float, str]]:
    if not path.exists() or path.stat().st_size < 1000:
        return []
    found, _info = model().transcribe(
        str(path), language="pl", vad_filter=True, initial_prompt=PROMPT, condition_on_previous_text=False
    )
    return [(s.start, s.text.strip()) for s in found if s.text.strip()]


def wav_seconds(path: Path) -> float:
    try:
        with wave.open(str(path)) as w:
            return w.getnframes() / float(w.getframerate())
    except (wave.Error, OSError):
        return 0.0


def iso(epoch: float) -> str:
    return datetime.fromtimestamp(epoch, tz=timezone.utc).isoformat()


def post(body: dict) -> int:
    request = urllib.request.Request(
        f"{API}/phone/transcripts",
        data=json.dumps(body).encode(),
        headers={"content-type": "application/json", "x-phone-key": KEY},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return response.status
    except urllib.error.HTTPError as error:
        return error.code


def files_of(call_id: str) -> list[Path]:
    return [DONE / f"{call_id}{suffix}" for suffix in ("-in.wav", "-out.wav", ".json")]


def remove(call_id: str) -> None:
    for path in files_of(call_id):
        path.unlink(missing_ok=True)


def handle(meta_path: Path) -> None:
    meta = json.loads(meta_path.read_text())
    call_id = str(meta["callId"])
    if call_id in _pending:
        next_try, body = _pending[call_id]
        if time.time() >= next_try:
            deliver(call_id, body)
        return
    incoming, outgoing, _ = files_of(call_id)
    length = max(wav_seconds(incoming), wav_seconds(outgoing))
    if length < 1:
        remove(call_id)  # nobody answered: nothing was recorded
        return
    ended = float(meta["endedAt"])
    started = ended - length
    turns = [(at, "caller", text) for at, text in segments(incoming)]
    turns += [(at, "reception", text) for at, text in segments(outgoing)]
    turns.sort()
    body = {
        "callId": call_id,
        "startedAt": iso(started),
        "endedAt": iso(ended),
        "messages": [{"role": role, "text": text, "at": round(at, 2)} for at, role, text in turns],
    }
    incoming.unlink(missing_ok=True)  # the audio goes as soon as the text exists
    outgoing.unlink(missing_ok=True)
    deliver(call_id, body)


def deliver(call_id: str, body: dict) -> None:
    try:
        status = post(body)
    except (urllib.error.URLError, OSError):
        status = 503
    if 200 <= status < 300 or 400 <= status < 500:
        if status >= 400:
            print(f"{call_id}: reception-api refused the transcript ({status}), audio deleted", flush=True)
        remove(call_id)
        _pending.pop(call_id, None)
    else:
        print(f"{call_id}: reception-api answered {status}, will retry in a minute", flush=True)
        _pending[call_id] = (time.time() + 60, body)


def sweep() -> None:
    now = time.time()
    for path in DONE.glob("*"):
        if now - path.stat().st_mtime > MAX_AGE_SECONDS:
            path.unlink(missing_ok=True)
            _pending.pop(path.name.split("-")[0].removesuffix(".json"), None)
            print(f"{path.name}: older than {MAX_AGE_SECONDS} s, deleted", flush=True)


def watch() -> None:
    if not KEY:
        sys.exit("PHONE_API_KEY is missing")
    DONE.mkdir(parents=True, exist_ok=True)
    model()  # download and load once at start, not during the first call
    print(f"Watching {DONE} with {MODEL}", flush=True)
    while True:
        for meta in sorted(DONE.glob("*.json")):
            try:
                handle(meta)
            except Exception as error:  # one bad call must not stop the others
                print(f"{meta.name}: {error!r}", flush=True)
        sweep()
        time.sleep(3)


if __name__ == "__main__":
    if len(sys.argv) > 1:
        for _at, text in segments(Path(sys.argv[1])):
            print(text)
    else:
        watch()
