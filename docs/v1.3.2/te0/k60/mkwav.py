# K60: build fake-mic WAVs = lead silence + the TTS reply (echo) at a set speech RMS level, 48 kHz mono s16.
# usage: python3 mkwav.py <lead_s> <rms_dbfs|none> <out.wav>   (none = silence only, the "headphones" control)
import array, math, random, sys, wave, json

LEAD, LEVEL, OUT = float(sys.argv[1]), sys.argv[2], sys.argv[3]
SR, GAP_S = 48000, 0.15
sents = sys.argv[4].split(",") if len(sys.argv) > 4 else ["s1.wav", "s2.wav", "s3.wav"]

def load(p):
    with wave.open(p) as w:
        sr, n = w.getframerate(), w.getnframes()
        a = array.array("h", w.readframes(n))
    f = [x / 32768 for x in a]
    ratio = SR / sr  # linear resample 22050 -> 48000
    return [f[min(int(i / ratio), len(f) - 1)] for i in range(int(len(f) * ratio))]

speech, layout, t = [], [], 0.0
for i, p in enumerate(sents):
    s = load(p)
    layout.append({"sentence": i + 1, "start_ms": round(t * 1000), "dur_ms": round(len(s) / SR * 1000)})
    speech += s
    t += len(s) / SR
    if i < len(sents) - 1:
        speech += [0.0] * int(GAP_S * SR)
        t += GAP_S
if LEVEL == "none":
    speech = [0.0] * len(speech)
else:
    voiced = [x for x in speech if abs(x) > 1e-3]
    rms = math.sqrt(sum(x * x for x in voiced) / len(voiced))
    g = 10 ** (float(LEVEL) / 20) / rms
    speech = [max(-1.0, min(1.0, x * g)) for x in speech]
random.seed(60)
noise = lambda n: [random.gauss(0, 10 ** (-60 / 20)) for _ in range(n)]  # -60 dBFS room floor
lead = noise(int(LEAD * SR))
import os
TONE_AT = LEAD - float(os.environ.get("TONE_BEFORE", 3))  # 300 ms 1 kHz marker tone at -20 dBFS: the driver finds the file playhead from it
for i in range(int(0.3 * SR)):
    lead[int(TONE_AT * SR) + i] += 0.1 * math.sin(2 * math.pi * 1000 * i / SR)
sig = lead + [x + y for x, y in zip(speech, noise(len(speech)))] + noise(8 * SR)
out = array.array("h", [int(max(-32768, min(32767, x * 32767))) for x in sig])
with wave.open(OUT, "wb") as w:
    w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR); w.writeframes(out.tobytes())
print(json.dumps({"out": OUT, "lead_s": LEAD, "level_dbfs": LEVEL, "layout": layout, "reply_ms": round(t * 1000)}))
