#!/bin/bash
# Offline tests for run.sh's browser selection (owner tab / inner pane), t_708b8f9e. Fake node on 127.0.0.1, stubbed
# remote.sh, driver.py, analyse.py and post.sh in a temp copy of this folder: no ssh, no real host, no Telegram.
# Card letters: (a) inner run, (b) refusals and stops, (c) owner path, (d) close-app on every exit, (e) criteria unchanged.
# The golden K48 run folder for (e) is a base64 .tar.gz appended after the final exit.
python3 -I - "$(readlink -f "$0")" <<'PYEOF'
import base64, hashlib, io, json, os, shutil, signal, subprocess, sys, tarfile, tempfile, threading, time, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

SELF = sys.argv[1]
SRC = os.path.dirname(SELF)
VER = "1.3.1"
NEW = "p-new-1"
ROOT = tempfile.mkdtemp(prefix="test-inner-")
GOOD = '{"status":200,"osiris":true,"title":"OSIRIS stand-in"}'


def ext(pid, title, ver=VER, url=None):
    row = {"pane_id": pid, "source": "browser_ext", "title": title, "ext_version": ver, "lease": {"state": "agent", "holder": ""}}
    if url:
        row["url"] = url
    return row


def inner(pid, url, **kw):
    return {"pane_id": pid, "title": "127.0.0.1", "url": url, "lease": {"state": "agent", "holder": ""}, **kw}


class Node:
    def __init__(self, panes, open_resp, open_rows, panes_status):
        self.panes, self.open_resp, self.open_rows, self.panes_status = panes, open_resp, open_rows, panes_status
        self.log, self.lock = [], threading.Lock()
        node = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def reply(self, obj, status=200):
                b = json.dumps(obj).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(b)))
                self.end_headers()
                self.wfile.write(b)

            def do_GET(self):
                p = self.path
                with node.lock:
                    if p.startswith("/_ctl/"):  # test control, called by the stubs; not part of the request log
                        if p == "/_ctl/add_owner":
                            node.panes.append(ext("o-late", "OSIRIS"))
                        elif p == "/_ctl/drop_pane":
                            node.panes[:] = [r for r in node.panes if r["pane_id"] != NEW]
                        return self.reply({})
                    node.log.append(("GET", p, ""))
                    if p == "/mission/api/version":
                        return self.reply({"version": VER})
                    if p == "/mission/api/assist":
                        return self.reply({"session_id": "s-test", "messages": []})
                    if p == "/mission/api/minion/panes":
                        if node.panes_status != 200:
                            return self.reply({"error": "boom"}, node.panes_status)
                        return self.reply({"panes": node.panes})
                self.reply({}, 404)

            def do_POST(self):
                body = self.rfile.read(int(self.headers.get("Content-Length") or 0)).decode()
                p = self.path
                with node.lock:
                    node.log.append(("POST", p, body))
                    if p == "/mission/api/minion/open-app":
                        node.panes.extend(json.loads(json.dumps(node.open_rows)))
                        return self.reply(node.open_resp)
                    if p == "/mission/api/minion/close-app":
                        pid = json.loads(body).get("pane_id")
                        node.panes[:] = [r for r in node.panes if r["pane_id"] != pid]
                        return self.reply({"ok": True})
                self.reply({}, 404)

        self.srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.base = "http://127.0.0.1:%d" % self.srv.server_address[1]
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()

    def posts(self, path):
        out = []
        for m, p, b in list(self.log):
            if m == "POST" and p == path:
                try:
                    out.append(json.loads(b))
                except ValueError:
                    out.append(b)
        return out

    def opens(self):
        return self.posts("/mission/api/minion/open-app")

    def closes(self):
        return self.posts("/mission/api/minion/close-app")


REMOTE_STUB = r'''#!/bin/bash
D=$(dirname "$(readlink -f "$0")")
if [ "${1:-}" = node ]; then
  for a in "$@"; do
    case "$a" in http://*) printf '%s\n' "$a" >> "$D/.probe.log" ;; esac
    if [ "$a" = "http://127.0.0.1:3000/" ]; then
      [ -s "$D/.probe-ctl" ] && curl -s --max-time 5 "$(cat "$D/.probe-ctl")" >/dev/null
      cat "$D/.probe.json"; exit 0
    fi
  done
  case "${2:-} ${3:-}" in */ledger.mjs\ last) echo '{"turn_id":"t1"}'; exit 0 ;; esac
fi
echo '{}'
'''

DRIVER_STUB = r'''import json, os, sys, time, urllib.request
d = os.path.dirname(os.path.abspath(__file__))
cfg = json.load(open(os.path.join(d, ".driver.json")))
with open(os.path.join(d, ".driver.log"), "a") as f:
    f.write(json.dumps(sys.argv[1:]) + "\n")
n = len(open(os.path.join(d, ".driver.log")).readlines())
if cfg.get("hang"):
    open(os.path.join(d, ".driver.marker"), "w").close()
    time.sleep(120)
if cfg.get("ctl") and n == cfg["ctl_at"]:
    urllib.request.urlopen(sys.argv[1] + "/_ctl/" + cfg["ctl"], timeout=5).read()
print("{}")
'''

ANALYSE_STUB = {
    "pass": "print('PASS (warnings: 0)')\n",
    "fail": "import sys\nprint('FAIL (warnings: 0)')\nsys.exit(1)\n",
    "crash": "raise RuntimeError('analyse stub crash')\n",
}

POST_STUB = r'''#!/bin/bash
printf '%s\n' "$1" >> "$(dirname "$(readlink -f "$0")")/.post.log"
'''

SLEEP_SHIM = '''#!/bin/sh
[ "$#" = 1 ] && [ "$1" = 5 ] && exit 0
exec /bin/sleep "$@"
'''


class Run:
    """One run.sh execution in a fresh copy of the folder, against a fresh fake node."""

    def __init__(self, args=(), panes=None, open_resp=None, open_rows=None, panes_status=200, probe=GOOD,
                 probe_ctl=None, analyse="pass", driver=None, sig=None):
        self.case = tempfile.mkdtemp(dir=ROOT)
        d = self.d = os.path.join(self.case, "rp")
        shutil.copytree(SRC, d)
        self.out_dir = os.path.join(self.case, "out")
        os.makedirs(self.out_dir)
        if panes is None:
            panes = [ext("x-77-mail", "Mail"), inner("p-base", "https://example.com")]
        if open_resp is None:
            open_resp = {"pane_id": NEW, "opened_in": "trellis_browser", "source": "owner_open_app"}
        if open_rows is None:
            open_rows = [inner(NEW, "http://127.0.0.1:3000/")]
        self.node = node = Node(panes, open_resp, open_rows, panes_status)

        def put(name, text):
            with open(os.path.join(d, name), "w") as f:
                f.write(text)

        put("remote.sh", REMOTE_STUB)
        put("driver.py", DRIVER_STUB)
        put("analyse.py", ANALYSE_STUB[analyse])
        put("post.sh", POST_STUB)
        put(".probe.json", probe + "\n")
        put(".probe-ctl", node.base + "/_ctl/" + probe_ctl if probe_ctl else "")
        put(".driver.json", json.dumps(driver or {}))
        shim = os.path.join(self.case, "bin")
        os.makedirs(shim)
        for name, text in (("sleep", SLEEP_SHIM), ("ssh", "#!/bin/sh\necho 'ssh is blocked in tests' >&2\nexit 99\n")):
            with open(os.path.join(shim, name), "w") as f:
                f.write(text)
            os.chmod(os.path.join(shim, name), 0o755)
        env = {k: v for k, v in os.environ.items() if not k.startswith("REGRESS_") and "proxy" not in k.lower()}
        env.update(PATH=shim + os.pathsep + env.get("PATH", ""), HOME=self.case, REGRESS_BASE=node.base,
                   REGRESS_OUT=self.out_dir, REGRESS_INNER_TIMEOUT="3", REGRESS_NO_POST="1",
                   REGRESS_SSH_HOST="fakehost", REGRESS_SSH_KEY="/nonexistent")
        self.timed_out = False
        outp = os.path.join(self.case, "stdout")
        with open(outp, "wb") as so, open(os.path.join(self.case, "stderr"), "wb") as se:
            p = subprocess.Popen(["bash", os.path.join(d, "run.sh"), *args], env=env, cwd=self.case,
                                 stdin=subprocess.DEVNULL, stdout=so, stderr=se, start_new_session=True,
                                 preexec_fn=lambda: signal.signal(signal.SIGINT, signal.SIG_DFL))
            self.marker_seen = False
            try:
                if sig is not None:
                    end = time.time() + 20
                    marker = os.path.join(d, ".driver.marker")
                    while time.time() < end and p.poll() is None and not os.path.exists(marker):
                        time.sleep(0.05)
                    self.marker_seen = os.path.exists(marker)
                    if self.marker_seen:
                        os.killpg(p.pid, sig)
                    p.wait(timeout=20 if self.marker_seen else 5)
                else:
                    p.wait(timeout=40)
            except subprocess.TimeoutExpired:
                self.timed_out = True
            finally:
                try:
                    os.killpg(p.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                p.wait()
        node.srv.shutdown()
        node.srv.server_close()
        self.rc = p.returncode
        self.out = open(outp, errors="replace").read()
        self.lines = self.out.splitlines()
        self.drivers = self.read_lines(os.path.join(d, ".driver.log"))
        self.posts = self.read_lines(os.path.join(d, ".post.log"))
        self.probes = self.read_lines(os.path.join(d, ".probe.log"))

    @staticmethod
    def read_lines(path):
        return open(path).read().splitlines() if os.path.exists(path) else []

    def result(self):
        return self.read_lines(os.path.join(self.out_dir, "result.txt"))


passed = failed = 0


class Bad(Exception):
    pass


def check(cond, why):
    if not cond:
        raise Bad(why)


def case(title):
    def deco(fn):
        global passed, failed
        try:
            fn()
        except Bad as e:
            failed += 1
            print("FAIL %s: %s" % (title, e), flush=True)
        except Exception as e:
            failed += 1
            print("FAIL %s: harness error %s: %s" % (title, type(e).__name__, e), flush=True)
        else:
            passed += 1
            print("ok   %s" % title, flush=True)
        return fn
    return deco


def short(r):
    last = r.lines[-1][:200] if r.lines else ""
    return "exit %s%s, last line %r" % (r.rc, " (timed out)" if r.timed_out else "", last)


def check_rc(r, want):
    check(not r.timed_out and r.rc == want, "want exit %s, got %s" % (want, short(r)))


def check_opened(r):
    check(r.node.opens() == [{"url": "http://127.0.0.1:3000/", "real_browser": False}],
          "open-app requests %r, %s" % (r.node.opens(), short(r)))


def check_closed_once(r, pid=NEW):
    check(r.node.closes() == [{"pane_id": pid}], "close-app requests %r, want one for %s, %s" % (r.node.closes(), pid, short(r)))


def check_no_open_no_close(r):
    check(r.node.opens() == [], "open-app was sent: %r" % r.node.opens())
    check(r.node.closes() == [], "close-app was sent: %r" % r.node.closes())
    check(r.drivers == [], "%d requests were sent" % len(r.drivers))


def check_stop(r, *needles, prefix="STOP"):
    check(any(l.startswith(prefix) and all(n in l for n in needles) for l in r.lines),
          "no line starting %r containing %r; %s" % (prefix, needles, short(r)))


def inner_line(pid=NEW):
    return "browser: inner pane %s (opened by this run, closed at the end)" % pid


OWNER_LINE = "browser: owner tab o-1 ext %s" % VER
owner_panes = lambda ver=VER, url=None: [ext("o-1", "OSIRIS", ver, url), ext("x-77-mail", "Mail"), inner("p-base", "https://example.com")]
_cache = {}


def happy():
    if "happy" not in _cache:
        _cache["happy"] = Run()
    return _cache["happy"]


def owner():
    if "owner" not in _cache:
        _cache["owner"] = Run(panes=owner_panes())
    return _cache["owner"]


# ---------------------------------------------------------------- (a) inner run
@case("(a) no owner tab: opens one trellis_browser pane on http://127.0.0.1:3000/ with the exact body")
def _():
    check_opened(happy())


@case("(a) no owner tab: the node-side load probe is run against http://127.0.0.1:3000/ and not localhost:3000")
def _():
    r = happy()
    check(r.probes and all(u == "http://127.0.0.1:3000/" for u in r.probes), "probe urls %r, %s" % (r.probes, short(r)))


@case("(a) no owner tab: pane id is in pane.txt and on stdout")
def _():
    r = happy()
    p = os.path.join(r.out_dir, "pane.txt")
    check(os.path.exists(p), "no pane.txt; " + short(r))
    check(open(p).read().strip() == NEW, "pane.txt is %r" % open(p).read())
    check(NEW in r.out, "id not on stdout")


@case("(a) no owner tab: stdout has the browser: inner pane line")
def _():
    check(inner_line() in happy().lines, "line missing; " + short(happy()))


@case("(a) no owner tab: all 12 requests sent through driver.py, exit 0")
def _():
    r = happy()
    check_rc(r, 0)
    check(len(r.drivers) == 12, "%d driver calls" % len(r.drivers))
    for l in r.drivers:
        a = json.loads(l)
        check(len(a) == 4 and a[:2] == [r.node.base, r.out_dir], "driver argv %r" % a)


@case("(a) no owner tab: result.txt starts with the browser line, ends with analyse's last line")
def _():
    res = happy().result()
    check(res[:1] == [inner_line()], "first line %r" % res[:1])
    check(res[-1:] == ["PASS (warnings: 0)"], "last line %r" % res[-1:])


@case("(a) no owner tab: the end post carries the browser words")
def _():
    ends = [l for l in happy().posts if "end on" in l]
    check(len(ends) == 1 and inner_line() in ends[0], "end posts %r" % ends)


@case("(a) no owner tab: no request names a browser_ext tab or a baseline pane")
def _():
    r = happy()
    check_opened(r)
    for m, p, b in r.node.log:
        if (m, p) == ("GET", "/mission/api/minion/panes"):
            continue
        for pid in ("x-77-mail", "p-base"):
            check(pid not in p and pid not in b, "%s in %s %s %s" % (pid, m, p, b))


@case("(a) --inner with no owner tab runs inner mode to PASS")
def _():
    r = Run(args=["--inner"])
    check_rc(r, 0)
    check_opened(r)
    check_closed_once(r)
    check(inner_line() in r.lines and len(r.drivers) == 12, "line or 12 requests missing; " + short(r))


# ---------------------------------------------------------------- (b) refusals and stops
@case("(b) --inner with an owner tab attached stops naming it")
def _():
    r = Run(args=["--inner"], panes=owner_panes())
    check_rc(r, 2)
    check_stop(r, "o-1", prefix="STOP: --inner")
    check_no_open_no_close(r)


@case("(b) --inner with a stale owner tab attached stops naming it")
def _():
    r = Run(args=["--inner"], panes=owner_panes("1.2.9"))
    check_rc(r, 2)
    check_stop(r, "o-1", prefix="STOP: --inner")
    check_no_open_no_close(r)


@case("(b) pane list answers 500: STOP, no open-app")
def _():
    r = Run(panes_status=500)
    check_rc(r, 2)
    check_stop(r)
    check(not any("no OSIRIS tab is attached" in l for l in r.lines), "a failed read was reported as 'no OSIRIS tab is attached'")
    check_no_open_no_close(r)


def baseline_stop(host):
    r = Run(panes=[inner("p-busy", "http://%s/map" % host), ext("x-77-mail", "Mail")])
    check_rc(r, 2)
    check_stop(r, "p-busy")
    check_no_open_no_close(r)


@case("(b) a baseline pane already on localhost:3000: STOP naming it, nothing opened or closed")
def _():
    baseline_stop("localhost:3000")


@case("(b) a baseline pane already on 127.0.0.1:3000: STOP naming it, nothing opened or closed")
def _():
    baseline_stop("127.0.0.1:3000")


@case("(b) open-app lands in the real browser: STOP naming the tab, never closed")
def _():
    r = Run(open_resp={"pane_id": "x-88-real", "opened_in": "real_browser", "source": "browser_ext"},
            open_rows=[ext("x-88-real", "127.0.0.1")])
    check_rc(r, 2)
    check_opened(r)
    check_stop(r, "x-88-real")
    check(r.node.closes() == [], "close-app was sent: %r" % r.node.closes())
    check(r.drivers == [], "requests were sent")


@case("(b) open-app returns a baseline pane id: STOP, that pane is not closed")
def _():
    r = Run(open_resp={"pane_id": "p-base", "opened_in": "trellis_browser", "source": "owner_open_app"}, open_rows=[])
    check_rc(r, 2)
    check_opened(r)
    check_stop(r)
    check(r.node.closes() == [], "close-app was sent: %r" % r.node.closes())
    check(r.drivers == [], "requests were sent")


@case("(b) no new pane appears within the timeout: exit 2, response id closed once")
def _():
    r = Run(open_rows=[])
    check_rc(r, 2)
    check_opened(r)
    check_stop(r)
    check_closed_once(r)
    check(r.drivers == [], "requests were sent")


@case("(b) two new panes appear: exit 2, only the response id is closed")
def _():
    r = Run(open_rows=[inner(NEW, "http://127.0.0.1:3000/"), inner("p-new-2", "http://127.0.0.1:3000/")])
    check_rc(r, 2)
    check_opened(r)
    check_stop(r)
    check_closed_once(r)
    check(r.drivers == [], "requests were sent")


def did_not_load(r):
    check_rc(r, 2)
    check_opened(r)
    check_stop(r, "inner pane " + NEW, "did not load")
    check_closed_once(r)
    check(r.drivers == [], "%d requests were sent" % len(r.drivers))


@case("(b) probe says ECONNREFUSED: did not load, closed once, nothing sent")
def _():
    did_not_load(Run(probe='{"error":"ECONNREFUSED"}'))


@case("(b) probe says osiris false: did not load, closed once, nothing sent")
def _():
    did_not_load(Run(probe='{"status":200,"osiris":false,"title":"something else"}'))


@case("(b) pane row keeps a nav_error: did not load, closed once, nothing sent")
def _():
    did_not_load(Run(open_rows=[inner(NEW, "http://127.0.0.1:3000/", nav_error="net::ERR_CONNECTION_REFUSED")]))


@case("(b) pane row never reaches 127.0.0.1:3000: did not load, closed once, nothing sent")
def _():
    did_not_load(Run(open_rows=[inner(NEW, "about:blank")]))


@case("(b) owner tab appears before the first request: exit 2, nothing sent, closed once")
def _():
    r = Run(probe_ctl="add_owner")
    check_rc(r, 2)
    check_opened(r)
    check(r.drivers == [], "%d requests were sent" % len(r.drivers))
    check_closed_once(r)


@case("(b) owner tab appears after 2 requests: stops there, exit 1, closed once")
def _():
    r = Run(driver={"ctl": "add_owner", "ctl_at": 2})
    check_opened(r)
    check_rc(r, 1)
    check(len(r.drivers) == 2, "%d requests were sent, want 2" % len(r.drivers))
    check_closed_once(r)


@case("(b) own pane disappears after 2 requests: stops there, exit 1")
def _():
    r = Run(driver={"ctl": "drop_pane", "ctl_at": 2})
    check_opened(r)
    check_rc(r, 1)
    check(len(r.drivers) == 2, "%d requests were sent, want 2" % len(r.drivers))
    check(r.node.closes() in ([], [{"pane_id": NEW}]), "close-app requests %r" % r.node.closes())


# ---------------------------------------------------------------- (c) owner path
@case("(c) owner tab at the node version: 12 requests, exit 0, no open-app, no close-app")
def _():
    r = owner()
    check_rc(r, 0)
    check(len(r.drivers) == 12, "%d driver calls" % len(r.drivers))
    check(r.node.opens() == [] and r.node.closes() == [], "open-app or close-app was sent")


@case("(c) owner tab: stdout has the browser: owner tab line")
def _():
    check(OWNER_LINE in owner().lines, "line missing; " + short(owner()))


@case("(c) owner tab: result.txt starts with the browser line, ends with analyse's last line")
def _():
    res = owner().result()
    check(res[:1] == [OWNER_LINE], "first line %r" % res[:1])
    check(res[-1:] == ["PASS (warnings: 0)"], "last line %r" % res[-1:])


@case("(c) owner tab: the end post carries the browser words")
def _():
    ends = [l for l in owner().posts if "end on" in l]
    check(len(ends) == 1 and OWNER_LINE in ends[0], "end posts %r" % ends)


@case("(c) --owner with a matching tab takes the owner path")
def _():
    r = Run(args=["--owner"], panes=owner_panes())
    check_rc(r, 0)
    check(OWNER_LINE in r.lines and len(r.drivers) == 12, "owner line or 12 requests missing; " + short(r))
    check(r.node.opens() == [] and r.node.closes() == [], "open-app or close-app was sent")


RELOAD = "STOP: the OSIRIS tab runs add-on 1.2.9 but the node is %s. Ask the owner to press Reload on the add-on, then run again." % VER


@case("(c) stale owner tab, no flag: the existing Reload stop, no open-app")
def _():
    r = Run(panes=owner_panes("1.2.9"))
    check_rc(r, 2)
    check(RELOAD in r.lines, "message missing; " + short(r))
    check_no_open_no_close(r)


@case("(c) stale owner tab, --owner: the existing Reload stop, no open-app")
def _():
    r = Run(args=["--owner"], panes=owner_panes("1.2.9"))
    check_rc(r, 2)
    check(RELOAD in r.lines, "message missing; " + short(r))
    check_no_open_no_close(r)


@case("(c) --owner with no owner tab: the existing no-tab stop, no open-app")
def _():
    r = Run(args=["--owner"])
    check_rc(r, 2)
    check("STOP: no OSIRIS tab is attached on fakehost. Ask the owner to open OSIRIS and attach the tab with the add-on, then run again." in r.lines,
          "message missing; " + short(r))
    check_no_open_no_close(r)


def owner_tab_on(host):
    r = Run(panes=owner_panes(url="http://%s/" % host))
    check_rc(r, 0)
    check(OWNER_LINE in r.lines and len(r.drivers) == 12, "owner line or 12 requests missing; " + short(r))
    check(r.node.opens() == [] and r.node.closes() == [], "open-app or close-app was sent")


def stale_tab_on(host):
    r = Run(panes=owner_panes("1.2.9", url="http://%s/" % host))
    check_rc(r, 2)
    check(RELOAD in r.lines, "message missing; " + short(r))
    check_no_open_no_close(r)


@case("(c) owner tab on localhost:3000 at the node version: owner path, 12 requests, exit 0, no open-app, no close-app")
def _():
    owner_tab_on("localhost:3000")


@case("(c) owner tab on 127.0.0.1:3000 at the node version: owner path, 12 requests, exit 0, no open-app, no close-app")
def _():
    owner_tab_on("127.0.0.1:3000")


@case("(c) stale owner tab on localhost:3000: the existing Reload stop, no open-app")
def _():
    stale_tab_on("localhost:3000")


@case("(c) stale owner tab on 127.0.0.1:3000: the existing Reload stop, no open-app")
def _():
    stale_tab_on("127.0.0.1:3000")


# ---------------------------------------------------------------- (d) close-app on every exit
def closed_and_said(r):
    check_opened(r)
    check_closed_once(r)
    check(any("close-app" in l and NEW in l for l in r.lines), "no stdout line with close-app and the id")
    check(os.path.exists(os.path.join(r.out_dir, "pane.txt")), "pane.txt is gone")


@case("(d) PASS closes the opened pane exactly once")
def _():
    r = happy()
    check_rc(r, 0)
    closed_and_said(r)


@case("(d) FAIL exits 1 and closes the opened pane exactly once")
def _():
    r = Run(analyse="fail")
    check_opened(r)
    check_rc(r, 1)
    check(r.result()[-1:] == ["FAIL (warnings: 0)"], "result.txt last line %r" % r.result()[-1:])
    closed_and_said(r)


@case("(d) analyse crash exits 1 and closes the opened pane exactly once")
def _():
    r = Run(analyse="crash")
    check_opened(r)
    check_rc(r, 1)
    check(r.result()[:1] == [inner_line()], "result.txt first line %r" % r.result()[:1])
    closed_and_said(r)


def signalled(sig):
    r = Run(driver={"hang": True}, sig=sig)
    check(r.marker_seen, "driver was never reached; " + short(r))
    check_opened(r)
    check(not r.timed_out, "run.sh still alive 20 s after the signal")
    check(r.rc != 0, "exit 0 after the signal")
    closed_and_said(r)
    check(len(r.drivers) == 1, "%d driver calls, want 1" % len(r.drivers))


@case("(d) SIGINT closes the opened pane exactly once")
def _():
    signalled(signal.SIGINT)


@case("(d) SIGTERM closes the opened pane exactly once")
def _():
    signalled(signal.SIGTERM)


# ---------------------------------------------------------------- (e) criteria unchanged
def sha(b):
    return hashlib.sha256(b).hexdigest()


@case("(e) analyse.py is unchanged (sha256)")
def _():
    got = sha(open(os.path.join(SRC, "analyse.py"), "rb").read())
    check(got == "fb2d13751caee27ac56924722fab6dde06e77740e6804a71dbcc41e61dff2330", "sha256 " + got)


@case("(e) requests.tsv is unchanged (sha256)")
def _():
    got = sha(open(os.path.join(SRC, "requests.tsv"), "rb").read())
    check(got == "71b1cf907d8955ddc2c004eea2c0d21ad1c1be2b99fb4c949a82475ae52611d1", "sha256 " + got)


@case("(e) README pass criteria are unchanged (sha256)")
def _():
    out = subprocess.run(["awk", "/^## Pass criteria$/{on=1} /^## How to read a FAIL$/{on=0} on", os.path.join(SRC, "README.md")],
                         check=True, capture_output=True).stdout
    check(sha(out) == "09d07402796c328fda2c79524100ff4b8028897189568f29f2de0bcd7fb585e1", "sha256 " + sha(out))


@case("(e) real analyse.py reproduces the stored K48 result byte for byte, exit 1")
def _():
    marker = "\n#__K48_" + "FIXTURE__\n"
    b64 = open(SELF).read().split(marker, 1)[1]
    d = tempfile.mkdtemp(dir=ROOT)
    with tarfile.open(fileobj=io.BytesIO(base64.b64decode(b64)), mode="r:gz") as t:
        t.extractall(d, filter="data")
    golden = open(os.path.join(d, "golden-result.txt"), "rb").read()
    p = subprocess.run([sys.executable, "-I", os.path.join(SRC, "analyse.py"), d], capture_output=True, cwd=ROOT, timeout=30)
    check(p.returncode == 1, "exit %s, stderr %r" % (p.returncode, p.stderr[-300:]))
    check(p.stdout == golden, "stdout differs from golden-result.txt (%d vs %d bytes)" % (len(p.stdout), len(golden)))


shutil.rmtree(ROOT, ignore_errors=True)
print("test_inner: %d passed, %d failed" % (passed, failed))
sys.exit(0 if failed == 0 else 1)
PYEOF
exit $?
#__K48_FIXTURE__
H4sIAAAAAAAAA+xd627bSJbObz9FQX9sAxbNKrJ40cwOMN2bATK7nQBJBo2d0cCgpJLNtkSqSSqO
t2cW82sfYLHPsK+w//dR+kn2nKoidWGJomxZihMz7rYlUXWqzvU7py60Ll89+WXD5fscf1Of28u/
y+sV5Q61Pc4Yw/d9z3deEf70XXv1ap4XUUbIq+Q6nTbdt+3zZ3pZl9fpZCSSbiby+aSwis/F3mmg
gD3P3SB/yn3HXZU/dZjDXhF77z0xXN+4/It5lhByGycjAtddNJlc5WQcJ2SUJoIMJ2kuSF6kM5KJ
n0l6S67nUTYiw3lBmU3g00K9czWIRmQcxRO4bzzPxQh+zyaxyMk0+kx+mie3ZDSfXRX3M0FEUoiM
TOK8OIkoUs3SeSGIumhI7uFbb9/B33+IJrl834b/PPmjX5S/9N/lX2z5hf69ep+tWob/nwxqtBnf
QNs30aartOnyi220i/q46QbarBxWw7h3oj2Ud+ciyoY36kPumWlThj97oN2Vv7sntzXSzH2EuJdJ
biM9rXPc3kDakT+PH3XF8YjVaG8a9t6lPajTPpimFTXaJNhAm5ZNP1LcCy2XtJdVzWEHUrXbOulN
LPflz/5IT4/I8ZNc5HmcJmf5eY9M4wT+7M6ia9Hl3ennnz8F13FA/kam6UhgkPh5LvIiJ5z3CHdJ
lOR3IoOocXeTTsQFNCujShfiDL6AXyQqCIac/AK6LePO3zAuZUuRxr6QwWYIMSwnEMEwgOFn9/hJ
edNdXNyQGABPEcON+mYbGivSAl5jAIQ4AHROTgiZRXlOCL6FYVLGxTi/6UFHLimDz//w+zf/qtkN
H6bzZNQj9mVQfaJ0AD7DYIofuVWjGFnj5BrCYCJy+Kj6AINtTgb3pLgRZJTFn0S2/PEa/5Y5o25T
lNduQ4ZBt6tWJmJ0DTE4Exi104wIoHIvB7k+uDUeS/bJcA7fKsRnoD7GaB5JTkIPSDpe6u0So9Mk
F9BbGA+RKEByfnlkFbLIya2YQcMASeBbRZzMheTr4lYEGtAp1C7ooAB+zaAPEsqcoQr89p+IA0rI
FuNNk2tghL7lt4QGwC+4AyJfXt2E+qJ1+IIkKXkr7sjwJio2aTN88cffv39LyL+4nrY5pSaSSXKQ
vyOvJdj5nYQ7IPR4eEvO5LfSZHJ/LtWFnC19CK/PT9CiABrpYeIIe/pFT74CP43N9xQRwRnpfCdG
gM7ephmQfp9Gow45U4iegAhiMTonIstAZtFslqWffv3H/2wn4uyPiDTDHjl9PR7Hg7iw6Q+Soz3y
BkQ8n4yS/mmh6KDWK17++o//lq/+Oc7EsIC7QcpRAlod5ySdCbRv8u7Dm/dvPlyQwVx+HQ3K0Mk4
KVLZFEL9ggzSz2DneYVUi7t4KMhZR/YEBA+ql9/K+9O7RGSdCz2eCEnnc4GE8dNBlt6K7FwqKnzr
BqlLbCtGFnkviuwe34muI/BFd7LtnyDZIDfRdAoqEYNny8tuAbdhVEgaPYVF3ozJfTonp5J/gyYh
8ZqQvr+JkuuY/D7OZsCDZhFFk1JIgwYhfaxkAp3Mixj8IXZVj1UK6o1SX+TmCp/BY4pNglrvqBRT
XKzIRnNPGhQ2HE3FQhpqJE2CUyKSHJtn4vxCygoklesOkSIagECQ9eAToywBkuh+oSNjdPuDCEwy
TSzyPY4uJ9coMGDF9c1FOQwlo6JJRl5NRh+j6QwdP/kBqGwT0VUpo6JBRh+kWAaTVApB2o5m8xot
yWU1+v5pvsEkMCYgH4FV4JOLGLjeLANptiraIPNQeYeRtOoBRDExwTAmRksCgeGeVwZQKpf8QqlW
KKo3IBwIGCAdsC908Wk6wfaH6XSGX4n0V7FzlZDu0uy2Es8oFbJZS8lp2CSnUClxT7ti4YWVZNR9
pWSAaRNxBczqkdcTMYUe482lmIaN/k5jghHp/DECf4YCWRLHB4UaZ5NoCBJDsSAb0ChgUKVgbzB6
gg+JyHgCMUo7N9kcutMEPA/R5RwgCJyPx7G2zPHkvgv3a3jx/vX3r99+VLHpTPWH/N//YmY07Zxr
WxHk39N0ioEQQijS4pYtIYdtk9spySGOg/PUZLvq5adY3F0ogwReZUIUqpLQnc9A6NBmol6r9ssx
g3NXQrpt0vOKfd9Bh27TW8lAbEZbtJmDuZhAENEEVTlDyvVMt3IBTg5EDLeem3kM2idkS8gNbAeU
MC7uwWt8gpB09ud3734A5GQB0vwPWvEFBgsIZhxn+I1VngsppXIQFfWK/Si5BkZNLiTkATsDFDef
QMj4E96l+DdthA52zRv9EGVxEpHvonvyAfqQNzqkUsunLQPGik2rUDFOh/NyTEvRfeGKNgSMej+X
fVajg4L7BgK8mnigq6qcS2kUdTVTbkf2d3VcYHyTEYJa4P5NXBSxklLEmqREHwe+KuzFmnxRBiAl
rgsCRyOhSpLeXVQOaDkqw5jGyO16YFB9KE2okoIMKEqMGo2BC5GMKZkPuQjwE6VxVg8ShsEnmLNU
iiXxmLZ1iBY6KkCXdaQYtRRgBVgKjb0ahVSH4TuBrwp7NQjpoxQQ8D9NAKROUYORuZLXUhzAXI1H
11WOnHnALaQcIWC7AyV+U2CQiSCqQliXYKF00+NJdHuPKZDk95tSKqpWuzYs8ut//hf54zyDpIq8
jnIYpgZFpczJ9B4c7phATIgnyknlkApio6WFNagHfpQLbTYXmGiiVlTZQXGXQrdGsxQUCfJ8jb8q
FnZqLHyrsbkKYaOSXRVx2TVIxoeq/QmMqOSNZMUoHiWnqK2ZWOi5EiiJJMM1TF1CXVXKYcpekPvd
Eqrh0KG9M68Lf3W9Uqg5SAvd6Ap6k4x/B2qL4kMz0IquMDn42tMygXhXjmaVxTdpxVjAstAqCK6j
QEuDDn7YFbJU3FgJuwpffP/uT28/vv+3MgCX5lgPtmc6UuY36V1O1tDJRRmH03mhAKGCPQp/VPCk
RBtvNoVRHTdlzpDHWZx3FT7ryuF0oXddPQdyCyxWIgHBRVLqWD4B+hq0tGJgBVqWNMYM52rApIIs
mi+bscMFWYIj673FZtLJJ1RSoPQhJu/B70aX39/ALd/Ns/hCuX64U9qF7B0AHZ07bWSkqgPtyM5+
0k9+hEigYUuDDav0prK+Zf9ltFFthqtcXrMFA/hQfhMSQmxMviWwCDWV3CoTP8mHU5BHJHMS9J+T
FGgRf6W0qA3ZIuuwRVrxB7gtzSF/EVPoYg6usiodoI5NU5lVSHCCielq/8/UX0KWrNAFdU5OZLnu
7A5yWOhs3iP0/KTN/J91OWXWT3maTJ5ujrF5/temruOszf9S5tGX+d9DXL90cO63Azan8DE4j44u
gl7F8n1z8bPz95PFV6f5NX4Pf/XIL50snQh8u6zCdLBQjG+oaDVV9jAAe8ilPYAfypU5dP6+3Ows
zQvIsrGoKkayY0VUzHP4iNl2C/rQ46RYpv/iVnZzK6ksslb4TWKxFRxWgjB1E2I+xOuRynQBT+sq
zulkouYaFsUerKxZ5MMNwsl0rPIBiTolhFE1OgmyNZczcZov6kCzCHmiMNYC0lir6gMgEYUvJtEM
gtIV6o1vhe31+9imeZDLurw9tv9nnu/X/L//sv7nINdB/b8GjOgnS/C6Wrzrd1ayiX4H84k1s0av
oIIB/EZyAKd7JJlPJkuUytmIuBBTIhhr00SRzcVSE5hIPYAy+sdROZchiXve4ahXXhbFdTiya+wO
/KORPqCkn4TyATBPmYz2ywyyv490tL8xH+0/v4RUQb9eP6FWORnEWD9hli71gU0vs6+fOIv7Ar+f
uCtf40uvtkIUh1r0gBjFuhweP/5Tuxb/Xf4S/w9xHSv+q3Le1x/9aegcLSJR/syD4TcShqUt9JfK
6gerqvdXy+r9L6qujqsSE40OhF62I2cc9UxuRRyXUs2TSXyrJ2/wptahHAx0IYKVQE75YwM5//KL
DdZlcez4T12Hv+T/R7qOUP8tyinNqVxZnZJUz2hmOLF/YDf8MjncODmsStOmKfhF6VelYYv6rgpB
WOC9ANeMtV9cWIM1Zb0oH2MxDiAqTnP5FUj1cDUOCldgNTgupPsG2YgeFn01I+USlHlSyigfZkJo
DImhAZSkTQXY//Kd8gEv63JwbP/PIJuu+X/uvPj/Q1xH8P9DtZgo0ouJwBf+pNYSCVxLtIeci7fK
Aca4G2qpmS1Lu/pri6D62xd3HTqW7XutWPulYtVKsXUurS8V6x91rVgZd1Ww1dXOZOP8pF4eCrmM
7FsOiZECC0aQoBAEdEI2p/dMd6MCVHJWqJleiFLiMwQzHdCMOUqTwnXxNikFuVbxrNohoDSwV+0g
6ZENeyLKxZU97LyFXSkK3PEdox58RswCKR6f2vn5b9QQF5G3bPt8EZorRCRtRhmQXtQf5ys7WrbG
ZUot5yUwH/6yLqOjx3/Xo/X6r/8S/w9xHSH+D+Ra7kSu5caUD93sXZqO1KxSLQc8HgaorcHv19ah
N6OAI2CAL2dR/7Y1/UZmPvWqfpkoRoPfyO23xsValyNIReNEVSJ1NhwBktIpOeCi06mMa9epnrJU
Gzvkrk7JikJyqlwMpmseKWauF6v8S4RQq99gOKLCRbUVV3qHyob0e1MpoXHh1RbgYRDM1ww93OdQ
qH2iy7qc0mPHf147/4ky7yX/P8j1Ja//fcD0X7uw/0RzvfvAHLXdmf3atscvDnOsbPfc125P47j3
t9/zgNs9y9R/MW0gXxpOVFg5/AFD/rUoViFDCRLO1ldiL6ocSyuxF/FflTPg3uZV49ilpplTvjxz
ukk5v2aoYH9tVQrr8vb48d9Q/4e3XuL/Aa6X9d9PvgKMHXD99+q4qes+83VY38gKsMVC7Gd8mEnT
CvCHHWey72XbYIqblm2DqTxqtRdzLfc5IgPrcnjs+M+pX1//DR+/xP8DXF/l+m88HhCPbEHn0Gv2
IN/a1qyj1kfCYw3ba0W5sTLz+MPhHj2KgH712noXxcXS+YOHJf7NWegzBc5Lhyi23jxxqFMUazsq
jnKO4uRRcJq8S6o1uUlVQotms9N8sUljEg0ELnOK7uXhaLL3qpKJW0tKapORksLirM+VlKHMQeQM
6/S+TDCijaujTKieh+YNHOCh10uRZt9cngAre1ou7pKHS2fx9Y2cMSdnN/FohIcOZ2QgsKSbiVEW
3SVqYOXxv3JuWhuVrtDKs4CX/MrykbYoqqs8gSziJlWbdua5PgJZ4Cpoch1/EmpZm6yiK+WTE+xV
9ftW3A9SXKN3Bn+Rj9FAKxyQll/EFqNEHZsh1Jit8+VUJ6Ay1UHP20+8FRb7u2RA3HueGdC3fVmX
xbHzP+Y69fVfL/Xfw1xf9v6fo83D1o7s7q+eo71t9bc8tPs4p1kZzgCvd37pFPCnPgR81zPAn+YI
8FNAcRpM4LIrecK7fJqHnAWsEI6eZZVbjhQSgK/gIfF6tVc5/Ypjm+ICBoE9mEE4lOeClQ3UT81C
Pmbgay716HOhZobVGrAIdHp0LapttThvO5bbtpJtm7zUURzLU7zjCFQYRLB5NrdBq7/uydvgBaCs
Xdbl4Njx33Ff6r9Hu76C/V9HKtt8EdWi577erfb4ml232U0eVlidpCkycT4jdzfy+Vm+ZcM/2nPA
IcmlVyjeZ1IPW15/t7/n8xgk8dAn9PQ3PaIHDxw5wDN6NAKssGaaxddxsrLSvwKqCLukmi+KPyt7
1eUA5WPiIvWGWiyPuOzHahOLAsErS/nKs1WXj5HVR6yubXDUDMnEEO7Pyg2FuPG9eW8lOZOPi5PP
fjs34MIHrO77lnYgMv61re1rc1mX0dHxHz7su4b/3Bf8d4jrK9n/Z5zxH1WLsruS8jeGDdkBp4uf
ZC/EY7dffnoYNnyKsdSepfn4sRxinlU9nHNvz+Y0Drrd0zkbIeSxns+5jutWAV0Nx206GB960iPr
nFlBlGf5uXxT1wd3xHWMruO6L3iDp/NcOvoUFcrA8g4MQa1L9Szop8SAjfgPUu/6818Yoy/zfwe5
fulgAJGq1rFpxAI68LrhMBx0fRr43YEzDLsB9wYjYYfj0cDuXKyo5ybtvOjg4Z0FKPVf/uIHTuhd
dJjNvC5lXep/tGmP857jWT4InzP/z7LVIXhCC31+50JGZPm/gP31Qrbgb2jBcb3A4U0tuLqFwNSC
b1EKGQht7IOjWwgNLfDAYi5zbS5bgK9mVzLgAmckmxABt+QsdbgtKbm2baYU8ID7itIsBed+D05v
GCOZVYKy2y4NdWt0Q2set+2wPvJaSyHXDbFaQ17PZpaDRuw6igGIeB80el5219lExQ+46m4EjYPd
JsXDec15OSh3AzmAUS5FajjleIXPq38YJUo1Ib6BEKc09IOKkgKBD6Pl+4EmVrc4TcwDV8t21aC6
9anWPOqGzi4aVDdCaMgBE/L8wJZmPLi++ikd4B8AcK4B3CSlMTLm6lbqhgituFZghx4L/cfqoWYh
rRuhokJZoFn4eD1klXrQupVqch6lgbsPRWSaktGMXSu0A2qHbB+K6LqeVh1qtGYghlx0d1VEajRW
bC1gnDvtFZEajdEDD+uFnLp7cmXUaIVIJQS5e/tRocApFdZopUDNow71wj1okI6lLjWasWeFfuj7
nhSDXNuokLNBDJ5d9tloyhiVA+Y7dYHWorLLjGbqWy6gDq5i5aPdKq+IGY0UiLm+7ezsVpnREKE1
7riBzdprMzMZGbUt6gYQm709aTMzGR9S4Yx7KoA9XpvDijkmC5XUXHDy7PHazBxfUzJZKVLy0PVu
V2bgsW7IZIDQEGMBWEW4D1UMuadpmUwQaTkcsFi4qyaazBBbA+YAQmqviY7JGimzgJEsCMM9hWbH
ZIaSChi9GvweQnOgkw/XMdmpJOch4tiDKrol+4yGDJSYzbntt9FFLVHHaKzQEsAXFu4FbULupWkZ
TRVp+ZjV76iLjtEcobWQMV+FsZa6aDRHbgH095Wv3oNTdIx2iEQgGDJnT6rI/ZKc0VCBnMf8kCtV
xIQ+nRd4qtzD5FoGZ9dozCvE5IzLVTZPHkTJYTquuiYLYw5AUu5T39lRg1yTFWFr1EHQ2V6DXJMR
YUM+AM6QtkxXXJN5MNeyQZ2p6k5tcAuc4/ja47smu8BmHMBKtAkqhbqs4JoMAlqAzNpxVBEFF48a
u8EA+/0V65eGetF4zJyu74RhN+J80B0JxgMqItem/EH1Itc1+Xfgu+tx2/XdNpWWxj5Rx/VeFO/5
KJ5qxORpWWBxO+Q8CLb682aNKKGFa3KwSAUSNm7T1v58GzUNGbnJxUpyjuO5fito0UyqzPq50aaA
Ugjoz6EtAUEjLc/W6suNVhVYnm0znYnuYFXcaFXYmkddQ+V2o1Vxk1U5tuVw16d0e/2ynQZxk9VJ
Kj4L7fZ1o0ZqQcVqk3FKauDCuLcHBSq9CTcZMVByQxuATtvsppEWmHJJzGTskhjoKzW7rgYNMhk1
tAYG7XruDn7ZM5mrw6zAwVxge+Vxiwbp7nomU5VUQsBk+/JBAKc1OZO1IjmXOl7L9KaZlF9SMlky
UvICh4V8e3rDQx2TPKMpYyHZcZZTskcoY1BWZj2jQQMtyMgcuitG8IwGi6153N9FFY3myC3XdjzW
YjKmnTPzjHaIVDhW7/ajin5FzWinSM0PvX04M+bohMM3GjJQgrjr+i0qmAHTcvCNxgot+ba/XLd/
hCZCtqppGS0VaYEX29Up+kZjhMZA8cE3tNdE32iLnuW7zG4u4ZbDMhoYNsB9zus9qU3uwvhNLfgW
biQKgjZlZN9oTiGkHNS13V2N3DeaDbYGWmHXp6s389ZkES6zKHiLMNxe2W0XcAKTNUgqYeC47adc
m6kBG/WoApPNID1gdqCKJo+z81CXdgOTwQAhZnMWeHsxThpq5xWY7AlpwcDDnTUoMBmVbA2SHb6D
BgUm43J9wP34b18KZLI/SSTw9ATE4xWI2WXWFJiMFch5NqUuo22rYM3JTOkZApMtS2JeyHzamLyC
71CNhCbl4NwKXdtz6K4ZUWhSDtmaD2g8aK8coUk5uAfA2MVsZXudwVwS8rv+EBr1XTroRjYFJnuh
cN3BeDgQzsNKQqHJkmHIgBlsTwGR5pLQlj4tSkJfq6hUKyZD5aHleQ6oM93iDrbxsMRxhtVamoof
OHbbeLKFGnjCclAmC5XkQpy/ahFOtpEqZ/gMS8AUJZ87gAjbwEaFebhhiZdsCURZri7ZGpm2iYN5
jiZmirdIDLIuTwWT9irNjcvAsDVgthfQ1irN/7+9s+mN5DbCsM/+FYM9Zyb8LlJH52QDgYE4QA6J
EcxoZuy1vZKhVZAEQf57qprFHptT02RL7Y0/ug+xI0v1NrurikXyIVsgvYBoDnyWlt/ba5yx3O51
BGYVZ53Ls6Cvd0aa32W56zhlOY/VbOcKTUMt8CqwFzAvGPAJfLFKALOu6l4vEFlwp3E4ii49d/7b
C2BWNgaOhsr9niGwV4Mhq72Ouc/tmLn2AlOVzRhF0EJ75toLrNRgwQdlpuetrS03IXn5YMJpZeTV
0R+35VYnezif0EdMsttksH4x57Tfp/NxH08v43SXcKfrzA+0eBu1sdDVS082StvgVr/9pfhtNiOl
XzIDeCfmesJLaIuUUdECBCi91+3Vo8D9rYDiAa1l22Cs9a2BdMstS18jIHisEoKG3umylloAjjaB
w2M5mh/sgZdbUhpYSYwQVEqKyozOcmVaKxp+igLSx2I+pbmT/15g9gZrOMyzJkOYfcEt4HpoKOxo
UToXte0C3AuoHhqBHcQUGb5dwA8FVC+rJBNiN5XSUlMlQgVWj+Wcga4VhJbU+PjEMIZdTBqLxrCE
H2LXUp6iGM2wS0ppNbePEYA9NoYp2fWvYnqB1YM7o3YAzqELvdKDAr9SAeRjFUIQemd0GmrGlZAX
iD6WSy4u4kGxNEyKYlSKNkYFpoddZl8UYD20ROtmnnYILJITAxQxKaJJzNNDnOuMArHH1qJO/ZOL
XmD10A51QIq29S2UzQSQj1VsgqV8UacyWhaQPpbD6qlrS1DL7U1REkM596o+duCeoYSrgOqhJaAu
04BauH8W8KxBzCns5sxcXxQQLLYGBmL/DJkX6CugVX6FPgLOL+SMApqVVaK22IkvlBgDryp4geFi
OZOS6lkqafp9cSEpli1tInBYJ3U4I/ZkbEmKV7RktKJ5zEU6aTM6oxStg1gws/dKegH/ytbwCTjo
XxT1AtgFtMzvyUvsUs4oQF2sEq1zS2VGy7sKvcB1ZTmjPEDfRGsjx7ALCcxXVkroQapjU0ZgesML
0BfQMjcWFsGoviXApjPyOrQX2K9BjHKDMvL4/7YzCmxXtmasUjNwUi+gWzAssOO4zofJBXYePgs8
FlvA8USaGsWPj0aMLJpbSsF0rNB7gb2CO6d3GstnH1rsVW9ECewVqwRndP9sccNhPD9Xgb1iuQhW
LVH36qIkRRQpBeus6sP3Ws1ynCcEOou1sMhyc3OywF9la1hiYtXeHwYCegW0kmsxe2HGXMqDpGAb
VFIMuQxZwIPAFjkpMklOG61VXKJA4Dkggc6CO69RKcSUM2lr5MQvQqCvsiWsjJPpY5GbIyfOOwKf
xVpg7I1pzNu+KBBY2ZrVWGz0b07yAn2FhmiKN1lezn2NL3IgCmhWVrE4mFkomdkS9QLGxWI4RnU9
9F5vLhNwr6yUtAa1iP+MuUwAw1grxDC7SxfAsMGaUxiuc2aBBDAMaBEWi6NowqvnEbnxAhjGKh5v
d6H6EnMvv1eBC2O5gKOdRXIZPz4BDMtKmL4tdCzkY+3Ilq4DOd4pvUtgVFgml5mCEXmBCmOxhE2b
u5AvoGHZGm2VCDNmxgX8K9KaN3ZAgeNxgY5VoL5YhYrrhUbe2roidx2qLOdN0kuMvKE8vutYzkoh
qnJGRqNjZf9I1/GKljyWk/hClxl561jgg3QdrVlMK8e79GY4owB4sbVgU5zRswr8VhwWsXH8jm+3
Y6QhMFuDBcBhaWqi9b3uLABdrEIHsSxUJ2I9Vd6WGKMoF3QwsRdLaSTy8grESP2hVmPfcKvksEVI
jFESisbA9NKw5k33QUCxIq3rJQPOmJnAXxBYq2zNWhyn9h9REwTMKtKCkXIKexb5tq7X34MAWbEZ
h7fTwRIEAaAaLOiATpXHX+2FzyBwUYMVgyMvl0HkSSZBhmDi9hCj3kJQsN3jO99qdTzH88ke9ja9
eREEs4RPeQEUHLzA0S4f7dsgTKNhtDNr9d5fjvdmI1IKHoxgZ6Dk04OkZyJl18FMCtOnKY7PRHJx
tIBFX8Lh3DRRA8BGRBdPO2es102SoeXf3EsGgahiFYgAvbtpW2rjexbIK5ZLMdqe/dgtKV6HDgKh
lZVoVOm6ztDiUBNArUgr2jjmBnB9J2A179rzWxdwriyGRbFVM4fDQUC72BpE4/qLviDgXZEWtI0H
FXQL7+p2RinySAX/MNre+ZSGWjSR1aQoHdSMNbFnNNxQMoYzikB3ZSUaKOd80FqHZvcQ0K04nPSg
vNaxb5a5cdfY83GwCmRXFtMqaTPzNLYg4F1sjY5j619tCQLiFWlBmzpk11yH7vVFAfFilcATGAu4
oi5PWoxTEgPsRHum9lrNKl2TAHgNSljyp76jBTU7tUBvRTo2grgC24mKtVwRMx6LibGKYhqczksL
c1xRjMdIXau1MKMKEyiuOJwOEbVRTeq11xUFeItVEjjVSxs21HDgzWpSnJJawj7a9szLNDu70i4p
kOkQCo+9Ste8TIkfgd5CSxp9MRLHsYQvmsJIBgHuymLag4kz52WCgHhla0a5pPvZ+CBQXGjI7VLA
x6Nau326fVEKRFIBHfRCrqhVKGpSoA5qFnugJXyR5wiDAHhFYgGUtjb2HbnKGVagt+KwlI9lAJ9P
Mw0DBIHYYgtB83l/0zBAEFCtSDCAwo7bwTLxoMZHJwYfimm8Xzs3HgQgK1szHsuy/hWcIPBWgyGa
Xk4985RB4KwinTKARX/kswcXiCgBsMoq3uDId6kRWHLFucSQIjnHpza25ykbYmVrdxAgraxFR27n
YyPa04cCFBXvXNxhmRH4rLYZ7iWAT2yNeKV+2CEIzE+882pHlDOEjtV6rLduTLqlLS3UbwHOabs3
Rm+V2R/P6QwnHJS/aNJtoTchZbbhFAKsDHTHBxoaDcNk4X7e71zKdPTOfbI8wTSREFqt50XhIEBu
WQUrDx96Nzk11IweGyXlyUEu0Divo49tNYyPp1omZLIlKWd6Tecp6xT7Tt9t3HXkNeEggHWsBQrm
LsMFgbLL1jDbgwD63fRFAaRDQ2aHg1PX+aGHINBxkWgJnYLiudsF/Fkg41gllY749f7seM9eENi4
QY22duKo7PXuXM41DwI3x0oQUuo6TJoDQwDnsqWg6FzAJdwZxrsWg5C00DfVTMQhCHRctgYay+YZ
oxcBfot0/AbWq5Y3+yzgigIYxyqJEscyrmgdn7IYBDYuyxmtOk/RaWiFMm8s8G5pWN7Hcb02c1+r
wLUN1uibPTb0b2AKArOWBlggqOSEzSfXRbjAog0WXFR0Xkw7092qsbC+xv8Bc8AS9qS3/pz2Jxvu
76O5f1mNJbCLiTATosCN6iqPJu9JW6/Xl93RrQlIYbrT+CKGo19as3Ktt1DGbQJqOKhEZQtM15VL
Gu88lvVAgUhkPZe07/n8TEPLBH6PApWYlbRBn+g5vJG3zQUBOMyW8OmZvkN4GjedynS0QBxmKbDY
88/kkINAHbK1ZFzq36cUBKIwDRuqwUSl20OGPl8USENWwQcde6flWmrJltcqhekgl1w+NLGnY5sU
C2PTpDAzYeejxdc6l78QUMBsDYewmF7736tAAg6GMDf7lLpZA4HxYzOJjr/rYA0Erm+wEKm8b4zs
y76qIDB9iVaF8LFg6u08eyEIXF+iqeyEzZTO3r3cCMSb3fR9vD+gl7jzNt3Tvx1OFptyTIfDC7tp
AXMdHpgOtMWg4wydxj1p62B13d+S62YLUgq2A6ceYfqIXB4FCgQpWwgVd3T/9f7hq+o22OcENDQb
oS+V/Wj1QTLCZZiA6LGRhEXo1KuF8jwlZyULyQYbw/RtMHoHAnrHRrA1YbKeNGxB8lFrdljFeAeT
KymWLUg+2mfBsQXJQdFCovNxoD3JMp1seGQLAobHKs541T/JMqlGn5tiOdHbSQ6Tm+/huBpShhFk
EKC+rDR81bWDnSm8DwhcX7YULNZivZOGjQdU7lqMINJKMcJMdAYEFDBbA/qiQ/9GEhBov0SrnBZ8
1M3zRJq+yLcrQH6sAnjH/RPY02plhyYIpB/LJe/y0S095eikWihxJsCAWYzY3jykaZ5WDAKWl+4c
ji6ssi7O9Q6BzWNrAXNU/5QyCPhdovUdOmff5KPkXjLVst9qpY5bsNFs0zHtt2f64vHRnAFO5kU1
3EJvQUqZ+Nycco6jaroQbDRsLAR/te87W5FSnVe7QEBvkztpPcMx7qQUSCrJGN4G2JFTGmrU7Cwn
cJYs57A69X05paEWeDsPCGRkos2STjur5sJtIOCR2ZqhzW79q50gEJDZEFb4cGOW8XqcAALbmM3Q
CVbC56WuxgkgMIspnwqdMIincfqyOQAEXDEbicZxGdbVGtHbyQx9farxsbZb+dHFfdxirJy2h7M9
bjFwzs4e7fmo4WX5USB38S7jLibnwJie1DZ5T9qG1Xd/W76bLYhZmDaQxxRNY2MLHxULNTRr7pS6
UzikGr4AOAnI8aCsBmKLBRNN4vN7J7ucad8uZWwNwl5UsNPp3ZvfDKRSjdQw7EUt8lJ8Y0DVUopF
yMlCOKK2vBzftzEGahC2WKI9DT721g81AJutWPrCXoLQt6e60XYTXLlluCFG8TjzZD2oWdjRGAas
s/27a6DGXLMhTyB05LBawJ9rxPWiQsdf9oKGDbXEJy9BjcGOakGBhx4Oo/VSS61W47KjEs29dJ04
GjRbEmOQPkWDY8nOzxk17tp7XrCCGpsdxbQh/GamL9bY7MVackw29Plijc0OhvQw92esbp010e2L
UhySStKRcY/X+yKkoiYF6qDmlFc922uayZVHejVdm5Wwb/NOqzymbG1p4D6uJjazJbvTio4I7ls7
bdy1S6aIScFKYhqUsXOruJreHK0ZF2Z8WgtqbjPbiTu8JRcX6+ZrqPOignWG6Z05baZFdpAa7ryo
pdR3+G2vK9Zc56gEOMz1XTu9OMHW3Ga2lHYKi0+d+o7gaSXzsrsGarTzIpZob/9cVxTjEa15H9KM
idMa2xzs0BfTY1K852cBV6yZzlElWc+A9etdMUJpkxSmgxqKdX3WqdWuUUkKZFTyliiInqzIm2ug
pjuzJU8fGyona7/aFdV421KskpjXOHSbiVlBDXlerOFD6CdKoAY4sx10aWuCX6yDrsHOUQXbw2G4
wOhHMRoONf55kXMhdJ6e06oGSr1YQ6Cjlie8qTV5zG+hRjsHI8O6YEJPvF6Nv16brHHB0YIeRmId
K4s1BnixEKzU0V4PpGtiL1uAHVagkXujGR5e03vFmlWaDnfpd/Ea4BsNWZrAevknnfbb41EReHQ6
bpO991ujz9Gdoz2cDoeXzbT9SvxASqs2DLhbCrFnvnDyyWJT4FfucdmMlDXJjMMHEHrmC2vKs1gI
ePGbaM8X1gDnaARU+aBDT2tqevNiJlgtbJO/bk0NZRYLkXCm/AGG5kE4ULOY2UjcBSwIVeidZqpB
zGwl0deF6ADvZrc57d9lmaoGMS8qHgvY/m5zWk3xxxChBjEvcgFfUc/+6JZUmTWsqbmiBDhC7Nm6
NU4a1lDcYMjpHbgQo+o7NqJx00bzxhqomblRzLuo4txsU4Nzo7VgghV2dt/MNjU6lw25ncMI5m9Y
vsYXy+1KwTeoBELSlvFFsOz5NYd3UcP+yfRNYE+/VT5NB2pWb1TCnNI128d5pSb2ih3aPq9i7wzL
9LtIujweKVJJjD5YPxMFhRryuxgLoO2MYW0N+mVDtExmfILFHFGMQlKhmaf+iedJNVtOr441NjjK
4cgAus7JbjVsVBLjOOG41hPmtUguS+z2sSYRRzFnbJi7cS/WVOLFWlRJ9U/SxRo8HAx5i72zwmKv
tdmm04VizRteVLp5soZUOXY31sDhRYr61L6Fi0ZSUKwkhTEq0ccSlO85FkyXe5bi2HusszzG+CKp
jD7mzGJSOJNYsoE3Ps1wxBpJvFhL3s/42nWsqUM0pNEWDuvpA1UL5bJYw4YXFavDjFXhRi7jiflY
g24XuRFtfGV9V9p1HcaDkFbYe7ueAo/PYoo17JYt6Z3CSjul3kW06aTonGax62DNYmCVmu2K1/HI
xtDaLFe8Dkc9EA5YwwTXQTjEGnfLFmgJxXjn25N8fc5cU24XlYDF+EIVYjlYLNZQ0kUt2R8eSvRy
Z+aJ21hDSaMS7QCfc5hTrIGkbMnttNUU8Ys4s+JNE7GGli5iKWiYufQRa3ZptEZ06wxMNNYIUzYU
dtj18hzLEq4oxh6J0DL+QjWiVra8VzFCSS4km3cN9Uw4T6qVY5BiTU2NYgBlJa454RwF5knTjtQ0
rObNRFeiwDZla1j7zTiFJArUkh7W10IC3pT8EmT8sAWlz1uwZ7uNZ61pr+ghnM7udLTHNy+ZqF3o
JUgJEx8bvgCne7b4Nxqm7a/8dWcrUp4z2M/6QLhKI6O0HiFPxUWBTssqAQNc93ZuDTUcbxc5KUsO
cnTGY+em6JaaL+9BypY044+dCZ93Ob3qEAV2jS1gIT29ZlDeohRQZMFa74SjX35U5GDYf/RbuHa/
//67/cPum/ePDz+ZhsILy0r6J1ZA6of/pMuBVh9pLFawADfG4M/pCzvmo436ye7oB9c/ML6eNpuP
Hr56fDf1e63//gu9/vPx5g09gefT8e/75zd3mxqf9nQeEL4lDBf61dyv0e/d6tXwtyiPYLe2+evH
mw0KbDZvvtsfTt/RX+01/Qb+5Nu3mHfxB5iAn0/8M3TF+1P5Q/z/n5yOj9/m/7Z585fHx+Mb+tcv
8y8/n/71PBrYHOhXNw+PT89fb54e98fN8+Pmn/gX6NzH4QcsMfbkm5LSwjbdJ8xrOsL2YO/TNvpw
OJ5UOh8PigT/+7vrZhzmNOMPtIP4bWnHZ/94enz46nZLhv3Gbzf7t0/fY2uoHd8Mf7E5Ye8/0Yrz
mY5hsilt994ftseT8VGf9k5pf6sVz3Na8ef9u+/fPuBPuB2fP+GdPk28kmf+g807HC9ROx7zX0y/
DtjCPTogOH3Y7pXGJoV0cu5wvj+c7K2G3NcNeX/ao9iNlny2x8GVdN9fDH+1OT8+bYbf2bx92Dx/
fdp8/sWnf/r0i83fyi9kg397szk8/ms30ZKpbxjdaMm3s1ryCbrKtxgi023h33pda6aPVL3Rmndz
HOyP+6e3D/viXl9gafz4fn/bvd4Nv7457P+9eY9B/p487D3/0a1GTB9WdqMRe/NzS1nTR9PcSllz
mvEhUtb0juZbKWtOKz5QypreRnkrZdUN+TmkrGlC7VbKmtWSD5iypqc/bqWsOQ72AVLW9IiLGvHx
5suP//v/riPXa73Wa73Wa73Wa73Wa73Wa73Wa73Wa73Wa73Wa73Wa73Wa73Wa73Wa73Wa73Wa73W
a73W68Nf/wNQkPE5AGgBAA==
