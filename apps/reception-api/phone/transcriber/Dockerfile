# Transcribes reception calls recorded by Asterisk (faster-whisper on the CPU, Polish), sends the text to
# reception-api (encrypted there, 32 days) and deletes the audio. Also makes the Polish prompts Asterisk plays.
FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir "faster-whisper==1.2.*" "piper-tts==1.9.*"
# Polish voice for the prompts (Piper, MIT). Replace sounds later with ElevenLabs recordings if wanted.
RUN mkdir -p /voices && cd /voices \
    && curl -fsSLO https://huggingface.co/rhasspy/piper-voices/resolve/main/pl/pl_PL/gosia/medium/pl_PL-gosia-medium.onnx \
    && curl -fsSLO https://huggingface.co/rhasspy/piper-voices/resolve/main/pl/pl_PL/gosia/medium/pl_PL-gosia-medium.onnx.json
ENV HF_HOME=/models PYTHONUNBUFFERED=1
COPY transcribe.py prompts.py /app/
WORKDIR /app
CMD ["python", "-I", "/app/transcribe.py"]
