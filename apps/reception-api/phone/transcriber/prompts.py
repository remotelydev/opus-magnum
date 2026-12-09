"""Writes the Polish prompts Asterisk plays (8 kHz mono WAV) into the folder given as the only argument."""
import subprocess
import sys
import tempfile
import wave
from pathlib import Path

try:
    from piper_tts import PiperVoice
except ImportError:  # piper-tts before 1.9
    from piper import PiperVoice

PROMPTS = {
    "zapis": "Rozmowa z recepcją jest zapisywana w formie tekstu przez trzydzieści dwa dni. "
    "Szczegóły na stronie dentaplus kropka pe el ukośnik rodo. Łączę z recepcją.",
    "oddzwonimy": "Dzień dobry, tu gabinet DentaPlus. W tej chwili nie możemy odebrać. "
    "Mamy Pana lub Pani numer i oddzwonimy najszybciej, jak to możliwe. Do usłyszenia.",
    "zadzwon-pozniej": "Dzień dobry, tu gabinet DentaPlus. W tej chwili nie możemy odebrać, "
    "a numer jest zastrzeżony, więc nie oddzwonimy. Prosimy zadzwonić ponownie później. Do usłyszenia.",
}


def main(out_dir: str) -> None:
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    voice = PiperVoice.load("/voices/pl_PL-gosia-medium.onnx")
    for name, text in PROMPTS.items():
        with tempfile.NamedTemporaryFile(suffix=".wav") as raw:
            with wave.open(raw.name, "wb") as wav:
                voice.synthesize_wav(text, wav)
            subprocess.run(
                ["ffmpeg", "-loglevel", "error", "-y", "-i", raw.name, "-ar", "8000", "-ac", "1",
                 "-sample_fmt", "s16", str(out / f"{name}.wav")],
                check=True,
            )
        print(f"{name}.wav")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "/sounds")
