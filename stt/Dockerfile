# Local speech-to-text for What? (NVIDIA Parakeet through ONNX Runtime).
# Runs on an NVIDIA GPU when the container is given one, otherwise on the CPU.
FROM python:3.12-slim AS base

ENV PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PYTHONUNBUFFERED=1 \
    HF_HOME=/models \
    STT_PORT=8000

WORKDIR /app
COPY requirements.txt .
RUN pip install -r requirements.txt

# Silero voice-activity detector (MIT), about 2 MB.
ADD --chmod=644 https://github.com/snakers4/silero-vad/raw/v5.1.2/src/silero_vad/data/silero_vad.onnx /app/silero_vad.onnx
# WeSpeaker ResNet34-LM voice fingerprint model (trained on VoxCeleb, CC BY 4.0), about 25 MB.
ADD --chmod=644 https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/wespeaker_en_voxceleb_resnet34_LM.onnx /app/speaker.onnx
COPY server.py .

# The container's own tests, run as part of a build when asked for:
#   docker build --target test stt
# A normal build skips this stage.
FROM base AS test
COPY tests ./tests
RUN python -m unittest discover -s tests

FROM base

RUN useradd --create-home --uid 1000 stt && mkdir -p /models && chown -R stt:stt /models
USER stt
VOLUME /models
EXPOSE 8000

# The first start downloads the speech model into /models, so allow time.
HEALTHCHECK --interval=15s --timeout=5s --start-period=600s --retries=3 \
  CMD python -c "import os,urllib.request as u; u.urlopen('http://127.0.0.1:'+os.environ.get('STT_PORT','8000')+'/health', timeout=4)"
CMD ["python", "server.py"]
