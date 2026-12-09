#!/bin/sh
# whisper.cpp server for the transcriber: Polish, large-v3-turbo (q5_0), Silero VAD, CPU only.
# Models are downloaded once into the whisper_models volume.
set -eu
M=/models
HF=https://huggingface.co
fetch() {
  if [ ! -s "$M/$1" ]; then
    curl -fL --retry 3 -o "$M/$1.part" "$2"
    mv "$M/$1.part" "$M/$1"
  fi
}
fetch ggml-large-v3-turbo-q5_0.bin "$HF/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin"
fetch ggml-silero-v6.2.0.bin "$HF/ggml-org/whisper-vad/resolve/main/ggml-silero-v6.2.0.bin"
SERVER="$(command -v whisper-server || echo /app/build/bin/whisper-server)"
exec "$SERVER" -m "$M/ggml-large-v3-turbo-q5_0.bin" -l pl -t "${WHISPER_THREADS:-8}" \
  --host 127.0.0.1 --port 8789 --convert --vad --vad-model "$M/ggml-silero-v6.2.0.bin"
