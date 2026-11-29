# Local speech-to-text for What? (NVIDIA Parakeet through ONNX Runtime).
# Runs on an NVIDIA GPU when the container is given one, otherwise on the CPU.

# Sound-recognition model: a small Zipformer trained on AudioSet by the k2 project
# (Apache 2.0, github.com/k2-fsa/icefall), as published for sherpa-onnx. 27 MB once unpacked.
FROM python:3.12-slim AS sound-model
ADD --checksum=sha256:07e2fafcdcbc461f2816188d9b0bbafced12584030cf67d5652e549ef256a2c6 https://github.com/k2-fsa/sherpa-onnx/releases/download/audio-tagging-models/sherpa-onnx-zipformer-small-audio-tagging-2024-04-15.tar.bz2 /tmp/sound.tar.bz2
RUN python -c "import tarfile; tarfile.open('/tmp/sound.tar.bz2').extractall('/tmp', filter='data')" \
 && mkdir /sound \
 && cd /tmp/sherpa-onnx-zipformer-small-audio-tagging-2024-04-15 \
 && mv model.int8.onnx class_labels_indices.csv test_wavs /sound/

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
# The model, its list of sound names, and a few short example recordings used by the tests (4 MB).
COPY --from=sound-model /sound /app/sound
COPY server.py sounds.py ./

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
