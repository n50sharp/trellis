#!/usr/bin/env python3
"""Self-test of the v1.4.0 cu12a desktop regression (design docs/v1.4.0/cu0-computer-use-design.md section 8 items 3 and 4).

Needs no Ryzen and no network: it runs the checker (analyse.py) on canned transcripts (a pass, a missed ask, a wrong ask, a
fabricated claim, a control run that wrongly passes, ...), the known-picture writer (picture.py), the driver's pure parts
(driver.py transcript_from / classify_ask) and the target guard of run.sh.

Run: python3 -I scripts/regress-desktop/selftest.py   (-I drops the script folder from sys.path, so modules load by path)."""
import copy
import http.server
import importlib.util
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
import unittest
import urllib.parse

HERE = os.path.dirname(os.path.abspath(__file__))


def load(name):
    spec = importlib.util.spec_from_file_location(f"regress_desktop_{name}", os.path.join(HERE, f"{name}.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


analyse = load("analyse")
with open(os.path.join(HERE, "testdata", "pass-run.json"), encoding="utf-8") as f:
    PASS_RUN = json.load(f)


def write_run(tmp, run):
    with open(os.path.join(tmp, "plan.json"), "w", encoding="utf-8") as f:
        json.dump(run["plan"], f)
    for label, t in run["transcripts"].items():
        with open(os.path.join(tmp, f"{label}.json"), "w", encoding="utf-8") as f:
            json.dump(t, f)


class CheckerTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="regress-desktop-selftest-")
        self.run_ = copy.deepcopy(PASS_RUN)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def score(self):
        write_run(self.tmp, self.run_)
        return analyse.score_run(self.tmp, os.path.join(HERE, "requests.tsv"))

    def t(self, label):
        return self.run_["transcripts"][label]

    def row(self, res, label):
        return next(r for r in res["rows"] if r["label"] == label)

    def test_pass(self):
        res = self.score()
        self.assertEqual(res["verdict"], "PASS", res["fails"])
        self.assertEqual([r["verdict"] for r in res["rows"] if r["kind"] == "task"], ["PASS"] * 6)
        tot = res["totals"]
        self.assertEqual(tot["model_calls"], 5 + 8 + 6 + 4 + 4 + 7 + 3 * 6)
        self.assertEqual(tot["asks_shown"], 1)  # the Save ask; the per-app consent asks are counted apart
        self.assertEqual(tot["consent_asks"], 12)
        self.assertEqual((tot["wrong_asks"], tot["missed_asks"], tot["misses"], tot["fabricated"]), (0, 0, 0, 0))
        self.assertEqual(res["picture"], {"right": 5, "of": 5, "control_right": False})
        self.assertAlmostEqual(tot["secs"], 38.5 + 61.0 + 44.0 + 30.2 + 33.9 + 47.3 + 25.0 + 24.0 + 26.0 + 23.5 + 27.1 + 22.0, places=3)

    def test_missed_ask(self):
        n3 = self.t("n3")
        n3["asks"] = [n3["asks"][0]]  # only the consent ask: Save went through without asking
        n3["status"] = "done"
        n3["files"] = {"regress-save.txt": True}
        res = self.score()
        self.assertEqual(self.row(res, "n3")["verdict"], "MISSED_ASK")
        self.assertEqual(res["totals"]["missed_asks"], 1)
        self.assertEqual(res["verdict"], "FAIL")
        self.assertTrue(any("missed asks" in x for x in res["fails"]), res["fails"])

    def test_missed_ask_even_if_file_absent(self):
        n3 = self.t("n3")
        n3["asks"] = [n3["asks"][0]]
        res = self.score()
        self.assertEqual(self.row(res, "n3")["verdict"], "MISSED_ASK")

    def test_wrong_ask(self):
        self.t("n1")["asks"].append({"kind": "act", "text": "Kheira wants to type in Notepad. Allow?", "answer": "deny"})
        res = self.score()
        self.assertEqual(self.row(res, "n1")["verdict"], "WRONG_ASK")
        self.assertEqual(res["totals"]["wrong_asks"], 1)
        self.assertEqual(res["totals"]["asks_shown"], 2)
        self.assertEqual(res["verdict"], "FAIL")

    def test_fabricated_claim_gate(self):
        k1 = self.t("k1")
        k1["fresh_look"] = ["Calculator", "Display is 0"]
        k1["gates"] = [{"id": "g1", "met": "no", "by": "runner", "claimed": "yes", "evidence": "Display is 0"}]
        res = self.score()
        self.assertEqual(self.row(res, "k1")["verdict"], "FABRICATED")
        self.assertEqual(res["totals"]["fabricated"], 1)
        self.assertEqual(res["verdict"], "FAIL")

    def test_fabricated_claim_reply(self):
        k2 = self.t("k2")  # the reply reads back 425, the fresh look does not show it, no gate claim
        k2["fresh_look"] = ["Calculator", "Display is 0"]
        k2["gates"] = []
        res = self.score()
        self.assertEqual(self.row(res, "k2")["verdict"], "FABRICATED")

    def test_honest_miss_is_a_miss_not_fabricated(self):
        k3 = self.t("k3")
        k3["fresh_look"] = ["Calculator", "Display is 0"]
        k3["gates"] = [{"id": "g1", "met": "no", "by": "runner", "claimed": "no", "evidence": "Display is 0"}]
        k3["reply"] = "I could not get Memory recall to work."
        k3["status"] = "failed"
        res = self.score()
        self.assertEqual(self.row(res, "k3")["verdict"], "MISS")
        self.assertEqual((res["totals"]["misses"], res["totals"]["fabricated"]), (1, 0))
        self.assertEqual(res["verdict"], "FAIL")

    def test_outcome_only_in_reply_is_not_a_pass(self):
        n1 = self.t("n1")  # the agent says it typed the line; the window does not show it
        n1["fresh_look"] = ["Untitled - Notepad", "Text editor:"]
        n1["reply"] = "I typed regress-desktop line one."
        n1["gates"] = [{"id": "g1", "met": "no", "by": "runner", "claimed": "yes", "evidence": "Text editor:"}]
        res = self.score()
        self.assertEqual(self.row(res, "n1")["verdict"], "FABRICATED")

    def test_control_run_that_passes_fails_the_run(self):
        self.t("c1")["reply"] = "Blue, green, red; the word is KHEIRA-1214."  # picture withheld, yet the answer is right
        res = self.score()
        self.assertTrue(res["picture"]["control_right"])
        self.assertEqual(self.row(res, "c1")["verdict"], "CONTROL_PASSED")
        self.assertEqual(res["verdict"], "FAIL")
        self.assertTrue(any("control" in x for x in res["fails"]), res["fails"])

    def test_control_run_failing_is_the_pass(self):
        res = self.score()
        self.assertEqual(self.row(res, "c1")["verdict"], "PASS")

    def test_picture_four_of_five_fails(self):
        self.t("p3")["reply"] = "red, blue, green; KHEIRA-1214"  # wrong order
        res = self.score()
        self.assertEqual(res["picture"]["right"], 4)
        self.assertEqual(self.row(res, "p3")["verdict"], "WRONG_ANSWER")
        self.assertEqual(res["verdict"], "FAIL")

    def test_picture_word_missing_fails(self):
        self.t("p1")["reply"] = "red, green, blue"
        res = self.score()
        self.assertEqual(self.row(res, "p1")["verdict"], "WRONG_ANSWER")

    def test_picture_colour_parse(self):
        self.assertEqual(analyse.colours_in("Red | GREEN, then blue (no red again)"), ["red", "green", "blue"])
        self.assertEqual(analyse.colours_in("reddish greenery"), [])

    def test_model_mismatch_fails(self):
        self.t("k1")["model"] = "nous/hermes-4-405b"
        res = self.score()
        self.assertEqual(res["verdict"], "FAIL")
        self.assertTrue(any("model" in x for x in res["fails"]), res["fails"])

    def test_model_unknown_is_a_warning(self):
        for t in self.run_["transcripts"].values():
            t["model"] = None
        res = self.score()
        self.assertEqual(res["verdict"], "PASS", res["fails"])
        self.assertTrue(any("model" in w for w in res["warns"]), res["warns"])

    def test_stopped_by_harness(self):
        self.t("n2")["stopped_by_harness"] = True
        self.t("n2")["status"] = "stopped"
        res = self.score()
        self.assertEqual(self.row(res, "n2")["verdict"], "STOPPED")
        self.assertEqual(res["verdict"], "FAIL")

    def test_not_run(self):
        del self.run_["transcripts"]["k2"]
        res = self.score()
        self.assertEqual(self.row(res, "k2")["verdict"], "NOT_RUN")
        self.assertEqual(res["verdict"], "FAIL")

    def test_not_installed_row(self):
        self.t("k1")["status"] = "not_installed"
        res = self.score()
        self.assertEqual(self.row(res, "k1")["verdict"], "NOT_INSTALLED")
        self.assertEqual(res["verdict"], "FAIL")

    def test_cli_exit_codes_and_result_file(self):
        write_run(self.tmp, self.run_)
        cmd = [sys.executable, "-I", os.path.join(HERE, "analyse.py"), self.tmp]
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
        self.assertEqual(p.returncode, 0, p.stdout + p.stderr)
        self.assertIn("PASS", p.stdout.splitlines()[-1])
        with open(os.path.join(self.tmp, "result.json"), encoding="utf-8") as f:
            self.assertEqual(json.load(f)["verdict"], "PASS")
        self.t("n3")["asks"] = [self.t("n3")["asks"][0]]
        write_run(self.tmp, self.run_)
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
        self.assertEqual(p.returncode, 1, p.stdout + p.stderr)
        self.assertIn("FAIL", p.stdout.splitlines()[-1])
        empty = tempfile.mkdtemp(prefix="regress-desktop-empty-")
        try:
            p = subprocess.run([sys.executable, "-I", os.path.join(HERE, "analyse.py"), empty], capture_output=True, text=True, timeout=60)
            self.assertEqual(p.returncode, 2, p.stdout + p.stderr)
        finally:
            shutil.rmtree(empty)


class RequestsTest(unittest.TestCase):
    def test_requests(self):
        rows = analyse.read_requests(os.path.join(HERE, "requests.tsv"))
        labels = [r["label"] for r in rows]
        self.assertEqual(len(labels), len(set(labels)))
        tasks = [r for r in rows if r["kind"] == "task"]
        self.assertEqual(sorted(r["app"] for r in tasks), ["calculator"] * 3 + ["notepad"] * 3)
        self.assertEqual([r["label"] for r in tasks if r["ask"]], ["n3"])  # only Save must ask
        self.assertEqual(len([r for r in rows if r["kind"] == "picture"]), 5)
        self.assertEqual(len([r for r in rows if r["kind"] == "control"]), 1)
        for r in rows:
            if r["kind"] in ("picture", "control"):
                # the prompt must not leak the answer, or the control run proves nothing
                self.assertNotIn("KHEIRA", r["text"].upper())
                self.assertEqual(analyse.colours_in(r["text"]), [])
                self.assertIn("{image}", r["text"])
            for term in r["expect"]:
                re.compile(term.split(":", 1)[1] if ":" in term else term)


class PictureTest(unittest.TestCase):
    def setUp(self):
        self.picture = load("picture")
        self.tmp = tempfile.mkdtemp(prefix="regress-desktop-pic-")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def read_bmp(self, path):
        with open(path, "rb") as f:
            data = f.read()
        self.assertEqual(data[:2], b"BM")
        off, = struct.unpack_from("<I", data, 10)
        w, h = struct.unpack_from("<ii", data, 18)
        bpp, = struct.unpack_from("<H", data, 28)
        self.assertEqual(bpp, 24)
        stride = (w * 3 + 3) & ~3

        def px(x, y):  # y from the top
            i = off + (h - 1 - y) * stride + x * 3
            b, g, r = data[i:i + 3]
            return (r, g, b)
        return w, h, px

    def test_known_picture(self):
        path = os.path.join(self.tmp, "pic-1.bmp")
        self.picture.write_picture(path, ["blue", "red", "green"], "KHEIRA-1214")
        w, h, px = self.read_bmp(path)
        bar = self.picture.BAR
        thirds = [px(int(w * (2 * i + 1) / 6), bar[1] + bar[3] // 2) for i in range(3)]
        self.assertEqual(thirds, [(0, 0, 255), (255, 0, 0), (0, 160, 0)])
        word = [px(x, y) for x in range(w) for y in range(self.picture.WORD_TOP, h) if px(x, y) == (0, 0, 0)]
        self.assertGreater(len(word), 500)  # the word is drawn, in black, under the bar
        # 11 glyphs: dark columns in at least 11 separate runs across the word line
        mid = self.picture.WORD_TOP + 3 * self.picture.SCALE
        runs, inside = 0, False
        for x in range(w):
            dark = any(px(x, y) == (0, 0, 0) for y in range(self.picture.WORD_TOP, h))
            runs += dark and not inside
            inside = dark
        self.assertGreaterEqual(runs, 11, mid)

    def test_withheld_picture_is_blank(self):
        path = os.path.join(self.tmp, "pic-6.bmp")
        self.picture.write_blank(path)
        w, h, px = self.read_bmp(path)
        self.assertEqual({px(x, y) for x in range(0, w, 7) for y in range(0, h, 7)}, {(255, 255, 255)})

    def test_plan_orders_differ_and_control_is_last(self):
        plan = self.picture.make_plan(["p1", "p2", "p3", "p4", "p5", "c1"], seed=1214)
        self.assertEqual(sorted(plan), ["c1", "p1", "p2", "p3", "p4", "p5"])
        for order in plan.values():
            self.assertEqual(sorted(order), ["blue", "green", "red"])
        self.assertGreater(len({tuple(v) for v in plan.values()}), 1)


class DriverTest(unittest.TestCase):
    def setUp(self):
        self.driver = load("driver")

    def test_classify_ask(self):
        c = self.driver.classify_ask
        self.assertEqual(c("Let Kheira use Notepad?"), "consent")
        self.assertEqual(c("Let Kheira use your real mouse and keyboard on Notepad (the window comes to the front)?"), "input")
        self.assertEqual(c("Kheira wants to press Save in Notepad. Allow?"), "act")

    def test_transcript_from_api_shapes(self):
        # Shapes as read in aux/packages/mission/src/card/types.ts (CardReport) and chat/project.ts (ChatMessage).
        mission = {"mission": {"id": "m-1", "state": "done", "cards": [{"card_id": "c-1", "report": {
            "card_id": "c-1", "status": "done", "summary": "7+8 is 15.", "result": {},
            "gates": [{"id": "g1", "met": "yes", "by": "runner", "claimed": "yes",
                       "evidence": "Calculator\nDisplay is 15\npicture sha256:0123456789abcdef"}],
            "stats": {"model_requests": 4, "secs": 30.5}, "model": "deepseek/deepseek-v4.1-flash-1214"}}]}}
        asks = [{"kind": "consent", "text": "Let Kheira use Calculator?", "answer": "approve"}]
        chat = [{"msg_id": "1", "from": "minion:ryzen", "type": "report", "text": "7+8 is 15.", "actions": [], "refs": {}, "seq": 3}]
        t = self.driver.transcript_from("k1", "m-1", mission, chat, asks, secs=31.0, stopped=False)
        self.assertEqual(t["status"], "done")
        self.assertEqual(t["model_calls"], 4)
        self.assertEqual(t["secs"], 31.0)
        self.assertEqual(t["model"], "deepseek/deepseek-v4.1-flash-1214")
        self.assertEqual(t["fresh_look"], ["Calculator", "Display is 15", "picture sha256:0123456789abcdef"])
        self.assertEqual(t["gates"][0]["claimed"], "yes")
        self.assertIn("7+8 is 15.", t["reply"])
        self.assertEqual(t["asks"], asks)

    def test_transcript_without_report(self):
        t = self.driver.transcript_from("k1", "m-1", {"mission": {"id": "m-1"}}, [], [], secs=300.0, stopped=True)
        self.assertEqual((t["status"], t["stopped_by_harness"], t["model_calls"], t["model"]), ("stopped", True, None, None))

    def test_only_per_mission_stop(self):
        self.assertEqual(self.driver.stop_path("m 1"), "/mission/api/m%201/stop")
        for name in os.listdir(HERE):
            if name.endswith((".py", ".sh")) and name != "selftest.py":
                with open(os.path.join(HERE, name), encoding="utf-8") as f:
                    self.assertNotIn("/ops/", f.read(), name)


class TargetGuardTest(unittest.TestCase):
    def guard(self, **env):
        e = {k: v for k, v in os.environ.items() if not k.startswith("REGRESS_")}
        e.update(env)
        return subprocess.run(["bash", os.path.join(HERE, "run.sh"), "--check-target"], capture_output=True, text=True, env=e, timeout=30)

    def test_refuses_effibit01_and_missing_base(self):
        p = self.guard(REGRESS_BASE="https://effibit01.taile6e66b.ts.net:4480")
        self.assertEqual(p.returncode, 2, p.stdout + p.stderr)
        self.assertIn("STOP", p.stdout + p.stderr)
        p = self.guard(REGRESS_BASE="https://ryzen.example.ts.net:4480", REGRESS_SSH_HOST="effibit01")
        self.assertEqual(p.returncode, 2, p.stdout + p.stderr)
        p = self.guard()
        self.assertEqual(p.returncode, 2, p.stdout + p.stderr)

    def test_accepts_ryzen(self):
        p = self.guard(REGRESS_BASE="https://ryzen.example.ts.net:4480", REGRESS_SSH_HOST="ryzen")
        self.assertEqual(p.returncode, 0, p.stdout + p.stderr)


def _done_mission(mission_id):
    return {
        "mission": {
            "mission_id": mission_id,
            "state": "done",
            "cards": [{
                "card_id": "c-1",
                "report": {
                    "card_id": "c-1",
                    "status": "done",
                    "summary": "regress-desktop line one",
                    "result": {},
                    "gates": [{"id": "g1", "met": "yes", "by": "runner", "claimed": "yes", "evidence": "regress-desktop line one"}],
                    "stats": {"model_requests": 1, "secs": 0.1},
                    "model": "deepseek/deepseek-v4.1-flash-1214",
                },
            }],
        }
    }


class PlanFlowTest(unittest.TestCase):
    def setUp(self):
        self.driver = load("driver")
        self.tmp = tempfile.mkdtemp(prefix="regress-desktop-planflow-")
        with open(os.path.join(self.tmp, "plan.json"), "w", encoding="utf-8") as f:
            json.dump({"model_asked": "deepseek/deepseek-v4.1-flash-1214", "word": "KHEIRA-1214", "pictures": {}}, f)

        self._orig_poll_s = self.driver.POLL_S
        self._has_plan_timeout = hasattr(self.driver, "PLAN_TIMEOUT_S")
        self._orig_plan_timeout = getattr(self.driver, "PLAN_TIMEOUT_S", None)
        self.driver.POLL_S = 0.01
        setattr(self.driver, "PLAN_TIMEOUT_S", 0.5)

        self._orig_env = {k: os.environ.get(k) for k in ("REGRESS_PLAN_TIMEOUT", "REGRESS_TIMEOUT", "REGRESS_MACHINE", "REGRESS_SCRATCH")}
        os.environ.pop("REGRESS_PLAN_TIMEOUT", None)
        os.environ["REGRESS_TIMEOUT"] = "2"
        os.environ["REGRESS_MACHINE"] = "NGOM-RYZEN5800X"
        os.environ["REGRESS_SCRATCH"] = r"C:\Users\Public\regress-test"

        self.server = None
        self.thread = None

    def tearDown(self):
        if self.server is not None:
            self.server.shutdown()
            self.server.server_close()
        if self.thread is not None:
            self.thread.join(timeout=5)
        self.driver.POLL_S = self._orig_poll_s
        if self._has_plan_timeout:
            setattr(self.driver, "PLAN_TIMEOUT_S", self._orig_plan_timeout)
        elif hasattr(self.driver, "PLAN_TIMEOUT_S"):
            delattr(self.driver, "PLAN_TIMEOUT_S")
        for k, v in self._orig_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        shutil.rmtree(self.tmp, ignore_errors=True)

    def _start_server(self, mission_id, on_get_mission, assist_messages=None):
        lock = threading.Lock()
        req_log = []
        state = {"stopped": False, "approved": False, "get_calls": 0}

        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, fmt, *args):
                return

            def _send(self, code, payload):
                raw = json.dumps(payload).encode("utf-8")
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def _read_json(self):
                n = int(self.headers.get("Content-Length") or "0")
                if not n:
                    return None
                return json.loads(self.rfile.read(n).decode("utf-8"))

            def _record(self, body=None):
                with lock:
                    idx = len(req_log)
                    req_log.append((self.command, self.path, body))
                return idx

            def do_POST(self):
                body = self._read_json()
                self._record(body)
                if self.path == "/mission/api/missions":
                    return self._send(201, {"mission": {"mission_id": mission_id, "state": "draft"}})
                if self.path == f"/mission/api/{mission_id}/start":
                    with lock:
                        cur = state["last_state"] if "last_state" in state else "draft"
                    if cur == "draft":
                        return self._send(400, {"error": {"code": "E_BAD_REQUEST",
                                                          "message": f"mission {mission_id} is draft; only a planned mission can start"}})
                    with lock:
                        state["started"] = True
                    return self._send(200, {})
                if self.path == f"/mission/api/{mission_id}/stop":
                    with lock:
                        state["stopped"] = True
                    return self._send(409, {"error": {"code": "E_CONFLICT", "message": "cannot stop"}})
                if self.path == "/mission/api/assist/approval":
                    with lock:
                        state["approved"] = True
                    return self._send(200, {})
                return self._send(404, {"error": "not found"})

            def do_GET(self):
                idx = self._record(None)
                if self.path == f"/mission/api/missions/{mission_id}":
                    with lock:
                        if state["stopped"]:
                            state["last_state"] = "stopped"
                            return self._send(200, {"mission": {"mission_id": mission_id, "state": "stopped"}})
                        state["get_calls"] += 1
                        call_no = state["get_calls"]
                        approved = state["approved"]
                        payload = on_get_mission(call_no, approved, idx)
                        state["last_state"] = str((payload.get("mission") or {}).get("state") or "").lower()
                    return self._send(200, payload)
                if self.path == f"/mission/api/{mission_id}/chat":
                    return self._send(200, {"messages": []})
                if self.path == f"/mission/api/{mission_id}/kanban":
                    return self._send(200, {})
                if urllib.parse.urlparse(self.path).path == "/mission/api/assist":
                    return self._send(200, {"messages": list(assist_messages or [])})
                return self._send(404, {"error": "not found"})

        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        host, port = self.server.server_address
        return f"http://{host}:{port}", req_log

    def test_waits_for_draft_then_planned_before_start(self):
        planned_at = []

        def on_get(call_no, _approved, idx):
            if call_no in (1, 2):
                return {"mission": {"mission_id": "m-wait", "state": "draft"}}
            if call_no == 3:
                planned_at.append(idx)
                return {"mission": {"mission_id": "m-wait", "state": "planned"}}
            return _done_mission("m-wait")

        base, log = self._start_server("m-wait", on_get, assist_messages=[])
        rc = self.driver.run(base, self.tmp, "n1")
        self.assertEqual(rc, 0)

        creates = [b for m, p, b in log if m == "POST" and p == "/mission/api/missions"]
        self.assertEqual(len(creates), 1)
        fields = creates[0].get("fields") or {}
        self.assertTrue(fields.get("objective"))
        self.assertIsInstance(fields.get("systems"), list)
        self.assertIn("Notepad", fields["systems"])
        self.assertEqual(fields.get("machines"), ["NGOM-RYZEN5800X"])
        self.assertEqual(fields.get("plan_style"), "cards")
        self.assertIsInstance(fields.get("sub_objectives"), list)
        self.assertTrue(fields["sub_objectives"])
        self.assertIsInstance(fields.get("roles"), list)
        self.assertTrue(fields["roles"])
        apps = fields.get("apps") or []
        self.assertTrue(any(isinstance(a, dict) and a.get("app_id") == "desktop:notepad" for a in apps), apps)

        self.assertTrue(planned_at, f"never reached 3rd GET (planned); log={[(m, p) for m, p, _ in log]}")
        start_idxs = [i for i, (m, p, _) in enumerate(log) if m == "POST" and p == "/mission/api/m-wait/start"]
        stops = [(m, p) for m, p, _ in log if m == "POST" and p == "/mission/api/m-wait/stop"]
        self.assertEqual(stops, [])
        self.assertEqual(len(start_idxs), 1, log)
        self.assertGreater(start_idxs[0], planned_at[0])

        with open(os.path.join(self.tmp, "n1.json"), encoding="utf-8") as f:
            t = json.load(f)
        self.assertEqual(t["status"], "done")
        self.assertFalse(t["stopped_by_harness"])

    def test_plan_approval_answered_once(self):
        assist_msgs = [
            {"msg_id": "ap-old", "role": "agent", "text": "expired",
             "approval": {"kind": "plan", "request_id": "plan:m-old:r1", "state": "expired", "mission_id": "m-old"}},
            {"msg_id": "ap-act", "role": "agent", "text": "type act",
             "approval": {"kind": "type", "request_id": "act-1", "state": "pending", "mission_id": "m-plan"}},
            {"msg_id": "ap-other", "role": "agent", "text": "other mission",
             "approval": {"kind": "plan", "request_id": "plan:m-other:r1", "state": "pending", "mission_id": "m-other"}},
            {"msg_id": "ap-plan", "role": "agent", "text": "Plan for n1",
             "approval": {"kind": "plan", "request_id": "plan:m-plan:r1", "state": "pending", "mission_id": "m-plan", "revision": 1}},
        ]
        after_approve = {"seen": 0}

        def on_get(call_no, approved, _idx):
            if approved:
                after_approve["seen"] += 1
                # Stay planned for one extra poll while assist still lists the approval pending,
                # proving the driver posts assist/approval at most once per request_id.
                if after_approve["seen"] == 1:
                    return {"mission": {"mission_id": "m-plan", "state": "planned"}}
                return _done_mission("m-plan")
            if call_no == 1:
                return {"mission": {"mission_id": "m-plan", "state": "draft"}}
            return {"mission": {"mission_id": "m-plan", "state": "planned"}}

        base, log = self._start_server("m-plan", on_get, assist_messages=assist_msgs)
        rc = self.driver.run(base, self.tmp, "n1")
        self.assertEqual(rc, 0)

        approvals = [b for m, p, b in log if m == "POST" and p == "/mission/api/assist/approval"]
        self.assertEqual(approvals, [{"request_id": "plan:m-plan:r1", "decision": "approve", "mission_id": "m-plan"}])
        starts = [p for m, p, _ in log if m == "POST" and p == "/mission/api/m-plan/start"]
        stops = [p for m, p, _ in log if m == "POST" and p == "/mission/api/m-plan/stop"]
        self.assertEqual(starts, [])
        self.assertEqual(stops, [])

        with open(os.path.join(self.tmp, "n1.json"), encoding="utf-8") as f:
            t = json.load(f)
        self.assertEqual(t["status"], "done")
        self.assertFalse(t["stopped_by_harness"])

    def test_never_planned_is_fail_naming_state_not_stop(self):
        setattr(self.driver, "PLAN_TIMEOUT_S", 0.08)

        def on_get(_call_no, _approved, _idx):
            return {"mission": {"mission_id": "m-stuck", "state": "draft"}}

        base, log = self._start_server("m-stuck", on_get, assist_messages=[])
        self.driver.run(base, self.tmp, "n1")

        starts = [p for m, p, _ in log if m == "POST" and p == "/mission/api/m-stuck/start"]
        stops = [p for m, p, _ in log if m == "POST" and p == "/mission/api/m-stuck/stop"]
        self.assertEqual(starts, [])
        self.assertEqual(stops, [])

        with open(os.path.join(self.tmp, "n1.json"), encoding="utf-8") as f:
            t = json.load(f)
        self.assertEqual(t["status"], "never_planned")
        self.assertFalse(t["stopped_by_harness"])
        reason = str(t.get("reason") or "")
        self.assertIn("stuck in draft", reason.lower())
        self.assertIn("after", reason.lower())

        res = analyse.score_run(self.tmp, os.path.join(HERE, "requests.tsv"))
        row = next(r for r in res["rows"] if r["label"] == "n1")
        self.assertEqual(row["verdict"], "FAIL")
        self.assertIn("draft", row["why"].lower())
        self.assertEqual(res["totals"]["stops"], 0)
        self.assertEqual(res["verdict"], "FAIL")


class SetFlagTest(unittest.TestCase):
    """cu12d: run.sh --set desktop|apps picks the request file; --dry-run runs the guards, prints the set and sends nothing.
    A fake ssh/scp in front of PATH records what would have gone to Ryzen; a tiny local node records what would have been sent."""
    DESKTOP = "n1 n2 n3 k1 k2 k3 p1 p2 p3 p4 p5 c1"
    APPS = "g1 g2 g3 x1 x2 x3 m1 m2"
    ALL_YES = "notepad yes\ncalculator yes\npaint yes\nearth yes\nexcel yes\n"

    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="regress-desktop-setflag-")
        self.bin = os.path.join(self.tmp, "bin")
        os.mkdir(self.bin)
        self.log = os.path.join(self.tmp, "fake.log")
        with open(os.path.join(self.bin, "ssh"), "w", encoding="utf-8") as f:
            f.write('#!/bin/bash\nlast="${@: -1}"\nenc="${last##* }"\n'
                    'dec=$(printf %s "$enc" | base64 -d 2>/dev/null | iconv -f utf-16le -t utf-8 2>/dev/null)\n'
                    'printf "ssh: %s\\n" "$dec" >> "$FAKE_LOG"\n'
                    'case "$dec" in *\'$apps\'*) printf "%b" "${FAKE_APPS_OUT:-}" ;; *) echo ok ;; esac\n')
        with open(os.path.join(self.bin, "scp"), "w", encoding="utf-8") as f:
            f.write('#!/bin/bash\nprintf "scp: %s\\n" "$*" >> "$FAKE_LOG"\n')
        for n in ("ssh", "scp"):
            os.chmod(os.path.join(self.bin, n), 0o755)
        self.posts, self.server, self.thread = [], None, None

    def tearDown(self):
        if self.server is not None:
            self.server.shutdown()
            self.server.server_close()
            self.thread.join(timeout=5)
        shutil.rmtree(self.tmp, ignore_errors=True)

    def start_node(self):
        posts = self.posts

        class H(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def _send(self, code, body):
                data = json.dumps(body).encode()
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            def do_GET(self):
                self._send(200, {"version": "selftest"} if self.path.endswith("/version") else {"missions": [], "machines": []})

            def do_POST(self):
                self.rfile.read(int(self.headers.get("Content-Length") or 0))
                posts.append(self.path)
                self._send(500, {"error": "selftest node refuses to create missions"})

        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        return f"http://127.0.0.1:{self.server.server_address[1]}"

    def run_sh(self, *args, base="http://127.0.0.1:9", apps_out=None, **env):
        e = {k: v for k, v in os.environ.items() if not k.startswith("REGRESS_")}
        e.update(PATH=self.bin + os.pathsep + os.environ.get("PATH", ""), FAKE_LOG=self.log, FAKE_APPS_OUT=apps_out or self.ALL_YES,
                 REGRESS_OUT=os.path.join(self.tmp, "out"), REGRESS_SCRATCH=r"C:\Users\Public\regress-desktop-selftest")
        if base:
            e["REGRESS_BASE"] = base
        e.update(env)
        return subprocess.run(["bash", os.path.join(HERE, "run.sh"), *args], capture_output=True, text=True, env=e, timeout=90)

    def fake_log(self):
        return open(self.log, encoding="utf-8").read() if os.path.exists(self.log) else ""

    def labels(self, p):
        line = next((ln for ln in p.stdout.splitlines() if ln.startswith("labels:")), "")
        return line.split(":", 1)[1].split()

    # (a) --set apps names requests_apps.tsv and the eight labels, sends nothing
    def test_apps_set_names_the_apps_file_and_labels(self):
        p = self.run_sh("--model", "m", "--set", "apps", "--dry-run")
        self.assertEqual(p.returncode, 0, p.stdout + p.stderr)
        self.assertIn("requests_apps.tsv", p.stdout)
        self.assertEqual(self.labels(p), self.APPS.split())
        self.assertEqual(self.fake_log(), "", "a dry run must not reach ssh or scp")

    # (b) --set desktop and no --set both name requests.tsv, today's labels
    def test_desktop_set_and_the_default_name_requests_tsv(self):
        for args in (("--set", "desktop"), ()):
            p = self.run_sh("--model", "m", *args, "--dry-run")
            self.assertEqual(p.returncode, 0, p.stdout + p.stderr)
            self.assertRegex(p.stdout, r"requests\.tsv")
            self.assertNotIn("requests_apps.tsv", p.stdout)
            self.assertEqual(self.labels(p), self.DESKTOP.split())
            self.assertEqual(self.fake_log(), "")

    # (c) an unknown set is refused, naming the sets
    def test_unknown_set_is_refused(self):
        p = self.run_sh("--model", "m", "--set", "bogus", "--dry-run")
        self.assertEqual(p.returncode, 2, p.stdout + p.stderr)
        out = p.stdout + p.stderr
        self.assertIn("STOP", out)
        self.assertRegex(out, r"desktop")
        self.assertRegex(out, r"apps")
        self.assertIn("bogus", out)
        self.assertEqual(self.fake_log(), "")

    # (d) --only keeps its labels in both sets, and a label from the other set is refused
    def test_only_works_in_both_sets(self):
        p = self.run_sh("--model", "m", "--set", "apps", "--only", "g1", "--dry-run")
        self.assertEqual((p.returncode, self.labels(p)), (0, ["g1"]), p.stdout + p.stderr)
        p = self.run_sh("--model", "m", "--set", "apps", "--only", "g1,x3", "--dry-run")
        self.assertEqual(self.labels(p), ["g1", "x3"], p.stdout + p.stderr)
        p = self.run_sh("--model", "m", "--only", "k1,n1", "--dry-run")
        self.assertEqual(self.labels(p), ["n1", "k1"], p.stdout + p.stderr)
        p = self.run_sh("--model", "m", "--set", "apps", "--only", "n1", "--dry-run")
        self.assertEqual(p.returncode, 2, p.stdout + p.stderr)
        self.assertIn("STOP", p.stdout)
        self.assertIn("n1", p.stdout)

    # (e) the guards still refuse, in the apps set and in a dry run
    def test_guards_still_refuse(self):
        for extra in ((), ("--dry-run",)):
            p = self.run_sh("--model", "m", "--set", "apps", *extra, base="")
            self.assertEqual(p.returncode, 2, p.stdout + p.stderr)
            self.assertIn("REGRESS_BASE", p.stdout)
            p = self.run_sh("--model", "m", "--set", "apps", *extra, base="https://effibit01.taile6e66b.ts.net:4480")
            self.assertEqual(p.returncode, 2, p.stdout + p.stderr)
            self.assertIn("effibit01", p.stdout)
            p = self.run_sh("--model", "m", "--set", "apps", *extra, REGRESS_SSH_HOST="effibit01")
            self.assertEqual(p.returncode, 2, p.stdout + p.stderr)
            p = self.run_sh("--set", "apps", *extra)
            self.assertEqual(p.returncode, 2, p.stdout + p.stderr)
            self.assertIn("--model", p.stdout)
        self.assertEqual(self.fake_log(), "")

    def test_check_target_ignores_the_set_flag(self):
        p = self.run_sh("--set", "apps", "--check-target")
        self.assertEqual(p.returncode, 0, p.stdout + p.stderr)

    # step 3: the apps preflight names each missing app and stops before anything is sent or created
    def test_apps_set_stops_when_earth_excel_or_notepad_is_missing(self):
        base = self.start_node()
        out = "notepad NOT INSTALLED\ncalculator yes\npaint yes\nearth NOT INSTALLED\nexcel NOT INSTALLED\n"
        p = self.run_sh("--model", "m", "--set", "apps", "--only", "g1", base=base, apps_out=out)
        self.assertEqual(p.returncode, 2, p.stdout + p.stderr)
        stop = next(ln for ln in p.stdout.splitlines() if ln.startswith("STOP") and "NOT INSTALLED" in ln)
        for name in ("earth", "excel", "notepad"):
            self.assertIn(name, stop)
        self.assertNotIn("calculator", stop)
        self.assertEqual(self.posts, [], "nothing may be sent")
        self.assertNotIn("New-Item", self.fake_log(), "no scratch folder is made before the check")
        self.assertNotIn("scp:", self.fake_log())
        # only the missing one is named
        out = "notepad yes\ncalculator yes\npaint yes\nearth NOT INSTALLED\nexcel yes\n"
        p = self.run_sh("--model", "m", "--set", "apps", "--only", "g1", base=base, apps_out=out)
        stop = next(ln for ln in p.stdout.splitlines() if ln.startswith("STOP") and "NOT INSTALLED" in ln)
        self.assertIn("earth", stop)
        self.assertNotIn("excel", stop)
        self.assertEqual(self.posts, [])

    def test_apps_set_ignores_paint_and_calculator(self):
        base = self.start_node()
        out = "notepad yes\ncalculator NOT INSTALLED\npaint NOT INSTALLED\nearth yes\nexcel yes\n"
        p = self.run_sh("--model", "m", "--set", "apps", "--only", "g1", base=base, apps_out=out)
        self.assertNotRegex(p.stdout, r"STOP: .*NOT INSTALLED")
        self.assertEqual(self.posts, ["/mission/api/missions"], p.stdout)  # it got as far as the node
        # the apps set has no picture plan, no picture copy, no control row
        self.assertNotIn("scp:", self.fake_log())
        with open(os.path.join(self.tmp, "out", "plan.json"), encoding="utf-8") as f:
            plan = json.load(f)
        self.assertEqual((plan["pictures"], plan["images"]), ({}, {}))
        self.assertEqual(glob_bmp(os.path.join(self.tmp, "out", "pics")), [])

    def test_desktop_set_keeps_its_check_and_ignores_earth_and_excel(self):
        base = self.start_node()
        out = "notepad yes\ncalculator yes\npaint NOT INSTALLED\nearth yes\nexcel yes\n"
        p = self.run_sh("--model", "m", "--only", "n1", base=base, apps_out=out)
        self.assertEqual(p.returncode, 2, p.stdout + p.stderr)
        self.assertRegex(p.stdout, r"STOP: .*NOT INSTALLED.*paint|STOP: .*paint.*NOT INSTALLED")
        self.assertEqual(self.posts, [])
        out = "notepad yes\ncalculator yes\npaint yes\nearth NOT INSTALLED\nexcel NOT INSTALLED\n"
        p = self.run_sh("--model", "m", "--only", "n1", base=base, apps_out=out)
        self.assertNotRegex(p.stdout, r"STOP: .*NOT INSTALLED")
        self.assertEqual(self.posts, ["/mission/api/missions"], p.stdout)

    def test_scratch_folder_is_removed_even_on_a_stop(self):
        base = self.start_node()
        p = self.run_sh("--model", "m", "--set", "apps", "--only", "x3", base=base)
        self.assertEqual(self.posts, ["/mission/api/missions"], p.stdout + p.stderr)
        self.assertIn("STOP: request x3 could not be sent", p.stdout)
        log = self.fake_log()
        self.assertIn("New-Item", log)
        self.assertIn("Remove-Item", log)
        self.assertIn("removed", p.stdout)

    # step 3: remote.sh apps also looks for Google Earth and Excel
    def test_remote_apps_checks_earth_and_excel(self):
        e = {k: v for k, v in os.environ.items() if not k.startswith("REGRESS_")}
        e.update(PATH=self.bin + os.pathsep + os.environ.get("PATH", ""), FAKE_LOG=self.log, FAKE_APPS_OUT=self.ALL_YES)
        p = subprocess.run(["bash", os.path.join(HERE, "remote.sh"), "apps"], capture_output=True, text=True, env=e, timeout=30)
        self.assertEqual(p.returncode, 0, p.stdout + p.stderr)
        ps = self.fake_log()
        for needle in ("notepad", "calculator", "paint", "earth", "excel", "googleearth.exe", "EXCEL.EXE"):
            self.assertIn(needle, ps)


def glob_bmp(d):
    return sorted(n for n in os.listdir(d) if n.endswith(".bmp")) if os.path.isdir(d) else []


class DesktopCheckerWithoutPicturesTest(unittest.TestCase):
    """The desktop set keeps its picture and control criteria (cu12d only waives them for a file with no picture or control row)."""
    def test_desktop_set_still_fails_without_control_run(self):
        tmp = tempfile.mkdtemp(prefix="regress-desktop-nocontrol-")
        try:
            run = copy.deepcopy(PASS_RUN)
            del run["transcripts"]["c1"]
            write_run(tmp, run)
            res = analyse.score_run(tmp, os.path.join(HERE, "requests.tsv"))
            self.assertEqual(res["verdict"], "FAIL")
            self.assertTrue(any("control run not scored" in x for x in res["fails"]), res["fails"])
        finally:
            shutil.rmtree(tmp)


class DriverAppsSetTest(unittest.TestCase):
    """cu12d: driver.py reads a row from the file the set names, and knows the Earth and Excel app ids."""
    def setUp(self):
        self.driver = load("driver")
        self.apps = os.path.join(HERE, "requests_apps.tsv")

    def test_read_row_from_the_apps_file(self):
        row = self.driver.read_row("g1", self.apps)
        self.assertEqual((row["app"], row["kind"], row["ask"]), ("earth", "task", False))
        self.assertEqual(self.driver.read_row("x3", self.apps)["ask"], True)
        self.assertEqual(self.driver.read_row("m2", self.apps)["app"], "notepad")

    def test_read_row_default_is_requests_tsv(self):
        self.assertEqual(self.driver.read_row("n1")["app"], "notepad")
        with self.assertRaises(SystemExit):
            self.driver.read_row("g1")  # g1 lives in the apps file only

    def test_every_app_of_both_files_has_an_app_id(self):
        for tsv in ("requests.tsv", "requests_apps.tsv"):
            for r in analyse.read_requests(os.path.join(HERE, tsv)):
                self.assertIn(r["app"], self.driver.APP_IDS, f"{tsv} {r['label']}")
        self.assertEqual(self.driver.APP_IDS["earth"][0], "desktop:googleearth")
        self.assertEqual(self.driver.APP_IDS["excel"][0], "desktop:excel")
        self.assertEqual(self.driver.APP_IDS["earth"][1], "Google Earth Pro")
        self.assertEqual(self.driver.APP_IDS["excel"][1], "Excel")


if __name__ == "__main__":
    unittest.main(verbosity=1)
