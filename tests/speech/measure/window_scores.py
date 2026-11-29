"""How well does a voiceprint of a few seconds find a known voice when another voice (a television)
is underneath? Prints, for several loudness differences, how the similarity to the enrolled
voiceprint is spread. The thresholds in server/utils/voice.ts for following a known voice
(KNOWN_GONE, KNOWN_FADED) were chosen from this.

Needs LibriSpeech dev-clean-2 at /libri and the voice model at /app/speaker.onnx; run it like
make_scene.py. The optional argument is the length of the clip in seconds (default 3).
"""
import glob, os, random, sys
import numpy as np, onnxruntime as ort, soundfile as sf, kaldi_native_fbank as knf

SR = 16000
random.seed(7)
sess = ort.InferenceSession("/app/speaker.onnx", providers=["CPUExecutionProvider"])

def emb(x):
    o = knf.FbankOptions(); o.frame_opts.dither = 0; o.frame_opts.samp_freq = SR; o.mel_opts.num_bins = 80
    fb = knf.OnlineFbank(o); fb.accept_waveform(SR, (x * 32768).tolist()); fb.input_finished()
    f = np.stack([fb.get_frame(i) for i in range(fb.num_frames_ready)]).astype(np.float32)
    f -= f.mean(0)
    e = sess.run(None, {"feats": f[None]})[0][0]
    return e / (np.linalg.norm(e) + 1e-9)

def load(p):
    x, sr = sf.read(p, dtype="float32"); assert sr == SR
    return x

def rms(x): return float(np.sqrt(np.mean(x ** 2)) + 1e-9)

root = "/libri/LibriSpeech/dev-clean-2"
speakers = {}
for spk in sorted(os.listdir(root)):
    files = [f for f in sorted(glob.glob(f"{root}/{spk}/*/*.flac")) if sf.info(f).duration >= 7]
    if len(files) >= 8: speakers[spk] = files
names = sorted(speakers)
print(len(names), "speakers with 8 or more utterances of 7 s or longer")
targets = names[:10]
W = int(float(sys.argv[1]) * SR) if len(sys.argv) > 1 else 3 * SR

def window(path, start_s=1.0, n=W):
    x = load(path); a = int(start_s * SR)
    return x[a:a + n]

res = {}
def add(key, v): res.setdefault(key, []).append(v)

for a in targets:
    files = speakers[a]
    enrol = np.mean([emb(load(f)[: 12 * SR]) for f in files[:4]], axis=0); enrol /= np.linalg.norm(enrol)
    others = [n for n in names if n != a]
    for f in files[4:8]:
        xa = window(f)
        add("known voice alone", float(emb(xa) @ enrol))
        for b in random.sample(others, 3):
            xb = window(random.choice(speakers[b]), 2.0)
            add("other voice alone", float(emb(xb) @ enrol))
            for sir in (10, 5, 0, -5, -10):
                g = rms(xa) / rms(xb) / (10 ** (sir / 20))
                add(f"known voice {sir:+d} dB against the other", float(emb(xa + g * xb) @ enrol))
            # the known voice comes in for the second half of the window, 5 dB louder than the other
            half = W // 2
            g = rms(xa) / rms(xb) / (10 ** (5 / 20))
            mix = g * xb.copy(); mix[half:] += xa[: W - half]
            add("other voice, then known voice joins at +5 dB for the second half", float(emb(mix) @ enrol))
            mix = g * xb.copy(); mix[W // 3:] += xa[: W - W // 3]
            add("other voice, then known voice joins at +5 dB for the last two thirds", float(emb(mix) @ enrol))

print(f"window {W / SR:.1f} s; cosine against the enrolled voiceprint")
print(f"{'condition':66s}    n   p10   p50   p90   >=0.45  >=0.52  <0.25  <0.30")
for k, v in res.items():
    v = np.array(v)
    print(f"{k:66s} {len(v):4d}  {np.percentile(v, 10):5.2f} {np.percentile(v, 50):5.2f} {np.percentile(v, 90):5.2f}   {np.mean(v >= 0.45):5.0%}   {np.mean(v >= 0.52):5.0%}  {np.mean(v < 0.25):5.0%}  {np.mean(v < 0.30):5.0%}")
