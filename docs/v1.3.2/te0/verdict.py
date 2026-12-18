# K60: one verdict line per run json. usage: python3 verdict.py run*.json
import json, sys
for p in sys.argv[1:]:
    r = json.load(open(p)); L = r["k60"]["log"]; sp = r["k60"]["speakAt"]
    if not sp: print(p, "no speak"); continue
    ends = [e["t"] for e in L if e["ev"] == "synth.end"]
    cancel = next((e["t"] for e in L if e["ev"] == "synth.cancel"), None)
    reply_end = cancel or (ends[-1] if ends else None)
    lv = [e for e in L if e["ev"] == "lvl" and e["t"] >= sp - 200]
    first = next((e for e in lv if e["db"] > -45), None)
    eff = round(first["t"] - sp) if first else None
    peak = max((e["db"] for e in lv), default=None)
    ev = [(round(e["t"] - sp), e["ev"]) for e in L if e["ev"].startswith("vad.") and e["t"] >= sp - 1000]
    ps = [e["p"] for e in L if e["ev"] == "p" and e["t"] >= sp]
    utt = [f for f in r["frames"] if f.get("t") == "utt"]
    texts = [f["s"] for f in r["frames"] if f["dir"] == "<-" and '"text"' in f.get("s", "")]
    print(f"{p}: echo arrives +{eff} ms after speak, mic peak {peak} dBFS after AGC; VAD p>=0.8 frames {sum(x>=0.8 for x in ps)}/{len(ps)}; "
          f"events {ev}; synth.cancel(barge-in) {'+%d' % round(cancel - sp) if cancel else 'none'}; "
          f"last synth.end {'+%d' % round(ends[-1] - sp) if ends else 'none'}; utt sent {len(utt)}; chat POSTs {len(r['posts'])}")
    for t in texts: print("    STT:", t[:220])
    for x in r["posts"]: print("    POST:", x[:200])
