#!/bin/bash
# Tests of the model gate against a fake node on 127.0.0.1: no ssh, no node, no real chat. bash + python3, a few seconds.
# It deletes nothing: its few small files stay in one folder and each run writes over them.
set -u
D=$(dirname "$(readlink -f "$0")")
T=${TMPDIR:-/tmp}/model-gate-selftest-$(id -u)
mkdir -p "$T"; chmod 700 "$T"
trap 'kill "${PID:-}" 2>/dev/null' EXIT
cat > "$T/fake.py" <<'PY'
import http.server, json, os, sys
state_file, mode, port_file = sys.argv[1:4]
S = {"model": "found", "provider": "claude", "puts": [], "seq": 10, "rows": [], "agents": {"background": "cheap", "overlord": "found", "overlord-plan": "found", "worker": "found"}, "sections": ["found"]}
def keep(): json.dump(S, open(state_file + ".tmp", "w")); os.replace(state_file + ".tmp", state_file)
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def out(self, d, st=200): self.send_response(st); self.end_headers(); self.wfile.write(json.dumps(d).encode())
    def body(self): return json.loads(self.rfile.read(int(self.headers.get("content-length") or 0)) or b"{}")
    def do_GET(self):
        if "version" in self.path: self.out({"version": "9.9.9"})
        elif "missions" in self.path: self.out({"missions": [{"name": "Patrol", "state": "running" if mode == "mission" else "done"}]})
        elif "machines" in self.path: self.out({"machines": [{"host": "m1", "role": "overlord", "online": True}, {"host": "m2", "role": "minion", "online": mode == "machine"}]})
        elif "welcome" in self.path: self.out({"name": "Owner", "provider": S["provider"], "model": S["model"], "done": True})
        else: self.out({"messages": [], "working": mode == "busy"})
    def do_PUT(self):
        b = self.body(); S["puts"].append([b["name"], b["provider"], b["model"]]); S["provider"], S["model"] = b["provider"], b["model"]
        for a in S["agents"]:
            if a != "background" and not (mode == "planner" and a == "overlord-plan"): S["agents"][a] = b["model"]
        S["sections"].append(b["model"]); keep(); self.out({"model": b["model"]})
    def do_POST(self):
        picture = "picture" in self.body()["text"]
        def row(kind, **k): S["seq"] += 1; S["rows"].append({"seq": S["seq"], "ts": "t", "kind": kind, "agent": "overlord-assist", **k})
        row("usage", model="other" if mode == "other" else S["model"], provider="p", lane="main")
        if mode == "moved": row("fallback", **{"from": S["model"], "to": "paid"})
        if picture and mode != "nopicture": row("usage", model=S["model"], provider="p", lane="vision")
        S["rows"].append({"seq": S["seq"], "ts": "t", "kind": "usage", "agent": "background", "model": "cheap", "provider": "p", "lane": "curation"})
        keep(); self.out({"say": "done"})
keep()
srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
open(port_file, "w").write(str(srv.server_port)); srv.serve_forever()
PY
cat > "$T/probe.sh" <<'SH'
#!/bin/bash
[ "$1" = rows ] && [ "${FAKE_MODE:-}" = broken ] && { echo "ssh: timed out"; exit 0; }
python3 -I -c 'import json,sys; s=json.load(open(sys.argv[1])); m=sys.argv[2]; print(json.dumps({"agents":s["agents"],"sections":s["sections"]} if m=="files" else {"seq":s["seq"]} if m=="seq" else {"rows":[r for r in s["rows"] if r["seq"]>int(sys.argv[3])]}))' "$FAKE_STATE" "$@"
SH
N=0 BAD=0
# check <name> <mode> <exit> <text in the output> <the models put, in order> [run.sh args]
check() {
  local name=$1 mode=$2 want=$3 words=$4 puts=$5 out rc got; shift 5
  N=$((N + 1)); : > "$T/port"
  python3 -I "$T/fake.py" "$T/state.json" "$mode" "$T/port" & PID=$!
  for _ in $(seq 50); do [ -s "$T/port" ] && break; sleep 0.1; done
  out=$(FAKE_MODE=$mode FAKE_STATE="$T/state.json" MODEL_GATE_PROBE="$T/probe.sh" MODEL_GATE_SETTLE=0 MODEL_GATE_OUT="$T/out" REGRESS_NO_POST=1 REGRESS_SSH_HOST=ryzen \
    MODEL_GATE_BASE="http://127.0.0.1:$(cat "$T/port")" bash "$D/run.sh" "$@" 2>&1); rc=$?
  kill "$PID"; wait "$PID" 2>/dev/null
  got=$(python3 -I -c 'import json,sys; print(",".join(p[2] for p in json.load(open(sys.argv[1]))["puts"]))' "$T/state.json")
  if [ "$rc" = "$want" ] && grep -qF -- "$words" <<<"$out" && [ "$got" = "$puts" ]; then echo "ok   $name"
  else BAD=$((BAD + 1)); echo "FAIL $name: exit $rc (want $want), puts '$got' (want '$puts')"; sed 's/^/     /' <<<"$out"; fi
}
check "the same model again: pass, nothing to put back" good 0 "PASS: found is in every agent file" found
check "another model: pass, the found one is put back" good 0 "found model put back: Welcome shows found" new,found --select nous new
check "the planner keeps its old model" planner 1 "agents/overlord-plan.toml holds found, not new" new,found --select nous new
check "another model answered" other 1 "overlord-assist was answered by other, not found" found
check "a move to a fallback model" moved 1 "overlord-assist moved to another model: found -> paid" found
check "no row for the picture" nopicture 1 "no ledger row shows found looking at the picture" found
check "the probe breaks after the save: the found model is put back" broken 1 "found model put back: Welcome shows found" new,found --select nous new
check "another machine is online" machine 2 "STOP: other machines are online: m2." ""
check "a mission is running" mission 2 "STOP: a mission is running: Patrol." ""
check "the chat is busy" busy 2 "STOP: the chat is answering someone right now." ""
guard() {
  local out rc
  N=$((N + 1)); out=$(MODEL_GATE_BASE=$2 REGRESS_SSH_HOST=$3 bash "$D/run.sh" --check-target 2>&1); rc=$?
  if [ "$rc" = "$4" ]; then echo "ok   $1"; else BAD=$((BAD + 1)); echo "FAIL $1: exit $rc, $out"; fi
}
guard "effibit01 as the node is refused" "https://EFFIBIT01.example.test:4480" ryzen 2
guard "effibit01 over ssh is refused" "http://ryzen.example.test:4443" effibit01 2
guard "no node URL is refused" "" ryzen 2
guard "Ryzen is accepted" "http://ryzen.example.test:4443" ryzen 0
echo "model-gate selftest: $((N - BAD)) of $N passed"
[ "$BAD" = 0 ]
