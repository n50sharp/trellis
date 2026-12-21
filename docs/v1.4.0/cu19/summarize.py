import json, glob, os
d = os.path.dirname(os.path.abspath(__file__))
for f in sorted(glob.glob(os.path.join(d, "*.ndjson"))):
    print("==", os.path.basename(f))
    for line in open(f, encoding="utf-8"):
        line = line.strip()
        if not line.startswith("{"):
            continue
        try:
            j = json.loads(line)
        except Exception:
            continue
        if j.get("type") == "result":
            print("  result: is_error=%s subtype=%s api_error_status=%s text=%r" % (
                j.get("is_error"), j.get("subtype"), j.get("api_error_status"), (j.get("result") or "")[:300]))
        if j.get("type") == "assistant":
            msg = j.get("message") or {}
            texts = [b.get("text", "") for b in msg.get("content", []) if isinstance(b, dict) and b.get("type") == "text"]
            if texts:
                print("  assistant: %r error=%r" % (" ".join(texts)[:300], j.get("error")))
