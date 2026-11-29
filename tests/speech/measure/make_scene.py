"""Builds the sound for tests/speech/over-tv.test.ts: a "television" of other people's speech
that barely pauses, with one known person speaking over it four times, at several loudness
differences. Writes raw 16 kHz 16-bit audio and a note of who said what when.

It needs LibriSpeech (public-domain audiobooks read aloud, CC BY 4.0, not in this repository).
The small "dev-clean-2" set, 126 MB, is enough: https://www.openslr.org/resources/31/dev-clean-2.tar.gz
Run it where numpy and soundfile are installed, for example in the speech image:

    docker run --rm --user root -v "$PWD/tests/speech/measure:/s:ro" -v /path/to/unpacked:/libri:ro \
      -v /path/to/scene:/scene --entrypoint sh ghcr.io/ikluhsman/what-stt:main \
      -c "pip install -q soundfile; python -I /s/make_scene.py"

/libri must hold LibriSpeech/dev-clean-2; /scene receives the files. The optional argument is
the LibriSpeech speaker to use as the known voice (default 1272).
"""
import glob, json, os, random, sys
import numpy as np, soundfile as sf

SR = 16000
random.seed(11)
root = "/libri/LibriSpeech/dev-clean-2"
out = "/scene"

def load(p):
    x, sr = sf.read(p, dtype="float32"); assert sr == SR
    return x
def rms(x): return float(np.sqrt(np.mean(x ** 2)) + 1e-9)
def text_of(p):
    uid = os.path.basename(p)[:-5]
    for line in open(glob.glob(os.path.dirname(p) + "/*.trans.txt")[0]):
        if line.startswith(uid + " "): return line[len(uid) + 1:].strip().lower()
def pcm(x): return (np.clip(x, -1, 1) * 32767).astype("<i2").tobytes()
def trim(x):
    """Drop the quiet at both ends, so the television does not pause between its sentences."""
    loud = np.where(np.abs(x) > 0.02 * np.abs(x).max())[0]
    return x[max(0, loud[0] - 800): loud[-1] + 800]

speakers = {s: sorted(glob.glob(f"{root}/{s}/*/*.flac")) for s in sorted(os.listdir(root))}
known = sys.argv[1] if len(sys.argv) > 1 else "1272"
mine = [f for f in speakers[known] if 5 <= sf.info(f).duration <= 16]
enrol, spoken = mine[:6], [f for f in mine[6:] if sf.info(f).duration <= 9][:4]
assert len(spoken) == 4, len(spoken)

gap = np.zeros(SR, np.float32)
open(f"{out}/enrol.pcm", "wb").write(pcm(np.concatenate([np.concatenate((load(f), gap)) for f in enrol])))

others = [s for s in speakers if s != known]
tv_files = [random.choice(speakers[random.choice(others)]) for _ in range(40)]
tv, tv_said, t = [], [], 0.0
for f in tv_files:
    x = trim(load(f)); x = x * (0.05 / rms(x))
    tv_said.append({"from": round(t, 2), "to": round(t + len(x) / SR, 2), "text": text_of(f)})
    tv.append(x); t += len(x) / SR
    if t > 84: break
tv = np.concatenate(tv)[: 84 * SR]

for sir in (20, 15, 10, 5, 0, -5):
    mix = tv.copy(); said = []
    for f, at in zip(spoken, (8, 28, 48, 66)):
        x = trim(load(f)); x = x * (0.05 * 10 ** (sir / 20) / rms(x))
        a = at * SR
        mix[a:a + len(x)] += x
        said.append({"from": at, "to": round(at + len(x) / SR, 2), "text": text_of(f)})
    mix = np.concatenate((np.zeros(SR, np.float32), mix, np.zeros(2 * SR, np.float32)))
    peak = np.abs(mix).max()
    if peak > 0.98: mix *= 0.98 / peak
    open(f"{out}/scene_{sir}.pcm", "wb").write(pcm(mix))
    json.dump({"known": said, "tv": tv_said, "seconds": len(mix) / SR}, open(f"{out}/scene_{sir}.json", "w"), indent=1)
print("known speaker", known, "| enrol", round(sum(sf.info(f).duration for f in enrol)), "s | said:")
for s in said: print("  ", s["from"], "-", s["to"], s["text"][:90])
print("television:", len(tv_said), "sentences from", len({os.path.basename(f).split('-')[0] for f in tv_files[:len(tv_said)]}), "voices,", round(len(tv) / SR), "s")
