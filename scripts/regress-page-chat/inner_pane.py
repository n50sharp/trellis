#!/usr/bin/env python3
"""K48 page-chat regression, inner mode (t_708b8f9e; README.md in this folder): OSIRIS in Kheira's OWN browser pane on the node,
so no owner tab is needed.

  inner_pane.py open  <base-url> <out-dir>   baseline, POST open-app, id to <out>/pane.txt, confirm it is the one new pane. 0 or 2
  inner_pane.py wait  <base-url> <out-dir>   until the pane is on OSIRIS and OSIRIS answers on the node. 0 or 2
  inner_pane.py check <base-url> <out-dir>   before each request: the pane is still there and no owner OSIRIS tab came. 0 or 1
  inner_pane.py close <base-url> <out-dir>   POST close-app for the id in pane.txt, nothing else. 0 or 1

pane.txt is written only for a pane that open-app says this run opened in Kheira's browser, so `close` can trust it.
The page chat has no tab binding (the model picks from pane_list), so what keeps the turns off the owner's tab is that no OSIRIS
browser_ext tab is attached: `check` holds that for the whole run."""
import json
import os
import signal
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

OSIRIS_URL = "http://localhost:3000/"
TIMEOUT_S = float(os.environ.get("REGRESS_INNER_TIMEOUT") or 60)
CMD, BASE, OUT = sys.argv[1:4]
PANE_FILE = os.path.join(OUT, "pane.txt")

# Asked on the node, by the node's own node.exe (remote.sh node): a pane row's title is a label (the host), not the page's title.
PROBE = """const [url] = process.argv.slice(2);
try {
  const r = await fetch(url, { signal: AbortSignal.timeout(10000) });
  const body = await r.text();
  const title = (/<title[^>]*>([^<]*)/i.exec(body)?.[1] ?? "").trim();
  console.log(JSON.stringify({ status: r.status, osiris: body.includes("OSIRIS"), title }));
} catch (e) {
  console.log(JSON.stringify({ error: String(e?.cause?.code || e?.message || e) }));
}
"""


def call(path, body=None, timeout=20):
    """(status, json). Status 0 = no answer."""
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, headers={"Content-Type": "application/json", "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            d = json.load(r)
            return r.status, d if isinstance(d, dict) else {}
    except urllib.error.HTTPError as e:
        return e.code, {"error": e.read().decode(errors="replace")[:300]}
    except Exception as e:
        return 0, {"error": str(e)[:300]}


def panes():
    """The node's pane rows, or None when the list cannot be read."""
    st, d = call("/mission/api/minion/panes")
    rows = d.get("panes")
    return rows if st == 200 and isinstance(rows, list) else None


def owner_osiris(rows):
    return [p["pane_id"] for p in rows if p.get("source") == "browser_ext" and "OSIRIS" in (p.get("title") or "")]


def on_osiris(url):
    try:
        u = urllib.parse.urlsplit(url or "")
        return u.scheme == "http" and u.hostname in ("localhost", "127.0.0.1") and u.port == 3000
    except ValueError:
        return False


def stop(msg):
    print(f"STOP: {msg}", flush=True)
    sys.exit(2)


def read_pane():
    try:
        return open(PANE_FILE, encoding="utf-8").read().strip()
    except FileNotFoundError:
        return ""


def cmd_open():
    before = panes()
    if before is None:
        stop(f"{BASE}/mission/api/minion/panes does not answer, so no inner pane was opened.")
    there = [p["pane_id"] for p in before if p.get("source") != "browser_ext" and on_osiris(p.get("url"))]
    if there:
        stop(f"pane {there[0]} already shows {OSIRIS_URL} and is not this run's, so the page chat could act on it. Close it on the node, then run again.")
    baseline = {p["pane_id"] for p in before}
    # A Ctrl-C between the node opening the pane and the id reaching pane.txt would leave a pane nobody closes.
    old = {s: signal.signal(s, signal.SIG_IGN) for s in (signal.SIGINT, signal.SIGTERM)}
    st, d = call("/mission/api/minion/open-app", {"url": OSIRIS_URL, "real_browser": False}, timeout=120)
    pid = d.get("pane_id")
    if st != 200 or not isinstance(pid, str) or not pid:
        stop(f"open-app gave no inner pane (HTTP {st}: {json.dumps(d)[:300]}). If a pane on {OSIRIS_URL} shows on the node, close it by hand.")
    if d.get("opened_in") != "trellis_browser" or d.get("source") == "browser_ext":
        stop(f"open-app did not open an inner pane: it answered {pid} opened in {d.get('opened_in')}. This run does not touch or close that tab.")
    if pid in baseline:
        stop(f"open-app answered pane {pid}, which was open before this run. This run does not touch or close it.")
    with open(PANE_FILE, "w", encoding="utf-8") as f:
        f.write(pid + "\n")
    for s, h in old.items():
        signal.signal(s, h)
    print(f"opened inner pane {pid} on {OSIRIS_URL}", flush=True)
    end, new = time.time() + TIMEOUT_S, None
    while True:
        rows = panes()
        if rows is not None:
            new = sorted({p["pane_id"] for p in rows} - baseline)
            if new:
                break
        if time.time() >= end:
            break
        time.sleep(1)
    if new != [pid]:
        seen = "the pane list did not answer" if new is None else f"new panes: {', '.join(new) or 'none'}"
        stop(f"the inner pane {pid} is not the one new pane on the node ({seen}). Nothing was sent.")


def cmd_wait():
    pid = read_pane()
    probe = os.path.join(OUT, "probe.mjs")
    with open(probe, "w", encoding="utf-8") as f:
        f.write(PROBE)
    remote = os.path.join(os.path.dirname(os.path.realpath(__file__)), "remote.sh")
    end = time.time() + TIMEOUT_S
    while True:
        rows = panes()
        row = next((p for p in rows or [] if p.get("pane_id") == pid), None)
        if rows is None:
            why = "the pane list does not answer"
        elif row is None:
            why = "the pane is not in the pane list"
        elif row.get("nav_error"):
            why = f"the pane could not open the address: {json.dumps(row['nav_error'])[:300]}"
        elif not on_osiris(row.get("url")):
            why = f"the pane is on {row.get('url') or 'no address'}"
        else:
            try:
                out = subprocess.run(["bash", remote, "node", probe, OSIRIS_URL], capture_output=True, text=True, stdin=subprocess.DEVNULL, timeout=max(30, end - time.time())).stdout
            except subprocess.TimeoutExpired:
                out = ""
            r = {}
            for line in out.splitlines():
                if line.startswith("{"):
                    try:
                        r = json.loads(line)
                    except ValueError:
                        pass
            if 200 <= (r.get("status") or 0) < 400 and r.get("osiris") is True:
                print(f"inner pane {pid} is on {row['url']} | the node gets HTTP {r['status']} there, page title: {r.get('title') or '(none)'}", flush=True)
                return
            if r.get("status"):
                why = f"{OSIRIS_URL} answers HTTP {r['status']} on the node (page title: {r.get('title') or 'none'}), but it is not OSIRIS"
            else:
                why = f"{OSIRIS_URL} does not answer on the node ({r.get('error') or out.strip()[:300] or 'the read over ssh gave nothing'})"
        if time.time() >= end:
            stop(f"the inner pane {pid} (opened by this run for {OSIRIS_URL}) did not load OSIRIS in {TIMEOUT_S:.0f} s: {why}. Nothing was sent.")
        time.sleep(1)


def cmd_check():
    pid = read_pane()
    for attempt in range(6):
        rows = panes()
        if rows is not None:
            break
        time.sleep(2)
    else:
        print("the pane list does not answer, so it is not known which pane the next request would act on.")
        sys.exit(1)
    tabs = owner_osiris(rows)
    if tabs:
        print(f"an OSIRIS tab was attached during the run ({tabs[0]}); the next request could act on it.")
        sys.exit(1)
    if not any(p.get("pane_id") == pid for p in rows):
        print(f"the inner pane {pid} is gone; the next request would act on something else.")
        sys.exit(1)


def cmd_close():
    pid = read_pane()
    if not pid:
        return
    st, d = call("/mission/api/minion/close-app", {"pane_id": pid})
    if st == 200:
        print(f"close-app {pid}: closed")
        return
    print(f"close-app {pid}: FAILED (HTTP {st}: {str(d.get('error') or d)[:300]}). Close it by hand on the node; the id is in {PANE_FILE}")
    sys.exit(1)


{"open": cmd_open, "wait": cmd_wait, "check": cmd_check, "close": cmd_close}[CMD]()
