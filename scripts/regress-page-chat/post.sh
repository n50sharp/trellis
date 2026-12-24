#!/bin/bash
# K48 page-chat regression: one line to the Kheira Telegram topic. No token is stored here: it is read at run time from the
# Hermes env file. Silent no-op when REGRESS_NO_POST=1 or no token is found (the run itself does not depend on it).
# Env: REGRESS_HERMES_ENV (default ~/.hermes/.env), REGRESS_TG_CHAT (the group id; nothing is posted without it), REGRESS_TG_TOPIC (default 27249).
[ "${REGRESS_NO_POST:-0}" = 1 ] && exit 0
ENVF=${REGRESS_HERMES_ENV:-$HOME/.hermes/.env}
TOK=$(grep -m1 '^TELEGRAM_BOT_TOKEN=' "$ENVF" 2>/dev/null | cut -d= -f2- | tr -d "\"'")
[ -n "$TOK" ] && [ -n "${REGRESS_TG_CHAT:-}" ] || exit 0
TOK="$TOK" python3 -I -c '
import json, os, sys, time, urllib.request
p = {"chat_id": int(os.environ["REGRESS_TG_CHAT"]), "message_thread_id": int(os.environ.get("REGRESS_TG_TOPIC", "27249")), "text": sys.argv[1][:4000]}
url = "https://api.telegram.org/bot%s/sendMessage" % os.environ["TOK"]
for i in range(4):
    try:
        r = json.load(urllib.request.urlopen(urllib.request.Request(url, data=json.dumps(p).encode(), headers={"Content-Type": "application/json"}), timeout=15))
        print("posted", r["result"]["message_id"]) if r.get("ok") else print("post failed", r.get("description"))
        break
    except Exception as e:
        print("post try", i + 1, "failed:", type(e).__name__); time.sleep(5 * (i + 1))
' "$1"
