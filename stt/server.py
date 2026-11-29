"""Local speech-to-text server for What?

Protocol (WebSocket, path /ws):
  client -> server   binary frames of 16 kHz mono signed 16-bit little-endian PCM
  server -> client   JSON text frames:
                       {"type": "ready"}
                       {"type": "interim", "text": "..."}   words so far in the current utterance
                       {"type": "final",   "text": "...", "voiced": 2.4, "level": -27.1}
                                                            the finished utterance, seconds of speech
                                                            in it and its loudness in dBFS

With /ws?profile=tv utterances are cut shorter, which suits the unbroken speech
of a television or radio programme.

With /ws?speakers=1 a final message for an utterance with at least a second of
speech also carries "embedding" (so does an interim message once the utterance
has a second and a half of speech, so a caller can decide early whose voice it is): a 256-number voice fingerprint (WeSpeaker
ResNet34) that a caller can compare by cosine similarity to tell voices apart.
This server keeps no fingerprints and does not know who anyone is.

With /ws?speakers=1&recent=1 a caller can follow one voice through sound that
never pauses (someone talking over a television). Once an utterance is more
than four seconds long, its interim messages also carry:
                       "utterance": 7          which utterance this is
                       "recent": [...]         a fingerprint of only its last three seconds
                       "recent_voiced": 2.1    seconds of speech in those three
                       "recent_from": 5.184    where they begin, in seconds from its start
and the caller may send one kind of text frame:
                       {"type": "cut", "utterance": 7, "at": 5.184}
which ends that utterance at that point (it gets its final message as usual)
and carries on with what came after as the next one. A cut for an utterance
that has already ended does nothing.

With /ws?sounds=1 the last few seconds of audio are also checked once a second
for everyday sounds, and one is reported when it starts:
                       {"type": "sound", "label": "doorbell", "text": "Doorbell",
                        "alert": true, "score": 0.83}
"alert" marks sounds worth interrupting for (doorbell, smoke alarm, knocking,
a phone ringing, crying, something breaking, a siren, a car horn). The full
list and the rules are in sounds.py.

Audio is held in memory only for the utterance being recognised and is never
written to disk. A voice-activity detector (Silero) cuts the stream into
utterances; the recogniser (NVIDIA Parakeet through onnx-asr) is re-run on the
growing utterance to produce interim text, then once more for the final text.
"""
import asyncio
import json
import logging
import os
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from http import HTTPStatus

import kaldi_native_fbank as knf
import numpy as np
import onnxruntime as ort
from websockets.asyncio.server import serve
from websockets.exceptions import ConnectionClosed

import sounds

logging.basicConfig(level=logging.INFO, format="[stt] %(message)s")
log = logging.getLogger("stt")
# Health checks and model downloads are chatty at INFO.
for noisy in ("websockets", "websockets.server", "httpx", "huggingface_hub"):
    logging.getLogger(noisy).setLevel(logging.WARNING)

SAMPLE_RATE = 16000
FRAME = 512                      # Silero VAD window at 16 kHz (32 ms)
FRAME_MS = FRAME * 1000 / SAMPLE_RATE
VAD_CONTEXT = 64

MODEL_NAME = os.environ.get("STT_MODEL", "nemo-parakeet-tdt-0.6b-v2")
DEVICE = os.environ.get("STT_DEVICE", "auto").lower()          # auto | cuda | cpu
HOST = os.environ.get("STT_HOST", "0.0.0.0")
PORT = int(os.environ.get("STT_PORT", "8000"))
MODELS_DIR = os.environ.get("STT_MODELS_DIR", "/models")
VAD_PATH = os.environ.get("STT_VAD_MODEL", os.path.join(os.path.dirname(__file__), "silero_vad.onnx"))

SPEAKER_PATH = os.environ.get("STT_SPEAKER_MODEL", os.path.join(os.path.dirname(__file__), "speaker.onnx"))
SPEAKERS_ENABLED = os.environ.get("STT_SPEAKERS", "1") != "0"
SOUND_MODEL = os.environ.get("STT_SOUND_MODEL", os.path.join(os.path.dirname(__file__), "sound", "model.int8.onnx"))
SOUND_CLASSES = os.environ.get("STT_SOUND_CLASSES", os.path.join(os.path.dirname(__file__), "sound", "class_labels_indices.csv"))
SOUNDS_ENABLED = os.environ.get("STT_SOUNDS", "1") != "0"
EMBED_MIN_VOICED_S = 1.0
EMBED_MAX_S = 12.0
INTERIM_EMBED_MIN_VOICED_S = 1.5
# For clients that follow one voice through unbroken sound (someone talking over a
# television): interim results also carry a voiceprint of just the last few seconds.
RECENT_S = 3.0                   # how much of the end of the utterance it covers
RECENT_MIN_VOICED_S = 1.5        # ...of which at least this much must be speech
RECENT_MIN_BEFORE_S = 1.0        # not sent until the utterance has this much before that part

# Utterance cutting per profile: (pause that ends it, length after which a short pause ends it, hard cut).
PROFILES = {
    "tv": (400, 6.0, 12.0),
}

SPEECH_ON = float(os.environ.get("STT_VAD_ON", "0.5"))          # probability that starts an utterance
SPEECH_OFF = float(os.environ.get("STT_VAD_OFF", "0.35"))       # below this counts as silence
END_SILENCE_MS = int(os.environ.get("STT_END_SILENCE_MS", "600"))
LONG_UTTERANCE_S = float(os.environ.get("STT_LONG_UTTERANCE_S", "10"))   # after this, a short pause ends it
LONG_END_SILENCE_MS = 250
MAX_UTTERANCE_S = float(os.environ.get("STT_MAX_UTTERANCE_S", "20"))     # hard cut
MIN_VOICED_MS = 96                               # three VAD frames; short words like "No" matter
PREROLL_FRAMES = 10                                             # ~320 ms kept from before speech starts
INTERIM_EVERY_S = float(os.environ.get("STT_INTERIM_EVERY_S", "0.5"))

state = {"ready": False, "device": "cpu"}
recognizer = None
gpu = ThreadPoolExecutor(max_workers=1, thread_name_prefix="asr")
# The sound classifier runs on the CPU, on its own thread, so it never delays the words.
cpu = ThreadPoolExecutor(max_workers=1, thread_name_prefix="sound")
sound_tagger = None


def load_models():
    """Load the recogniser (GPU when available) and return it."""
    import onnx_asr

    available = ort.get_available_providers()
    want_cuda = DEVICE in ("auto", "cuda") and "CUDAExecutionProvider" in available
    if want_cuda and hasattr(ort, "preload_dlls"):
        # Load the CUDA/cuDNN libraries that came with the pip packages.
        try:
            ort.preload_dlls()
        except Exception as err:  # noqa: BLE001
            log.warning("Could not preload CUDA libraries: %s", err)

    # Download into a plain directory. ONNX Runtime refuses the symlinked
    # weight files of the Hugging Face cache layout.
    path = os.path.join(MODELS_DIR, MODEL_NAME.replace("/", "--"))

    model = None
    if want_cuda:
        try:
            model = onnx_asr.load_model(MODEL_NAME, path, providers=["CUDAExecutionProvider", "CPUExecutionProvider"])
            model.recognize(np.zeros(SAMPLE_RATE, dtype=np.float32), sample_rate=SAMPLE_RATE)
            state["device"] = "cuda"
        except Exception as err:  # noqa: BLE001
            if DEVICE == "cuda":
                raise
            log.warning("GPU start failed (%s); falling back to CPU.", err)
            model = None
    if model is None:
        model = onnx_asr.load_model(MODEL_NAME, path, quantization="int8", providers=["CPUExecutionProvider"])
        model.recognize(np.zeros(SAMPLE_RATE, dtype=np.float32), sample_rate=SAMPLE_RATE)
        state["device"] = "cpu"
    return model


def new_vad_session() -> ort.InferenceSession:
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 1
    opts.inter_op_num_threads = 1
    opts.log_severity_level = 3
    return ort.InferenceSession(VAD_PATH, sess_options=opts, providers=["CPUExecutionProvider"])


vad_session = None
SR_INPUT = np.array(SAMPLE_RATE, dtype=np.int64)


class Vad:
    """Per-connection Silero VAD state. One call per 512-sample frame."""

    def __init__(self):
        self.h = np.zeros((2, 1, 128), dtype=np.float32)
        self.context = np.zeros(VAD_CONTEXT, dtype=np.float32)

    def prob(self, frame: np.ndarray) -> float:
        x = np.concatenate((self.context, frame))[np.newaxis, :]
        out, self.h = vad_session.run(None, {"input": x, "state": self.h, "sr": SR_INPUT})
        self.context = frame[-VAD_CONTEXT:]
        return float(out[0][0])


def transcribe(audio: np.ndarray) -> str:
    text = recognizer.recognize(audio, sample_rate=SAMPLE_RATE)
    return str(text or "").strip()


speaker_session = None


def embed(audio: np.ndarray) -> list[float]:
    """Voice fingerprint of one utterance: 80-bin filterbank, mean-normalised, unit length."""
    audio = audio[: int(EMBED_MAX_S * SAMPLE_RATE)]
    opts = knf.FbankOptions()
    opts.frame_opts.dither = 0
    opts.frame_opts.samp_freq = SAMPLE_RATE
    opts.mel_opts.num_bins = 80
    fbank = knf.OnlineFbank(opts)
    fbank.accept_waveform(SAMPLE_RATE, (audio * 32768).tolist())
    fbank.input_finished()
    feats = np.stack([fbank.get_frame(i) for i in range(fbank.num_frames_ready)]).astype(np.float32)
    feats -= feats.mean(axis=0)
    vec = speaker_session.run(None, {"feats": feats[np.newaxis]})[0][0]
    vec = vec / (np.linalg.norm(vec) + 1e-9)
    return [round(float(v), 5) for v in vec]


def interim(audio: np.ndarray, voiced_s: float, want_embedding: bool, recent: tuple | None = None) -> dict:
    """`recent` is (sample where the last few seconds begin, seconds of speech in them), when wanted."""
    out = {"text": transcribe(audio)}
    if want_embedding and speaker_session is not None and out["text"] and voiced_s >= INTERIM_EMBED_MIN_VOICED_S:
        try:
            out["embedding"] = embed(audio)
            out["voiced"] = round(voiced_s, 2)
            if recent is not None:
                start, recent_voiced_s = recent
                out["recent"] = embed(audio[start:])
                out["recent_voiced"] = round(recent_voiced_s, 2)
                out["recent_from"] = round(start / SAMPLE_RATE, 3)
        except Exception as err:  # noqa: BLE001
            log.warning("Voice fingerprint failed: %s", err)
    return out


def finalize(audio: np.ndarray, voiced_s: float, want_embedding: bool) -> dict:
    out = {"text": transcribe(audio), "voiced": round(voiced_s, 2)}
    rms = float(np.sqrt(np.mean(np.square(audio)))) if len(audio) else 0.0
    out["level"] = round(20 * np.log10(max(rms, 1e-6)), 1)
    if want_embedding and speaker_session is not None and out["text"] and voiced_s >= EMBED_MIN_VOICED_S:
        try:
            out["embedding"] = embed(audio)
        except Exception as err:  # noqa: BLE001
            log.warning("Voice fingerprint failed: %s", err)
    return out


class Stream:
    """One listening session: cuts audio into utterances and recognises them."""

    def __init__(self, ws, speakers: bool = False, profile: str = "", sounds_wanted: bool = False, recent: bool = False):
        self.ws = ws
        self.speakers = speakers
        # Also describe the voice of the last few seconds, and accept "cut" requests.
        self.recent_wanted = recent and speakers
        # Everyday sounds: the last few seconds are kept and checked once a second.
        self.sounds_wanted = sounds_wanted
        self.recent = np.zeros(0, dtype=np.float32)
        self.heard_samples = 0           # all audio so far: the clock for sound announcements
        self.unchecked_samples = 0
        self.sound_jobs: asyncio.Queue = asyncio.Queue(maxsize=1)
        self.sound_tracker = sounds.SoundTracker()
        self.end_silence_ms, self.long_utterance_s, self.max_utterance_s = PROFILES.get(
            profile, (END_SILENCE_MS, LONG_UTTERANCE_S, MAX_UTTERANCE_S))
        self.vad = Vad()
        self.carry = b""                 # first half of a sample split across two messages
        self.pending = np.zeros(0, dtype=np.float32)
        self.preroll: deque[np.ndarray] = deque(maxlen=PREROLL_FRAMES)
        self.frames: list[np.ndarray] = []
        self.voiced: list[bool] = []     # for each frame of the utterance: was it speech?
        self.in_speech = False
        self.voiced_ms = 0.0
        self.silence_ms = 0.0
        self.utterance = 0               # id of the utterance being collected
        self.interim_len = 0             # frames covered by the last interim request
        self.jobs: asyncio.Queue = asyncio.Queue()

    def feed(self, data: bytes):
        # A sample is two bytes, and a message may end halfway through one.
        if self.carry:
            data = self.carry + data
        whole = len(data) & ~1
        self.carry = data[whole:]
        if not whole:
            return
        samples = np.frombuffer(data[:whole], dtype="<i2").astype(np.float32) / 32768.0
        if self.sounds_wanted:
            self._remember(samples)
        buf = np.concatenate((self.pending, samples)) if self.pending.size else samples
        n = len(buf) // FRAME
        for i in range(n):
            self._frame(buf[i * FRAME:(i + 1) * FRAME])
        self.pending = buf[n * FRAME:].copy()

    def _remember(self, samples: np.ndarray):
        """Keep the last few seconds for the sound classifier and ask for a check once a second."""
        window = int(sounds.WINDOW_S * SAMPLE_RATE)
        self.recent = np.concatenate((self.recent, samples))[-window:]
        self.heard_samples += len(samples)
        self.unchecked_samples += len(samples)
        if self.unchecked_samples >= sounds.EVERY_S * SAMPLE_RATE and not self.sound_jobs.full():
            self.unchecked_samples = 0
            self.sound_jobs.put_nowait((self.heard_samples / SAMPLE_RATE, self.recent.copy()))

    async def sound_worker(self):
        loop = asyncio.get_running_loop()
        while True:
            now, window = await self.sound_jobs.get()
            rms = float(np.sqrt(np.mean(np.square(window)))) if len(window) else 0.0
            if 20 * np.log10(max(rms, 1e-6)) < sounds.SILENCE_DB:
                continue
            scores = await loop.run_in_executor(cpu, sound_tagger.scores, window)
            for sound in self.sound_tracker.update(scores, now):
                await self.ws.send(json.dumps({
                    "type": "sound", "label": sound.label, "text": sound.text,
                    "alert": sound.alert, "score": round(scores[sound.label], 2),
                }))

    def _frame(self, frame: np.ndarray):
        p = self.vad.prob(frame)
        if not self.in_speech:
            self.preroll.append(frame)
            if p >= SPEECH_ON:
                self.in_speech = True
                self.frames = list(self.preroll)
                self.voiced = [False] * (len(self.frames) - 1) + [True]
                self.preroll.clear()
                self.voiced_ms = FRAME_MS
                self.silence_ms = 0.0
                self.interim_len = 0
            return

        self.frames.append(frame)
        self.voiced.append(p >= SPEECH_ON)
        if p >= SPEECH_OFF:
            self.silence_ms = 0.0
            if p >= SPEECH_ON:
                self.voiced_ms += FRAME_MS
        else:
            self.silence_ms += FRAME_MS

        seconds = len(self.frames) * FRAME / SAMPLE_RATE
        limit = LONG_END_SILENCE_MS if seconds >= self.long_utterance_s else self.end_silence_ms
        if self.silence_ms >= limit or seconds >= self.max_utterance_s:
            self._finish()

    def _finish(self):
        frames, voiced = self.frames, self.voiced_ms
        finished = self.utterance
        self.frames = []
        self.voiced = []
        self.in_speech = False
        self.voiced_ms = 0.0
        self.silence_ms = 0.0
        self.utterance += 1
        if voiced >= MIN_VOICED_MS:
            self.jobs.put_nowait(("final", finished, np.concatenate(frames), voiced / 1000))
        else:
            # A click or cough: clear any interim text that was shown for it.
            self.jobs.put_nowait(("final", finished, None, 0.0))

    def request_interim(self):
        """Queue an interim pass if there is new speech and the recogniser is idle."""
        if not self.in_speech or not self.jobs.empty():
            return
        if self.voiced_ms < MIN_VOICED_MS or len(self.frames) - self.interim_len < 8:
            return
        self.interim_len = len(self.frames)
        job = ("interim", self.utterance, np.concatenate(self.frames), self.voiced_ms / 1000)
        if self.recent_wanted:
            keep = int(RECENT_S * SAMPLE_RATE / FRAME)
            before = len(self.frames) - keep
            recent_voiced_s = sum(self.voiced[-keep:]) * FRAME_MS / 1000
            if before * FRAME >= RECENT_MIN_BEFORE_S * SAMPLE_RATE and recent_voiced_s >= RECENT_MIN_VOICED_S:
                job += ((before * FRAME, recent_voiced_s),)
        self.jobs.put_nowait(job)

    def command(self, raw: str):
        """A request from the client, as JSON text. There is one: {"type": "cut", "utterance": n, "at": seconds}."""
        try:
            msg = json.loads(raw)
            if isinstance(msg, dict) and msg.get("type") == "cut":
                self.cut(int(msg["utterance"]), float(msg["at"]))
        except (ValueError, TypeError, KeyError):
            pass

    def cut(self, utterance: int, at_s: float):
        """End the utterance in progress `at_s` seconds after it began, and carry on
        with what came after that as a new one. For when the voice has changed
        without a pause: the client can then treat the two parts differently."""
        if not self.recent_wanted or not self.in_speech or utterance != self.utterance:
            return  # it has ended by itself in the meantime
        at = int(round(at_s * SAMPLE_RATE / FRAME))
        if at <= 0 or at >= len(self.frames):
            return
        head, head_voiced_ms = self.frames[:at], sum(self.voiced[:at]) * FRAME_MS
        self.frames, self.voiced = self.frames[at:], self.voiced[at:]
        self.voiced_ms = sum(self.voiced) * FRAME_MS
        self.interim_len = 0
        self.utterance += 1
        if head_voiced_ms >= MIN_VOICED_MS:
            self.jobs.put_nowait(("final", utterance, np.concatenate(head), head_voiced_ms / 1000))
        else:
            self.jobs.put_nowait(("final", utterance, None, 0.0))

    async def ticker(self):
        while True:
            await asyncio.sleep(INTERIM_EVERY_S)
            self.request_interim()

    async def worker(self):
        loop = asyncio.get_running_loop()
        while True:
            kind, utterance, audio, voiced_s, *recent = await self.jobs.get()
            if kind == "interim":
                if utterance != self.utterance:
                    continue  # that utterance already ended; its final is queued
                message = await loop.run_in_executor(gpu, interim, audio, voiced_s, self.speakers, *recent)
                if utterance != self.utterance or not message["text"]:
                    continue
                if self.recent_wanted:
                    message["utterance"] = utterance  # so that a "cut" request can say which one it means
                await self.ws.send(json.dumps({"type": "interim", **message}))
            elif audio is None:
                await self.ws.send(json.dumps({"type": "final", "text": ""}))
            else:
                result = await loop.run_in_executor(gpu, finalize, audio, voiced_s, self.speakers)
                await self.ws.send(json.dumps({"type": "final", **result}))


async def handle(ws):
    path, _, query = ws.request.path.partition("?")
    if path != "/ws":
        await ws.close(1008, "Unknown path")
        return
    params = query.split("&")
    stream = Stream(
        ws,
        speakers="speakers=1" in params,
        profile="tv" if "profile=tv" in params else "",
        sounds_wanted="sounds=1" in params and sound_tagger is not None,
        recent="recent=1" in params,
    )
    tasks = [asyncio.create_task(stream.worker()), asyncio.create_task(stream.ticker())]
    if stream.sounds_wanted:
        tasks.append(asyncio.create_task(stream.sound_worker()))
    try:
        await ws.send(json.dumps({"type": "ready"}))
        async for message in ws:
            if isinstance(message, (bytes, bytearray)):
                stream.feed(bytes(message))
            else:
                stream.command(message)
    except ConnectionClosed:
        pass
    finally:
        for t in tasks:
            t.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)


def http(connection, request):
    """Plain HTTP health check on the same port; anything else upgrades to WebSocket."""
    if request.path == "/health":
        if state["ready"]:
            body = {"ok": True, "model": MODEL_NAME, "device": state["device"], "speakers": speaker_session is not None, "sounds": sound_tagger is not None}
            return connection.respond(HTTPStatus.OK, json.dumps(body) + "\n")
        return connection.respond(HTTPStatus.SERVICE_UNAVAILABLE, "loading\n")
    return None


async def main():
    global recognizer, vad_session, speaker_session, sound_tagger
    log.info("Loading %s (first start downloads the model; this can take several minutes)...", MODEL_NAME)
    loop = asyncio.get_running_loop()
    async with serve(handle, HOST, PORT, process_request=http, max_size=1 << 20, ping_interval=20, ping_timeout=30):
        vad_session = new_vad_session()
        if SPEAKERS_ENABLED and os.path.exists(SPEAKER_PATH):
            # Small and quick on the CPU; leaves the GPU to the recogniser.
            opts = ort.SessionOptions()
            opts.intra_op_num_threads = 2
            opts.log_severity_level = 3
            speaker_session = ort.InferenceSession(SPEAKER_PATH, sess_options=opts, providers=["CPUExecutionProvider"])
        if SOUNDS_ENABLED and os.path.exists(SOUND_MODEL):
            try:
                sound_tagger = sounds.Tagger(SOUND_MODEL, SOUND_CLASSES)
            except Exception as err:  # noqa: BLE001
                log.warning("Sound labels are off: the classifier did not load (%s).", err)
        recognizer = await loop.run_in_executor(gpu, load_models)
        state["ready"] = True
        log.info("Ready on %s:%s using %s.", HOST, PORT, state["device"])
        await asyncio.get_running_loop().create_future()


if __name__ == "__main__":
    asyncio.run(main())
