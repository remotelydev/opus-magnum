#!/bin/sh
# Run by MixMonitor when a reception call ends: moves both sides to done/ and writes the call's
# metadata last, so the transcriber only picks up finished calls. Audio lives on tmpfs only.
set -eu
id="$1"; started="$2"
tmp=/recordings/tmp; done=/recordings/done
rm -f "$tmp/$id.wav"
[ -f "$tmp/$id-in.wav" ] && mv "$tmp/$id-in.wav" "$done/"
[ -f "$tmp/$id-out.wav" ] && mv "$tmp/$id-out.wav" "$done/"
printf '{"callId":"%s","startedAt":%s,"endedAt":%s}\n' "$id" "$started" "$(date +%s)" > "$done/$id.json.part"
mv "$done/$id.json.part" "$done/$id.json"
