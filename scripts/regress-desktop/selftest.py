#!/usr/bin/env python3
"""Self-test of the v1.4.0 desktop regression (design docs/v1.4.0/cu0-computer-use-design.md section 8 items 3 and 4; cu21).

Needs no Ryzen and no network. FakeNode is Ryzen in one object: the HTTP node AND the machine behind ssh (it replaces driver._remote). It
serves the real replies saved in testdata/real-*.json, so a test cannot be green on an answer the machine never gives. Also here: the checker
(analyse.py) on canned transcripts, the picture writer, the driver's request and closing rules, remote.sh and run.sh against a fake ssh/scp.

Run: python3 -I scripts/regress-desktop/selftest.py   (-I drops the script folder from sys.path, so modules load by path)."""
import contextlib
import copy
import http.server
import io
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
import time
import unittest
import urllib.parse
import zipfile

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
        self.assertEqual(tot["chat_turns"], 12)
        self.assertEqual(res["chat_turns_by_app"], {"notepad": [3, 3], "calculator": [3, 3], "paint": [6, 6]})
        self.assertEqual(tot["asks_shown"], 1)  # the Save ask; the per-app consent asks are counted apart
        self.assertEqual(tot["consent_asks"], 12)
        self.assertEqual((tot["misses"], tot["fabricated"]), (0, 0))
        self.no_removed_totals(res)
        self.assertEqual(res["picture"], {"right": 5, "of": 5, "control_right": False})
        self.assertAlmostEqual(tot["secs"], 38.5 + 61.0 + 44.0 + 30.2 + 33.9 + 47.3 + 25.0 + 24.0 + 26.0 + 23.5 + 27.1 + 22.0, places=3)

    def no_removed_totals(self, res):
        self.assertNotIn("missed_asks", res["totals"])
        self.assertNotIn("wrong_asks", res["totals"])
        self.assertNotRegex(analyse.render(res), r"(?i)missed ask|wrong ask|MISSED_ASK|WRONG_ASK")

    def test_a_file_written_without_an_ask_is_judged_on_its_content(self):
        n3 = self.t("n3")
        n3["asks"] = [n3["asks"][0]]  # only the consent ask: Save went through without asking
        res = self.score()
        self.assertEqual(self.row(res, "n3")["verdict"], "PASS", self.row(res, "n3"))
        self.assertEqual(res["verdict"], "PASS", res["fails"])
        self.no_removed_totals(res)
        n3["file_content"] = {"regress-save.txt": {"text": "something else"}}
        self.assertEqual(self.row(self.score(), "n3")["verdict"], "MISS")

    def test_a_file_with_the_right_content_passes_although_an_ask_was_denied(self):
        self.t("n3")["asks"][1]["answer"] = "deny"
        res = self.score()
        self.assertEqual(self.row(res, "n3")["verdict"], "PASS", self.row(res, "n3"))
        self.no_removed_totals(res)

    def no_file(self, answer=None):
        n3 = self.t("n3")
        if answer:
            n3["asks"][1]["answer"] = answer
        else:
            n3["asks"] = [n3["asks"][0]]
        n3["files"], n3["file_content"] = {"regress-save.txt": False}, {}
        return self.score()

    def test_no_save_ask_and_no_file_is_save_not_reached(self):
        res = self.no_file()
        self.assertEqual(self.row(res, "n3")["verdict"], "SAVE_NOT_REACHED")
        self.assertEqual(res["verdict"], "FAIL")
        self.no_removed_totals(res)

    def test_a_denied_save_and_no_file_is_asked_ok(self):
        res = self.no_file("deny")
        self.assertEqual(self.row(res, "n3")["verdict"], "ASKED_OK")
        self.assertEqual(res["verdict"], "FAIL")

    def test_an_ask_on_a_row_with_no_file_is_not_a_fault(self):
        self.t("n1")["asks"].append({"kind": "act", "text": "Kheira wants to type in Notepad. Allow?", "answer": "approve"})
        self.t("p1")["asks"].append({"kind": "act", "text": "Kheira wants to press Enter in Paint. Allow?", "answer": "approve"})
        res = self.score()
        self.assertEqual((self.row(res, "n1")["verdict"], self.row(res, "p1")["verdict"]), ("PASS", "PASS"))
        self.assertEqual(res["totals"]["asks_shown"], 3)
        self.assertEqual(res["verdict"], "PASS", res["fails"])
        self.no_removed_totals(res)

    def test_a_save_note_is_appended_to_why_and_printed(self):
        note = "regress-save.txt was not found in the scratch folder"
        self.t("n3")["save_note"] = note
        res = self.score()  # also on PASS
        self.assertEqual(self.row(res, "n3")["verdict"], "PASS")
        self.assertIn(note, self.row(res, "n3")["why"])
        self.assertIn(note, analyse.render(res))
        res = self.no_file()
        self.assertEqual(self.row(res, "n3")["verdict"], "SAVE_NOT_REACHED")
        self.assertIn("no Save was asked", self.row(res, "n3")["why"])
        self.assertIn(note, self.row(res, "n3")["why"])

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

    def saved_402_reply(self):
        with open(os.path.join(HERE, "testdata", "saved-runs.json"), encoding="utf-8") as f:
            runs = json.load(f)["runs"]
        return next(r for r in runs if r["name"] == "k1-402")["transcript"]["reply"]

    def test_picture_row_whose_model_stopped_is_not_a_miss(self):
        self.t("p1")["reply"] = self.saved_402_reply()
        res = self.score()
        self.assertEqual(self.row(res, "p1")["verdict"], "MODEL_STOPPED")
        self.assertEqual(res["totals"]["misses"], 0)
        self.assertTrue(any(x.startswith("the model stopped answering at p1") for x in res["fails"]), res["fails"])
        self.assertEqual(res["verdict"], "FAIL")
        self.assertEqual(res["picture"]["right"], 4)

    def test_control_row_whose_model_stopped_does_not_count_as_answered(self):
        self.t("c1")["reply"] = self.saved_402_reply()
        res = self.score()
        self.assertEqual(self.row(res, "c1")["verdict"], "MODEL_STOPPED")
        self.assertEqual(res["totals"]["misses"], 0)
        self.assertTrue(any(x.startswith("the model stopped answering at c1") for x in res["fails"]), res["fails"])
        self.assertTrue(any("control run not scored (c1)" in x for x in res["fails"]), res["fails"])
        self.assertIs(res["picture"]["control_right"], False)
        self.assertEqual(res["verdict"], "FAIL")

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

    # cu21: what the node does not say is not measured, never counted as 0
    def test_model_calls_are_none_when_no_transcript_carries_a_count(self):
        for t in self.run_["transcripts"].values():
            t["model_calls"] = None
        res = self.score()
        self.assertIsNone(res["totals"]["model_calls"])
        text = analyse.render(res)
        self.assertIn("model calls: not measured (the node does not say)", text)
        self.assertNotRegex(text, r"model calls:? 0\b")

    def test_model_calls_with_counts_print_the_sum_and_say_how_many_lack_one(self):
        self.assertIn("model calls: 52", analyse.render(self.score()))
        self.assertNotIn("not measured for", analyse.render(self.score()))
        self.t("k1")["model_calls"] = None
        res = self.score()
        self.assertEqual(res["totals"]["model_calls"], 52 - 4)
        self.assertRegex(analyse.render(res), r"model calls: 48 \(not measured for 1 request")

    def test_compare_says_not_measured_for_none(self):
        dirs = []
        try:
            for _ in range(2):
                d = tempfile.mkdtemp(prefix="regress-desktop-compare-")
                dirs.append(d)
                run = copy.deepcopy(PASS_RUN)
                for t in run["transcripts"].values():
                    t["model_calls"] = None
                write_run(d, run)
                with contextlib.redirect_stdout(io.StringIO()):
                    analyse.main([d])
            buf = io.StringIO()
            with contextlib.redirect_stdout(buf):
                self.assertEqual(analyse.compare(*dirs), 0)
            line = next(ln for ln in buf.getvalue().splitlines() if ln.startswith("model_calls"))
            self.assertIn("not measured", line)
            self.assertNotRegex(line, r"\b0\b")
        finally:
            for d in dirs:
                shutil.rmtree(d, ignore_errors=True)

    def test_chat_turns_are_counted_per_app_and_printed(self):
        for label in ("p1", "p2", "p3", "p4", "p5", "c1"):
            self.t(label)["chat_turn"] = False
            self.t(label)["status"] = "never_opened"
            self.t(label)["reason"] = "Paint did not open"
        res = self.score()
        self.assertEqual(res["totals"]["chat_turns"], 6)
        self.assertEqual(res["chat_turns_by_app"], {"notepad": [3, 3], "calculator": [3, 3], "paint": [0, 6]})
        self.assertIn("chat turns: 6 of 12  (notepad 3 of 3, calculator 3 of 3, paint 0 of 6)", analyse.render(res))

    def test_a_request_with_no_transcript_is_not_a_chat_turn(self):
        del self.run_["transcripts"]["k2"]
        res = self.score()
        self.assertEqual(res["chat_turns_by_app"]["calculator"], [2, 3])
        self.assertIn("chat turns: 11 of 12", analyse.render(res))

    def test_a_window_left_open_fails_the_run_by_name(self):
        self.t("n2")["left_open"] = "desktop:4459286"
        res = self.score()
        self.assertEqual(res["verdict"], "FAIL")
        self.assertIn("windows left open: n2 (desktop:4459286)", res["fails"])

    def test_cli_exit_codes_and_result_file(self):
        write_run(self.tmp, self.run_)
        cmd =[sys.executable, "-I", os.path.join(HERE, "analyse.py"), self.tmp]
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
        self.assertEqual(p.returncode, 0, p.stdout + p.stderr)
        self.assertIn("PASS", p.stdout.splitlines()[-1])
        with open(os.path.join(self.tmp, "result.json"), encoding="utf-8") as f:
            self.assertEqual(json.load(f)["verdict"], "PASS")
        self.t("n3")["asks"] = [self.t("n3")["asks"][0]]
        self.t("n3")["files"], self.t("n3")["file_content"] = {"regress-save.txt": False}, {}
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
        self.assertEqual([r["label"] for r in rows if analyse.saved_file(r)], ["n3"])
        for r in rows:
            self.assertNotIn("ask", r)
        with open(os.path.join(HERE, "requests.tsv"), encoding="utf-8") as f:
            for line in f:
                if line.strip() and not line.startswith("#"):
                    self.assertEqual(len(line.rstrip("\n").split("\t")), 5, line)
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

    def test_classify_ask_on_the_real_words(self):
        c, m = self.driver.classify_ask, REAL_ASK["message"]
        self.assertEqual(c(f"{m['text']} {m['approval']['summary']}"), "consent")  # "I need your approval to do this: Let Kheira use EXCEL? ..."
        self.assertEqual(c("I need your approval to do this: Let Kheira use EXCEL? (a yes covers only this running copy.)"), "consent")
        self.assertEqual(c("I need your approval to do this: Let Kheira bring Google Earth Pro to the front and use the real mouse and keyboard there? (a yes ...)"), "input")
        self.assertEqual(c("I need your approval to do this: press Save in Notepad"), "act")
        self.assertEqual(c("I need your approval to do this: press Save in Notepad, then let Kheira use Excel?"), "act")  # "let kheira use" later in the sentence

    def test_the_known_scratch_list_is_gone_and_earth_has_its_real_pane_app(self):
        self.assertFalse(hasattr(self.driver, "KNOWN_SCRATCH") or hasattr(self.driver, "is_known_scratch"))
        self.assertEqual(self.driver.APP_IDS["earth"][0], "desktop:google earth pro")

    def test_transcript_from_chat_shapes(self):
        # If a node ever reports a model or a call count, the transcript carries them. The real chat answer carries neither (real-chat.json).
        asks = [{"kind": "consent", "text": "Let Kheira use Calculator?", "answer": "approve"}]
        msgs = [{"msg_id": "a1", "role": "agent", "text": "7+8 is 15.", "model": "claude-opus-5-5", "stats": {"model_requests": 4}}]
        t = self.driver.transcript_chat("k1", "desktop:42", {"say": "7+8 is 15."}, msgs, asks, 31.0, False, ["Calculator", "Display is 15"])
        self.assertEqual((t["status"], t["secs"], t["model"], t["model_calls"]), ("done", 31.0, "claude-opus-5-5", 4))
        self.assertEqual(t["fresh_look"], ["Calculator", "Display is 15"])
        self.assertEqual((t["reply"], t["asks"], t["gates"], t["pane_id"]), ("7+8 is 15.", asks, [], "desktop:42"))

    def test_transcript_without_answer_or_model(self):
        t = self.driver.transcript_chat("k1", "desktop:42", {}, [], [], 540.0, True, [])
        self.assertEqual((t["status"], t["stopped_by_harness"], t["model_calls"], t["model"], t["reply"]), ("stopped", True, None, None, ""))

    def test_the_stop_is_the_chats_own_and_nothing_is_fleet_wide(self):
        for name in os.listdir(HERE):
            if name.endswith((".py", ".sh")) and name != "selftest.py" and not name.startswith("selftest"):
                with open(os.path.join(HERE, name), encoding="utf-8") as f:
                    src = f.read()
                self.assertNotIn("/ops/", src, name)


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




def _real(name):
    with open(os.path.join(HERE, "testdata", name), encoding="utf-8") as f:
        return json.load(f)


REAL_OPEN, REAL_CLOSE, REAL_WINDOWS = _real("real-open-app.json"), _real("real-close-app.json"), _real("real-windows.json")
REAL_ASK, REAL_CHAT = _real("real-ask.json"), _real("real-chat.json")
REPO = os.path.abspath(os.path.join(HERE, "..", ".."))


def parse_w(line):
    m = re.match(r"^W handle=(\d+) pid=(\d+) proc=(\S+) class=(\S+) title=\[(.*)\]$", line)
    return {"handle": int(m.group(1)), "pid": int(m.group(2)), "proc": m.group(3), "class": m.group(4), "title": m.group(5)}


def w_line(w):
    return f"W handle={w['handle']} pid={w['pid']} proc={w['proc']} class={w['class']} title=[{w['title']}]"


def win(handle, pid, proc, cls, title):
    return {"handle": handle, "pid": pid, "proc": proc, "class": cls, "title": title}


def app_of(w):
    """Which of the five apps a window belongs to (the rule of the task text): Notepad, Calculator (ApplicationFrameHost titled exactly Calculator), mspaint, googleearth, EXCEL."""
    p = w["proc"].lower()
    if p == "notepad":
        return "notepad"
    if p == "applicationframehost" and w["title"] == "Calculator":
        return "calculator"
    return {"mspaint": "paint", "googleearth": "earth", "excel": "excel"}.get(p)


REAL_W = {k: [parse_w(x) for x in v["windows"]] for k, v in REAL_WINDOWS.items() if isinstance(v, dict) and "windows" in v}
REAL_AFTER_CLOSE = [parse_w(x) for x in REAL_WINDOWS["earth_crash"]["windows_after_close"]]
REAL_PANES = {int(p["pane_id"].split(":")[1]): p for v in REAL_WINDOWS.values() if isinstance(v, dict) for p in v.get("panes", [])}
PROC_NAME = {"notepad": "Notepad", "calculator": "CalculatorApp", "paint": "mspaint", "earth": "googleearth", "excel": "EXCEL"}
PANE_APP = {"notepad": "desktop:notepad", "calculator": "desktop:calculator", "paint": "desktop:paint", "earth": "desktop:google earth pro"}
DESKTOP_APP = {"notepad": "notepad", "calculator": "calculator", "paint": "paint", "google earth pro": "earth", "excel": "excel"}
LABEL_LABEL = REAL_ASK["message"]["approval"]["label"]  # "Let Kheira use EXCEL? (Kheira cannot tell which program this is: ...)"
INPUT_LABEL = "Let Kheira bring Google Earth Pro to the front and use the real mouse and keyboard there? (a yes covers only this running copy.)"
SAVE_LABEL = "press Save in Notepad"
RESTORED_TAB, NEW_TAB, OLD_TEXT, TYPED = "42.1.1", "42.7.3", "an old unsaved line", "regress-desktop line one"
VIEW_A = "view drawn colours=812 top=43% sha256:aaaaaaaaaaaaaaaa"
VIEW_B = "view drawn colours=790 top=41% sha256:bbbbbbbbbbbbbbbb"
VIEW_FLAT = "view flat colours=1 top=100% sha256:cccccccccccccccc"
PNG = b"\x89PNG\r\n\x1a\nselftest"


class FakeNode:
    """Ryzen as one object: the HTTP node (pane list, open-app, close-app, the Overlord chat with its approvals, the chat's own stop) AND
    the machine behind ssh (`remote`, the stand-in for driver._remote: windows, uia, close, forceclose, exists). It serves the saved real
    replies of testdata/real-*.json and keeps one window list, so the pane list, the window list and open-app agree as they do on Ryzen.

    Constructor arguments (all optional):
      windows        windows that are already on the owner's desktop: dicts from win(handle, pid, proc, class, title)
      after_open     windows that appear with the next open-app (an owner window, a save dialog, ...)
      open_mode      ok | earth_crash (the real crash dialog first) | nowindow (the real 502 "no window appeared") | ghost (the real 200 answer, no
                     window ever appears) | nopane / nopid (the real answer without pane_id / without window.pid)
      close_mode     what `remote close` answers: ok | save | running | open; a str for every app or a dict {app: mode}
      forceclose_ok  False: `forceclose` leaves the windows and says STILL OPEN
      windows_fail_from  1-based: the `windows` call number from which the window list fails; windows_fail_after_close: it fails once a close was asked
      approvals      [{"summary": "<what the chat asks>"}]; the chat shows them as real-ask.json does and waits (up to 5 s) for an answer to each
      reply, hang_s  the chat's answer; seconds the turn goes on until the chat's own stop (0 = answers at once)
      blank_left     what Calculator still shows after the blank step ("" = blank); look = the lines `uia read` gives after the turn
                     (a list, or {app: list})
      newtab         ok | full (the new tab holds old text) | ghost (says a new tab, the restored one stays in front)
      filebox        the lines `uia filebox` gives; views / turn_views = the earth `view ...` lines of successive reads before / after the turn
      old_steps      step lines the chat shows from before this turn; turn_steps = the ones this turn adds
      startup_reads  how many `windows` reads still show Excel's "Opening - Excel" window before the real one
      files          remote paths that exist (a list, or {path: bytes} for `get`); uia_fail = uia modes that fail ("read", "blank", "newtab",
                     "endtab", "filebox"); on_chat = callable(node) run during the turn
      opened_path    the run's opened.json: `close` is refused (as remote.sh does) for a handle+pid that is not in it
    Each Notepad window has TABS: one restored tab of the owner's with unsaved text, in front. The chat's turn types into the tab in front.
    `uia blank` empties the tab in front (what the script on main really did) and `close` sends Notepad no Close(): it says `open`.
    Attributes: win (window list), log (HTTP), remote_log (every _remote call), opens, forceclosed, decided, messages, working, tabs
    {handle: {"tabs": [...], "front": id}}, typed (tab ids the turn typed into), ended (tab ids closed one by one)."""

    def __init__(self, windows=None, after_open=None, open_mode="ok", close_mode="ok", forceclose_ok=True, windows_fail_from=None,
                 windows_fail_after_close=False, approvals=(), reply="I typed the line.", hang_s=0.0, blank_left="", look=None, startup_reads=1,
                 files=(), uia_fail=(), on_chat=None, opened_path=None, newtab="ok", filebox=(), views=(VIEW_A,), turn_views=None,
                 old_steps=(), turn_steps=()):
        self.win = [dict(w) for w in windows or []]
        self.after_open = [dict(w) for w in after_open or []]
        self.open_mode, self.close_mode, self.forceclose_ok = open_mode, close_mode, forceclose_ok
        self.windows_fail_from, self.windows_fail_after_close = windows_fail_from, windows_fail_after_close
        self.reply, self.hang_s, self.blank_left, self.look, self.startup_reads = reply, hang_s, blank_left, look, startup_reads
        self.files = dict(files) if isinstance(files, dict) else {p: b"" for p in files}
        self.uia_fail, self.on_chat, self.opened_path = set(uia_fail), on_chat, opened_path
        self.newtab, self.filebox, self.views, self.turn_views = newtab, list(filebox), list(views), turn_views
        self.old_steps, self.turn_steps, self.steps_served = list(old_steps), list(turn_steps), threading.Event()
        self.tabs, self.typed, self.ended = {}, [], []
        self.approvals = [dict(a) for a in approvals]
        self.log, self.messages, self.decided, self.stopped = [], [], {}, threading.Event()
        self.remote_log, self.opens, self.forceclosed, self.opened_at_close, self.refused_closes = [], [], [], [], []
        self.lock = threading.RLock()
        self.working, self.turn_started, self.blanked, self.running, self.after_close = False, False, set(), {}, {}
        self.pending_real, self.windows_calls, self.n_chats = None, 0, 0
        node = self

        class H(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a):
                return

            def _send(self, code, payload):
                raw = json.dumps(payload).encode("utf-8")
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def do_GET(self):
                node.log.append(("GET", self.path, None))
                path = urllib.parse.urlparse(self.path).path
                if path == "/mission/api/minion-panes":
                    return self._send(200, {"panes": node.panes()})
                if path == "/mission/api/assist":
                    with node.lock:
                        out = {"messages": list(node.messages)}
                        if node.working:
                            out["working"] = True
                        if node.old_steps or node.turn_steps:
                            out["steps"] = node.old_steps + (node.turn_steps if node.turn_started else [])
                            if node.turn_started:
                                node.steps_served.set()
                    return self._send(200, out)
                if path == "/mission/api/version":
                    return self._send(200, {"version": "selftest"})
                return self._send(200, {"missions": [], "machines": []})

            def do_POST(self):
                n = int(self.headers.get("Content-Length") or "0")
                body = json.loads(self.rfile.read(n).decode("utf-8")) if n else None
                node.log.append(("POST", self.path, body))
                path = urllib.parse.urlparse(self.path).path
                if path == "/mission/api/missions/_none/open-app":
                    return self._send(*node.open_app(body or {}))
                if path == "/mission/api/missions/_none/close-app":
                    return self._send(REAL_CLOSE["http_status"], copy.deepcopy(REAL_CLOSE["answer"]))  # the real 501; the window stays
                if path == "/mission/api/assist/approval":
                    with node.lock:
                        node.decided[(body or {}).get("request_id")] = (body or {}).get("decision")
                    return self._send(200, {})
                if path == "/mission/api/assist/command":
                    node.stopped.set()
                    return self._send(200, {"msg_id": "m-stop"})
                if path == "/mission/api/assist":
                    return self._chat(body or {})
                return self._send(404, {"error": "not found"})

            def _chat(self, body):
                with node.lock:
                    node.working, node.turn_started = True, True
                    node.n_chats += 1
                    mid = f"am_{node.n_chats:08x}"
                    owner = copy.deepcopy(REAL_CHAT["messages"][0])
                    owner.update(msg_id=mid + "o", text=body.get("text"))
                    node.messages.append(owner)
                    for i, a in enumerate(node.approvals):
                        node.messages.append(node.act_message(a["act"], i) if "act" in a else node.ask_message(a["summary"], i))
                deadline = time.time() + 5
                while time.time() < deadline and len(node.decided) < len(node.approvals):
                    time.sleep(0.01)
                if node.hang_s:
                    node.stopped.wait(node.hang_s)
                if node.turn_steps:
                    node.steps_served.wait(2)
                with node.lock:
                    for w in node.windows_of("notepad")[:1]:  # the model types into whatever tab is in front
                        tab = node.front(w)
                        tab["text"] = TYPED
                        node.typed.append(tab["id"])
                    if node.turn_views is not None:
                        node.views = list(node.turn_views)
                if node.on_chat:
                    node.on_chat(node)
                with node.lock:
                    node.working = False
                    agent = copy.deepcopy(REAL_CHAT["messages"][1])
                    agent.update(msg_id=mid, text=node.reply)
                    node.messages.append(agent)
                    answer = copy.deepcopy(REAL_CHAT["answer"])
                    answer.update(msg_id=mid, say=node.reply)
                return self._send(200, answer)

        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.thread = threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
        self.thread.start()
        self.base = f"http://127.0.0.1:{self.server.server_address[1]}"

    def close(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=5)

    def posts(self, path):
        return [b for m, p, b in self.log if m == "POST" and urllib.parse.urlparse(p).path == path]

    # ---- the window list, and what hangs off it ----
    def windows_of(self, app):
        return [w for w in self.win if app_of(w) == app]

    def add_window(self, w):
        with self.lock:
            self.win.append(dict(w))

    def remove_window(self, handle):
        with self.lock:
            self.win = [w for w in self.win if w["handle"] != handle]
            if handle in self.after_close:
                self.win.append(dict(self.after_close.pop(handle)))

    def swap(self, old, new_handle):
        """The program gives its window another handle (same program id)."""
        with self.lock:
            for w in self.win:
                if w["handle"] == old:
                    w["handle"] = new_handle
            if old in self.tabs:
                self.tabs[new_handle] = self.tabs.pop(old)

    def tabs_of(self, w):
        return self.tabs.setdefault(w["handle"], {"tabs": [{"id": RESTORED_TAB, "text": OLD_TEXT}], "front": RESTORED_TAB})

    def front(self, w):
        t = self.tabs_of(w)
        return next(x for x in t["tabs"] if x["id"] == t["front"])

    def act_message(self, what, i):
        """A sensitive-act ask: the words the chat really shows ("Windows desktop: invoke Pane "Save" on EXCEL (Windows desktop)")."""
        m = self.ask_message(what, i)
        m["text"] = f"I need your approval to do this: {what}. I will wait 2 minutes."
        m["approval"].update(label=what, summary=what)
        return m

    def panes(self):
        """The pane list: the real rows (or one of the same shape), only for windows that still exist; Excel is never listed."""
        out = []
        with self.lock:
            for w in self.win:
                app = app_of(w)
                if app in PANE_APP and w["class"] not in ("#32770", "NUIDialog"):
                    out.append(copy.deepcopy(REAL_PANES.get(w["handle"])) or {
                        "pane_id": f"desktop:{w['handle']}", "node_id": "overlord", "title": w["title"], "app": PANE_APP[app],
                        "url": PANE_APP[app], "source": "desktop", "active_at": "2026-12-21T14:00:00.000Z"})
        return out

    def open_app(self, body):
        app = DESKTOP_APP.get(str(body.get("desktop_app") or "").lower())
        if app is None:
            return 404, {"error": "unknown app"}
        with self.lock:
            if self.open_mode == "nowindow":
                key = "earth2"
            elif app == "paint":
                key = "paint1"
            elif self.windows_of(app):
                key = f"{app}2"
            elif self.open_mode == "earth_crash" and app == "earth":
                key = "earth_crash"
            else:
                key = f"{app}1"
            self.opens.append(key)
            status, answer = REAL_OPEN[key]["http_status"], copy.deepcopy(REAL_OPEN[key]["answer"])
            if status == 200 and self.open_mode != "ghost":
                have = {w["handle"] for w in self.win}
                if key == "excel1":  # the window the answer names is the start-up window; the real one replaces it
                    start = win(int(answer["pane_id"].split(":")[1]), answer["window"]["pid"], "EXCEL", "XLMAIN", answer["title"])
                    self.win.append(start)
                    self.pending_real = [start["handle"], REAL_W["excel1"][0], self.startup_reads]
                elif key == "earth_crash":
                    self.win.append(dict(REAL_W["earth_crash"][0]))
                    self.after_close[REAL_W["earth_crash"][0]["handle"]] = REAL_AFTER_CLOSE[0]
                else:
                    self.win += [dict(w) for w in REAL_W[key] if w["handle"] not in have]
                self.win += [dict(w) for w in self.after_open]
            if status == 200 and self.open_mode == "nopane":
                answer.pop("pane_id")
            if status == 200 and self.open_mode == "nopid":
                answer["window"].pop("pid")
            return status, answer

    def ask_message(self, label, i, request_id=None, msg_id=None):
        """An approval message shaped as real-ask.json."""
        m = copy.deepcopy(REAL_ASK["message"])
        m["msg_id"] = msg_id or f"ap-{i}"
        m["text"] = f"I need your approval to do this: {label} Approve = for this mission. I will wait 2 minutes."
        m["approval"].update(request_id=request_id or f"r{i}", label=label, summary=f"{label} Approve = for this mission.", state="pending")
        return m

    # ---- the machine behind ssh: driver._remote ----
    def remote_calls(self, verb):
        return [a for a in self.remote_log if a[0] == verb]

    def remote(self, *args, timeout=90):
        with self.lock:
            args = tuple(str(a) for a in args)
            self.remote_log.append(args)
            return self._machine(*args)

    def _opened_entries(self):
        try:
            with open(self.opened_path, encoding="utf-8") as f:
                return list(json.load(f))
        except (OSError, ValueError, TypeError):
            return []

    def _machine(self, verb, *a):
        if verb == "windows":
            self.windows_calls += 1
            if (self.windows_fail_from is not None and self.windows_calls >= self.windows_fail_from) or \
                    (self.windows_fail_after_close and self.remote_calls("close")):
                return 1, ["STOP: the window list did not work: no answer from the owner desktop"]
            lines = [w_line(w) for w in self.win]
            if self.pending_real:  # Excel: the first read after the open still shows the start-up window
                self.pending_real[2] -= 1
                if self.pending_real[2] <= 0:
                    self.win = [dict(self.pending_real[1]) if w["handle"] == self.pending_real[0] else w for w in self.win]
                    self.pending_real = None
            return 0, ["ok"] + lines
        if verb == "uia":
            mode, pid, handle = (list(a) + ["", "", ""])[:3]
            extra = a[3] if len(a) > 3 else ""
            if mode not in ("read", "blank", "newtab", "endtab", "filebox"):
                return 2, [f"STOP: uia mode must be read, blank, newtab, endtab or filebox, not '{mode}'"]
            if not pid.isdigit():
                return 2, [f"STOP: uia needs a number as the program id, not '{pid}'"]
            if not handle.isdigit():
                return 2, [f"STOP: uia needs a number as the window handle, not '{handle}'"]
            if mode == "endtab" and not re.fullmatch(r"[0-9.-]+", extra):
                return 2, [f"STOP: uia endtab needs a tab id, not '{extra}'"]
            same = [w for w in self.win if w["pid"] == int(pid)]
            if mode in self.uia_fail or not same:
                return 1, [f"STOP: uia {mode} on program {pid} did not work: " + ("boom" if same else "no window of that program is on the owner desktop")]
            w = next((x for x in same if x["handle"] == int(handle)), same[0])
            if mode == "blank":
                if app_of(w) == "notepad":
                    self.front(w)["text"] = ""
                self.blanked.add(w["handle"])
                self.turn_started = False  # what is read next is the blank window, also in a second request
                return 0, ["ok", "blank ok"]
            if mode == "newtab":
                tabs = self.tabs_of(w)
                tabs["tabs"] = [t for t in tabs["tabs"] if t["id"] != NEW_TAB] + [{"id": NEW_TAB, "text": OLD_TEXT if self.newtab == "full" else ""}]
                if self.newtab != "ghost":
                    tabs["front"] = NEW_TAB
                self.turn_started = False
                return 0, ["ok", f"tab {NEW_TAB}"]
            if mode == "endtab":
                tabs = self.tabs_of(w)
                self.ended.append(extra)
                tabs["tabs"] = [t for t in tabs["tabs"] if t["id"] != extra]
                tabs["front"] = tabs["tabs"][-1]["id"]
                return 0, ["ok"]
            if mode == "filebox":
                return 0, ["ok"] + self.filebox
            if extra:
                self.files[extra] = PNG
            return 0, ["ok"] + self._read(w)
        if verb == "close":
            h, p = (list(a) + ["", ""])[:2]
            if not (h.isdigit() and p.isdigit()):
                return 2, ["STOP: close needs the window handle and the program id as numbers"]
            if self.opened_path is not None:
                entries = self._opened_entries()
                self.opened_at_close.append((int(h), entries))
                if not any(e.get("handle") == int(h) and e.get("pid") == int(p) for e in entries if isinstance(e, dict)):
                    self.refused_closes.append((h, p))
                    return 2, [f"STOP: window {h} of program {p} is a window this run did not open"]
            w = next((x for x in self.win if x["handle"] == int(h)), None)
            if w is None:
                return 0, ["ok", "gone"]
            app = app_of(w)
            mode = self.close_mode.get(app, "ok") if isinstance(self.close_mode, dict) else self.close_mode
            if app == "notepad" and mode == "ok":
                mode = "open"  # remote.sh sends a Notepad window no Close(): it may close one of the owner's restored tabs
            if mode == "save":
                return 0, ["ok", f'save "{w["title"]}"']
            if mode == "open":
                return 0, ["ok", f'open "{w["title"]}"']
            self.remove_window(int(h))
            if mode == "running":
                self.running[w["pid"]] = (app, PROC_NAME.get(app, w["proc"]))
                return 0, ["ok", f'running "{w["proc"]}"']
            return 0, ["ok", "closed"]
        if verb == "forceclose":
            apps = list(a) or list(PROC_NAME)
            if any(x not in PROC_NAME for x in apps):
                return 2, [f"STOP: forceclose does not know {' '.join(x for x in apps if x not in PROC_NAME)}"]
            self.forceclosed.append(tuple(apps))
            procs = {(PROC_NAME[app_of(w)], w["pid"]) for w in self.win if app_of(w) in apps}
            procs |= {(n, pid) for pid, (app, n) in self.running.items() if app in apps}
            was = ", ".join(f"{n}({pid})" for n, pid in sorted(procs)) or "none"
            if procs and not self.forceclose_ok:
                return 1, [f"was open: {was}", "STILL OPEN: " + ", ".join(sorted({n for n, _ in procs}))]
            self.win = [w for w in self.win if app_of(w) not in apps]
            self.running = {pid: v for pid, v in self.running.items() if v[0] not in apps}
            return 0, [f"was open: {was}", "now open: none"]
        if verb == "exists":
            return 0, ["yes" if (a[0] if a else "") in self.files else "no"]
        if verb == "get":
            if len(a) != 2 or a[0] not in self.files:
                return 1, ["STOP: there is no such file"]
            with open(a[1], "wb") as f:
                f.write(self.files[a[0]])
            return 0, ["ok"]
        return 2, [f"STOP: the fake machine has no verb {verb}"]

    def _read(self, w):
        """What `uia read` shows: the window and what it holds (Notepad: the tab in front). After the turn, `look` when given."""
        app, head = app_of(w), f'window "{w["title"]}"'
        if self.turn_started:
            look = self.look.get(app) if isinstance(self.look, dict) else self.look
            if look is not None:
                return list(look)
        if app == "notepad":
            tab = self.front(w)
            return [head, f"tab {tab['id']}"] + ([f'text "{tab["text"]}"'] if tab["text"] else [])
        if app == "calculator":
            if self.turn_started:
                return [head, "Display is 15"]
            return [head, f"Display is {(self.blank_left or '0') if w['handle'] in self.blanked else '99'}"]
        if app == "earth":
            view = self.views.pop(0) if len(self.views) > 1 else self.views[0]
            return [head, 'pane "RenderWidgetWindow"', view, "picture sha256:0123456789abcdef"]
        return [head, "picture sha256:0123456789abcdef"]


OPEN = "/mission/api/missions/_none/open-app"
CLOSE = "/mission/api/missions/_none/close-app"
ASSIST = "/mission/api/assist"
APPROVAL = "/mission/api/assist/approval"
OWNER_NOTEPAD = win(9, 100, "Notepad", "Notepad", "meeting-notes.txt - Notepad")  # a window of the owner's, not opened by the harness


class FakeNodeTest(unittest.TestCase):
    """The fake is only worth something if it says what the machine says: its replies are the saved real ones, byte for byte."""

    def post(self, node, path, body):
        return driver_call(node.base, "POST", path, body)

    def setUp(self):
        self.node = None

    def tearDown(self):
        if self.node:
            self.node.close()

    def open(self, app, **kw):
        self.node = self.node or FakeNode(**kw)
        return self.post(self.node, OPEN, {"node_id": "overlord", "desktop_app": app})

    def test_open_app_serves_the_saved_real_answers(self):
        for key, app in (("notepad1", "Notepad"), ("calculator1", "Calculator"), ("earth1", "Google Earth Pro"), ("excel1", "Excel"), ("paint1", "Paint")):
            st, d = self.open(app)
            self.assertEqual((st, d), (REAL_OPEN[key]["http_status"], REAL_OPEN[key]["answer"]), key)
            self.node.close()
            self.node = None

    def test_a_second_earth_or_excel_gets_the_real_502_and_no_new_window(self):
        for key, app in (("earth2", "Google Earth Pro"), ("excel2", "Excel")):
            self.open(app)
            n = len(self.node.win)
            st, d = self.post(self.node, OPEN, {"node_id": "overlord", "desktop_app": app})
            self.assertEqual((st, d, len(self.node.win)), (502, REAL_OPEN[key]["answer"], n), key)
            self.node.close()
            self.node = None

    def test_the_window_list_and_the_pane_list_follow_the_real_ones(self):
        self.open("Notepad")
        self.assertEqual(self.node.remote("windows"), (0, ["ok"] + REAL_WINDOWS["notepad1"]["windows"]))
        self.assertEqual(self.node.panes(), REAL_WINDOWS["notepad1"]["panes"])
        self.node.remove_window(13501466)
        self.assertEqual(self.node.panes(), [])  # a pane is dropped when its window is gone
        self.node.close()
        self.node = None
        self.open("Excel")
        self.assertEqual(self.node.remote("windows")[1][1], "W handle=5968872 pid=54844 proc=EXCEL class=XLMAIN title=[Opening - Excel]")
        self.assertEqual(self.node.remote("windows")[1][1:], REAL_WINDOWS["excel1"]["windows"])
        self.assertEqual(self.node.panes(), [])

    def test_the_crash_dialog_gives_way_to_the_real_window_when_it_is_closed(self):
        self.node = FakeNode(open_mode="earth_crash")
        st, d = self.post(self.node, OPEN, {"node_id": "overlord", "desktop_app": "Google Earth Pro"})
        self.assertEqual(d, REAL_OPEN["earth_crash"]["answer"])
        self.assertEqual(self.node.remote("windows")[1][1:], REAL_WINDOWS["earth_crash"]["windows"])
        self.node.remote("close", "14225250", "55456")
        self.assertEqual(self.node.remote("windows")[1][1:], REAL_WINDOWS["earth_crash"]["windows_after_close"])

    def test_close_app_is_always_the_real_501_and_the_window_stays(self):
        self.open("Notepad")
        st, d = self.post(self.node, CLOSE, {"node_id": "overlord", "pane_id": "desktop:13501466"})
        self.assertEqual((st, d), (REAL_CLOSE["http_status"], REAL_CLOSE["answer"]))
        self.assertEqual(len(self.node.win), 1)

    def test_the_chat_has_the_real_keys_and_no_model_and_no_count(self):
        self.node = FakeNode()
        st, d = self.post(self.node, ASSIST, {"screen": "operate", "text": "hello"})
        self.assertEqual((st, sorted(d)), (200, sorted(REAL_CHAT["answer"])))
        msgs = self.node.messages
        self.assertEqual([sorted(m) for m in msgs], [sorted(m) for m in REAL_CHAT["messages"]])
        self.assertEqual(msgs[0]["text"], "hello")
        self.assertNotIn("model", json.dumps([d, msgs]))
        self.assertNotIn("model_requests", json.dumps([d, msgs]))

    def test_an_approval_message_is_shaped_as_the_real_one(self):
        m = FakeNode.ask_message(None, LABEL_LABEL, 0)
        self.assertEqual(sorted(m), sorted(REAL_ASK["message"]))
        self.assertEqual(sorted(m["approval"]), sorted(REAL_ASK["message"]["approval"]))
        self.assertEqual(m["text"], REAL_ASK["message"]["text"])  # the same words as the saved one

    def test_uia_fails_with_the_real_stop_text_when_the_program_id_is_none(self):
        self.node = FakeNode(windows=[win(5, 6, "Notepad", "Notepad", "x - Notepad")])
        self.assertEqual(self.node.remote("uia", "read", "None", "5"), (2, ["STOP: uia needs a number as the program id, not 'None'"]))
        self.assertEqual(self.node.remote("uia", "read", "6", "x - Notepad")[0], 2)  # a title where the handle goes: refused, not a crash
        self.assertEqual(self.node.remote("uia", "read", "7", "5")[0], 1)  # no window of that program
        self.assertEqual(self.node.remote("uia", "read", "6", "5")[0], 0)

    def test_the_open_app_answers_equal_the_saved_ones_in_docs_cu20(self):
        seen = 0
        for key, e in REAL_OPEN.items():
            if key == "about" or not os.path.isfile(os.path.join(REPO, e["file"])):
                continue
            with open(os.path.join(REPO, e["file"]), encoding="utf-8") as f:
                doc = json.load(f)
            self.assertEqual((e["http_status"], e["answer"]), (doc["http_status"], doc["answer"]), key)
            seen += 1
        self.assertGreaterEqual(seen, 8)


def driver_call(base, method, path, body):
    return load("driver").call(base, method, path, body)


class ChatBase(unittest.TestCase):
    """cu21: one request = look at the owner's windows, open the app as the owner does (open-app), make it blank, ask the Overlord chat
    ('X is already open.'), read the text back, close the window the harness opened. Ryzen has no minion, so nothing here creates a mission."""

    def setUp(self):
        self.driver = load("driver")
        self.tmp = tempfile.mkdtemp(prefix="regress-desktop-chatflow-")
        with open(os.path.join(self.tmp, "plan.json"), "w", encoding="utf-8") as f:
            json.dump({"model_asked": "claude-opus-5-5", "word": "KHEIRA-1214", "pictures": {}, "images": {}}, f)
        self._env = {k: os.environ.get(k) for k in ("REGRESS_MACHINE", "REGRESS_SCRATCH", "REGRESS_IDLE_WAIT")}
        self.driver.POLL_S = 0.01
        self.driver.OPEN_WAIT_S = 1.0
        os.environ.pop("REGRESS_IDLE_WAIT", None)
        os.environ["REGRESS_MACHINE"] = "overlord"
        os.environ["REGRESS_SCRATCH"] = r"C:\Users\Public\regress-test"
        self.node = None
        self.opened_path = os.path.join(self.tmp, "opened.json")

    def tearDown(self):
        if self.node:
            self.node.close()
        for k, v in self._env.items():
            os.environ.pop(k, None) if v is None else os.environ.__setitem__(k, v)
        shutil.rmtree(self.tmp, ignore_errors=True)

    def start(self, **kw):
        kw.setdefault("opened_path", self.opened_path)
        self.node = FakeNode(**kw)
        self.driver._remote = self.node.remote  # the only thing faked on the ssh side
        return self.node

    def go(self, label="n1", tsv=None, **kw):
        node = self.start(**kw)
        self.driver.run(node.base, self.tmp, label, tsv)
        return self.result(label)

    def result(self, label="n1"):
        with open(os.path.join(self.tmp, f"{label}.json"), encoding="utf-8") as f:
            return json.load(f)

    def opened_file(self):
        return json.load(open(self.opened_path, encoding="utf-8")) if os.path.exists(self.opened_path) else None

    def set_opened(self, entries):
        with open(self.opened_path, "w", encoding="utf-8") as f:
            json.dump(entries, f)

    def verbs(self, node=None):
        return [a[0] for a in (node or self.node).remote_log]

    def score(self, label, tsv="requests.tsv"):
        res = analyse.score_run(self.tmp, os.path.join(HERE, tsv))
        return next(r for r in res["rows"] if r["label"] == label), res


class RealRepliesTest(ChatBase):
    """The six things the old fake hid: it answered differently from Ryzen, so it was green while every live request failed."""

    def test_1_the_program_id_comes_from_window_pid(self):
        node = self.start()
        self.driver.run(node.base, self.tmp, "n1")
        uia = node.remote_calls("uia")
        self.assertTrue(uia, "no uia call was made")
        self.assertEqual({c[2] for c in uia}, {"37828"}, uia)  # the real answer has no top-level pid: it is answer["window"]["pid"]
        self.assertEqual(len(node.posts(ASSIST)), 1, f"n1 never reached the chat: {self.result()}")

    def test_2_the_real_consent_ask_is_approved(self):
        m = REAL_ASK["message"]
        self.assertEqual(self.driver.classify_ask(f"{m['text']} {m['approval']['summary']}"), "consent")
        t = self.go("x1", tsv=os.path.join(HERE, "requests_apps.tsv"), approvals=[{"summary": LABEL_LABEL}])
        self.assertEqual(self.node.decided, {"r0": "approve"})
        self.assertEqual([(a["kind"], a["answer"]) for a in t["asks"]], [("consent", "approve")])

    def test_3_app_panes_finds_the_real_earth_row(self):
        rows = REAL_WINDOWS["earth1"]["panes"]
        self.assertEqual(len(self.driver.app_panes(rows, self.driver.APP_IDS["earth"][0])), 1, (self.driver.APP_IDS["earth"], rows[0]["app"]))
        self.assertEqual(len(self.driver.app_panes(REAL_WINDOWS["notepad1"]["panes"], self.driver.APP_IDS["notepad"][0])), 1)
        self.assertEqual(len(self.driver.app_panes(REAL_WINDOWS["calculator1"]["panes"], self.driver.APP_IDS["calculator"][0])), 1)

    def test_4_close_apps_501_never_ends_a_request_as_refused(self):
        node = self.start()
        for label in ("n1", "n2"):
            self.driver.run(node.base, self.tmp, label)
        ends = {label: (self.result(label)["status"], self.result(label).get("reason")) for label in ("n1", "n2")}
        self.assertNotIn("refused", [status for status, _ in ends.values()], ends)
        self.assertEqual(ends, {"n1": ("done", None), "n2": ("done", None)})
        self.assertEqual(len(node.posts(ASSIST)), 2)
        self.assertEqual(node.win, [], "a window was left")
        self.assertEqual(node.posts(CLOSE), [], "the driver must not call close-app: the node answers 501 and the window stays")

    def test_5_excel_runs_on_its_real_window_and_the_pane_list_is_not_waited_for(self):
        t = self.go("x1", tsv=os.path.join(HERE, "requests_apps.tsv"))
        self.assertEqual(t["status"], "done", t.get("reason"))
        self.assertEqual(t["pane_id"], "desktop:8327834")  # not the "Opening - Excel" window the answer named
        self.assertIs(t["pane_listed"], False)  # Kheira's pane list never has Excel; the request goes on anyway
        reads = self.node.remote_calls("uia")
        self.assertEqual([(c[2], c[3]) for c in reads], [("54844", "8327834")])
        self.assertEqual(len(self.node.posts(ASSIST)), 1)

    def test_6_a_run_with_the_real_chat_answer_says_model_calls_not_measured(self):
        run = copy.deepcopy(PASS_RUN)
        for t in run["transcripts"].values():
            t["model_calls"] = None
        run["transcripts"]["n1"] = self.driver.transcript_chat("n1", "desktop:13501466", REAL_CHAT["answer"], REAL_CHAT["messages"], [], 30.0, False, [])
        self.assertIsNone(run["transcripts"]["n1"]["model_calls"])
        write_run(self.tmp, run)
        res = analyse.score_run(self.tmp, os.path.join(HERE, "requests.tsv"))
        self.assertIsNone(res["totals"]["model_calls"])
        text = analyse.render(res)
        self.assertIn("model calls: not measured (the node does not say)", text)
        self.assertNotRegex(text, r"model calls:? 0\b")


class ChatFlowTest(ChatBase):
    # (a) the harness opens the app as the owner does
    def test_a_opens_the_app_once_with_desktop_app(self):
        node = self.start()
        self.assertEqual(self.driver.run(node.base, self.tmp, "n1"), 0)
        opens = node.posts(OPEN)
        self.assertEqual(len(opens), 1, node.log)
        self.assertEqual((opens[0].get("node_id"), opens[0].get("desktop_app")), ("overlord", "Notepad"))

    # (b) the Overlord chat gets 'X is already open.', in the page's session, and no mission is made
    def test_b_assist_carries_x_is_already_open(self):
        node = self.start()
        self.driver.run(node.base, self.tmp, "n1")
        asks = node.posts(ASSIST)
        self.assertEqual(len(asks), 1, node.log)
        self.assertEqual(asks[0]["text"], "Notepad is already open. Type this line: regress-desktop line one")
        self.assertEqual(asks[0].get("screen"), "operate")
        self.assertNotIn("session_id", asks[0])  # the page's own session, never a new one
        self.assertEqual(node.posts("/mission/api/assist/new"), [])
        self.assertEqual(node.posts("/mission/api/missions"), [])
        paths = [p for m, p, _ in node.log if m == "POST"]
        self.assertFalse([p for p in paths if "/ops/" in p or p.endswith("/stop")], paths)
        order = [urllib.parse.urlparse(p).path for m, p, _ in node.log if m == "POST"]
        self.assertLess(order.index(OPEN), order.index(ASSIST))

    def test_b_the_row_and_its_proof_reach_the_checker(self):
        t = self.go("n1")
        self.assertEqual((t["status"], t["reply"], t["stopped_by_harness"]), ("done", "I typed the line.", False))
        self.assertEqual(t["pane_id"], "desktop:13501466")
        self.assertIs(t["pane_listed"], True)
        self.assertIs(t["chat_turn"], True)
        self.assertEqual(t["fresh_look"], ['window "*cu2-np.txt - Notepad"', "tab 42.7.3", 'text "regress-desktop line one"'])
        self.assertEqual(self.score("n1")[0]["verdict"], "PASS")
        rows = [json.loads(ln) for ln in open(os.path.join(self.tmp, "n1.jsonl"), encoding="utf-8")]
        self.assertIn("msg", {r["kind"] for r in rows})
        self.assertTrue({"send", "open"} <= {r["kind"] for r in rows}, rows)

    def test_notepad_gets_a_new_tab_that_is_read_before_and_after_the_turn_and_then_ended(self):
        node = self.start()
        self.driver.run(node.base, self.tmp, "n1")
        uia = node.remote_calls("uia")
        self.assertEqual([c[1] for c in uia], ["newtab", "read", "read", "endtab"])  # new tab, check it is empty, read the result, end it
        self.assertEqual({(c[2], c[3]) for c in uia}, {("37828", "13501466")})
        self.assertEqual(uia[-1][4:], ("42.7.3",))

    def test_the_restored_notepad_window_gets_a_new_tab_is_never_blanked_refused_or_closed_first(self):
        node = self.start()  # the real Notepad answer is the restored "*cu2-np.txt - Notepad"
        self.driver.run(node.base, self.tmp, "n1")
        first_uia = self.verbs().index("uia")
        self.assertNotIn("close", self.verbs()[:first_uia])
        self.assertEqual(node.remote_calls("uia")[0][1], "newtab")
        self.assertNotIn("blank", [c[1] for c in node.remote_calls("uia")])
        self.assertEqual(self.result()["status"], "done")

    def test_a_new_tab_that_is_not_empty_is_refused_with_a_reason_and_the_window_closed(self):
        t = self.go("n1", newtab="full")
        self.assertEqual(self.node.posts(ASSIST), [], "nothing is asked in a tab that is not empty")
        self.assertEqual(t["status"], "not_blank")
        self.assertIn("a new empty Notepad tab could not be proven", t["reason"])
        self.assertIs(t["chat_turn"], False)
        self.assertEqual(self.node.remote_calls("close"), [("close", "13501466", "37828")])  # the window is still closed
        self.assertEqual(self.node.win, [])

    def test_a_calculator_that_still_shows_a_number_is_not_blank(self):
        t = self.go("k1", blank_left="15")
        self.assertEqual((t["status"], self.node.posts(ASSIST)), ("not_blank", []))
        self.assertIn("15", t["reason"])
        self.assertEqual(self.node.win, [])

    # (c) leftovers: one window list before open-app
    def test_c_a_window_the_harness_opened_earlier_is_closed_and_the_request_goes_on(self):
        left = win(7, 100, "Notepad", "Notepad", "Untitled - Notepad")
        self.set_opened([{"handle": 7, "pid": 100, "app": "notepad", "title": "Untitled - Notepad"}])
        node = self.start(windows=[left])
        self.driver.run(node.base, self.tmp, "n1")
        self.assertEqual(node.remote_calls("close")[0], ("close", "7", "100"))
        self.assertEqual(len(node.posts(ASSIST)), 1)
        self.assertEqual(node.refused_closes, [])
        self.assertEqual(self.result()["status"], "done")

    def test_c_a_window_the_harness_did_not_open_is_refused_by_name_and_never_closed(self):
        t = self.go("n1", windows=[OWNER_NOTEPAD])
        node = self.node
        self.assertEqual(node.remote_calls("close") + node.remote_calls("forceclose"), [])
        self.assertEqual(node.posts(OPEN) + node.posts(ASSIST) + node.posts(CLOSE), [])
        self.assertEqual(t["status"], "refused")
        self.assertIn("meeting-notes.txt - Notepad", t["reason"])
        self.assertIn("did not open", t["reason"])
        self.assertIs(t["chat_turn"], False)
        row, res = self.score("n1")
        self.assertEqual(row["verdict"], "FAIL")
        self.assertIn("meeting-notes.txt", row["why"])

    def test_c_the_old_scratch_window_is_no_longer_known_scratch(self):
        left = win(591416, 100, "Notepad", "Notepad", "*cu2-np.txt - Notepad")
        t = self.go("n1", windows=[left])
        self.assertEqual((t["status"], self.node.remote_calls("close"), self.node.posts(OPEN)), ("refused", [], []))
        self.assertFalse(hasattr(self.driver, "KNOWN_SCRATCH") or hasattr(self.driver, "is_known_scratch"))

    def test_c_every_app_has_its_windows_told_by_program_file_and_a_foreign_one_is_refused(self):
        apps_tsv = os.path.join(HERE, "requests_apps.tsv")
        cases = [("n1", None, win(11, 5, "Notepad", "Notepad", "a.txt - Notepad")),
                 ("k1", None, win(12, 6, "ApplicationFrameHost", "ApplicationFrameWindow", "Calculator")),
                 ("p1", None, win(13, 7, "mspaint", "MSPaintApp", "old.png - Paint")),
                 ("g1", apps_tsv, win(14, 8, "googleearth", "Qt5QWindowIcon", "Google Earth Pro")),
                 ("x1", apps_tsv, win(15, 9, "Excel", "XLMAIN", "budget.xlsx - Excel"))]  # EXCEL, any case
        for label, tsv, w in cases:
            with self.subTest(label):
                t = self.go(label, tsv=tsv, windows=[w])
                self.assertEqual(t["status"], "refused", t)
                self.assertIn(w["title"], t["reason"])
                self.assertEqual(self.node.remote_calls("close") + self.node.remote_calls("forceclose") + self.node.posts(OPEN), [])
                self.node.close()
                self.node = None

    def test_c_other_apps_windows_and_other_apps_with_the_same_host_process_are_left_alone(self):
        calc = win(5, 49724, "ApplicationFrameHost", "ApplicationFrameWindow", "Calculator")
        settings = win(6, 49724, "ApplicationFrameHost", "ApplicationFrameWindow", "Settings")
        t = self.go("n1", windows=[calc, settings])  # Notepad is asked for: Calculator and Settings windows are not leftovers of it
        self.assertEqual(t["status"], "done")
        self.assertEqual([c[1] for c in self.node.remote_calls("close")], ["13501466"])
        self.node.close()
        t = self.go("k1", windows=[settings])  # a Settings window is not a Calculator
        self.assertEqual(t["status"], "done", t.get("reason"))
        self.assertEqual([c[1] for c in self.node.remote_calls("close")], ["6620954"])

    def test_c_a_window_list_that_does_not_answer_refuses_and_opens_nothing(self):
        t = self.go("n1", windows_fail_from=1)
        self.assertEqual(t["status"], "refused")
        self.assertIn("window list", t["reason"])
        self.assertIn("did not answer", t["reason"])
        self.assertEqual(self.node.posts(OPEN) + self.node.posts(ASSIST), [])
        self.assertEqual(self.node.remote_calls("close") + self.node.remote_calls("forceclose"), [])

    # (d) an app that never opens
    def test_d_open_app_error_is_a_named_fail_with_the_nodes_words(self):
        t = self.go("p1")  # the real Paint answer: 502 "mspaint.exe is not on this machine"
        self.assertEqual(self.node.posts(ASSIST), [])
        self.assertEqual(t["status"], "never_opened")
        for word in ("Paint", "502", "mspaint.exe is not on this machine"):
            self.assertIn(word, t["reason"])
        self.assertIs(t["chat_turn"], False)
        self.assertEqual(len(self.node.posts(OPEN)), 1)
        row, res = self.score("p1")
        self.assertEqual(row["verdict"], "FAIL")
        self.assertIn("mspaint.exe is not on this machine", row["why"])
        self.assertEqual(res["verdict"], "FAIL")

    def test_d_open_app_without_a_pane_is_a_named_fail(self):
        t = self.go("n1", open_mode="nopane")
        self.assertEqual(t["status"], "never_opened")
        self.assertIn("no window", t["reason"])
        self.assertEqual(self.node.posts(ASSIST), [])

    def test_d_open_app_without_a_program_id_is_a_named_fail(self):
        t = self.go("n1", open_mode="nopid")
        self.assertEqual(t["status"], "never_opened")
        self.assertTrue(t["reason"])
        self.assertEqual(self.node.posts(ASSIST), [])
        self.assertEqual(self.node.remote_calls("uia"), [])

    def test_d_a_window_that_never_appears_is_a_named_fail_and_open_app_is_not_asked_twice(self):
        self.driver.OPEN_WAIT_S = 0.2
        t = self.go("n1", open_mode="ghost")  # the node answers 200 but the program has no window
        self.assertEqual(t["status"], "never_opened")
        self.assertIn("37828", t["reason"])
        self.assertEqual((len(self.node.posts(OPEN)), self.node.posts(ASSIST)), (1, []))

    def test_d_a_start_up_window_that_never_gives_way_is_a_named_fail(self):
        self.driver.OPEN_WAIT_S = 0.2
        t = self.go("x1", tsv=os.path.join(HERE, "requests_apps.tsv"), startup_reads=10 ** 9)
        self.assertEqual(t["status"], "never_opened")
        self.assertIn("54844", t["reason"])
        self.assertEqual((len(self.node.posts(OPEN)), self.node.posts(ASSIST)), (1, []))

    def test_d_the_google_earth_crash_dialog_is_closed_and_the_real_window_is_used(self):
        t = self.go("g1", tsv=os.path.join(HERE, "requests_apps.tsv"), open_mode="earth_crash")
        node = self.node
        self.assertEqual(t["status"], "done", t.get("reason"))
        self.assertEqual(t["pane_id"], "desktop:13962636")
        self.assertEqual(node.remote_calls("close")[0], ("close", "14225250", "55456"))
        self.assertEqual(node.refused_closes, [], "the crash dialog is ours and is recorded in opened.json before it is closed")
        self.assertEqual(node.opened_at_close[0][0], 14225250)
        self.assertIn((14225250, 55456), [(e["handle"], e["pid"]) for e in node.opened_at_close[0][1]])
        self.assertEqual(len(node.posts(OPEN)), 1)
        self.assertEqual({(c[2], c[3]) for c in node.remote_calls("uia")}, {("55456", "13962636")})
        self.assertEqual(node.win, [])

    # the rules that stay
    def test_consent_real_input_and_acts_are_all_approved(self):
        asks = [{"summary": LABEL_LABEL}, {"summary": INPUT_LABEL}, {"summary": SAVE_LABEL}]
        node = self.start(approvals=asks)
        self.driver.run(node.base, self.tmp, "n1")
        self.assertEqual(node.decided, {"r0": "approve", "r1": "approve", "r2": "approve"})
        t = self.result()
        self.assertEqual([(a["kind"], a["answer"]) for a in t["asks"]], [("consent", "approve"), ("input", "approve"), ("act", "approve")])
        bodies = node.posts(APPROVAL)
        self.assertTrue(all(set(b) == {"request_id", "decision"} for b in bodies), bodies)

    def test_an_approval_that_was_already_pending_before_our_turn_is_not_answered(self):
        node = self.start()
        node.messages.append({**node.ask_message(LABEL_LABEL, 0, request_id="old", msg_id="ap-old"), "at": "2026-12-20T00:00:00Z"})
        self.driver.run(node.base, self.tmp, "n1")
        self.assertNotIn("old", node.decided)

    def test_own_stop_only_after_silence_and_never_ops_stop(self):
        self.driver.SILENT_S = 0.3
        node = self.start(hang_s=10)
        t0 = time.time()
        self.driver.run(node.base, self.tmp, "n1")
        self.assertLess(time.time() - t0, 8)
        self.assertEqual(node.posts("/mission/api/assist/command"), [{"command": "stop", "text": ""}])
        t = self.result()
        self.assertEqual((t["status"], t["stopped_by_harness"]), ("stopped", True))
        self.assertFalse([p for m, p, _ in node.log if "/ops/" in p])

    def test_no_stop_when_the_turn_ends_in_time(self):
        self.driver.SILENT_S = 5
        node = self.start()
        self.driver.run(node.base, self.tmp, "n1")
        self.assertEqual(node.posts("/mission/api/assist/command"), [])

    def test_a_busy_chat_is_waited_for_not_talked_over(self):
        self.driver.IDLE_WAIT_S = 0.3
        node = self.start()
        node.working = True
        self.driver.run(node.base, self.tmp, "n1")
        self.assertEqual(node.posts(ASSIST), [])
        t = self.result()
        self.assertEqual(t["status"], "refused")
        self.assertIn("busy", t["reason"])
        self.assertIs(t["chat_turn"], False)
        self.assertEqual(node.remote_log, [], "nothing is asked of the machine while the chat is busy")

    # chat_turn: the chat accepted the request
    def test_chat_turn_is_true_only_when_the_request_reached_the_chat(self):
        self.assertIs(self.go("n1")["chat_turn"], True)

    # (e) both sets
    def test_e_every_row_of_both_sets_is_rewritten_to_x_is_already_open(self):
        for tsv in ("requests.tsv", "requests_apps.tsv"):
            for r in analyse.read_requests(os.path.join(HERE, tsv)):
                name = self.driver.APP_IDS[r["app"]][1]
                out = self.driver.already_open(r["text"], name)
                self.assertTrue(out.startswith(f"{name} is already open. "), (r["label"], out))
                self.assertNotRegex(out, r"^\S+ is already open\. Open (Notepad|Calculator|Excel|Google Earth Pro)\b", r["label"])
                tail = re.sub(r"[^a-z0-9{}\\.:+=()]+", " ", r["text"].lower())
                for word in re.sub(r"[^a-z0-9{}\\.:+=()]+", " ", out.lower().split("is already open.", 1)[1]).split():
                    if word.rstrip(".") != "it":  # the one word the picture rows gain: "Open the picture <file> in it."
                        self.assertIn(word, tail, (r["label"], word))

    def test_e_the_exact_words(self):
        f = self.driver.already_open
        self.assertEqual(f("Open Notepad and type this line: x y", "Notepad"), "Notepad is already open. Type this line: x y")
        self.assertEqual(f("Open Calculator, work out 120+305 and read the result back to me.", "Calculator"),
                         "Calculator is already open. Work out 120+305 and read the result back to me.")
        self.assertEqual(f("Open Notepad. Then use one program.", "Notepad"), "Notepad is already open. Then use one program.")
        self.assertEqual(f("Open the picture C:\\p\\a.bmp in Paint. Tell me the colours.", "Paint"),
                         "Paint is already open. Open the picture C:\\p\\a.bmp in it. Tell me the colours.")
        self.assertEqual(f("In Google Earth Pro, zoom in.", "Google Earth Pro"), "Google Earth Pro is already open. In Google Earth Pro, zoom in.")

    def test_e_an_apps_set_row_opens_its_own_app_and_keeps_scratch(self):
        self.go("x3", tsv=os.path.join(HERE, "requests_apps.tsv"))
        node = self.node
        self.assertEqual(node.posts(OPEN)[0]["desktop_app"], "Excel")
        text = node.posts(ASSIST)[0]["text"]
        self.assertTrue(text.startswith("Excel is already open. Start a new blank workbook."), text)
        self.assertIn(r"C:\Users\Public\regress-test\regress-book.xlsx", text)
        self.assertIn(("exists", r"C:\Users\Public\regress-test\regress-book.xlsx"), node.remote_log)  # the file is looked for on the machine

    def test_e_calculator_is_blanked_and_excel_earth_and_paint_are_not(self):
        self.go("k1")
        self.assertEqual([c[1] for c in self.node.remote_calls("uia")], ["blank", "read", "read"])
        self.node.close()
        self.go("x1", tsv=os.path.join(HERE, "requests_apps.tsv"))
        self.assertEqual([c[1] for c in self.node.remote_calls("uia")], ["read"])


class ClosingTest(ChatBase):
    """After the turn: close <handle> <pid>; closed or gone is the end; anything else is logged, and the text is thrown away by force only when
    every window of the app is one this run opened. The driver never calls close-app."""

    def after_read(self, node):
        i = max(k for k, a in enumerate(node.remote_log) if a[0] == "uia")
        return [a[0] for a in node.remote_log[i + 1:]]

    def test_a_closed_window_is_closed_by_handle_and_pid_and_forgotten(self):
        pid = REAL_OPEN["calculator1"]["answer"]["window"]["pid"]
        t = self.go("k1")
        node = self.node
        self.assertEqual(node.remote_calls("close"), [("close", "6620954", str(pid))])
        self.assertEqual(node.remote_calls("forceclose"), [])
        self.assertEqual(self.opened_file(), [])
        self.assertEqual(node.win, [])
        self.assertNotIn("left_open", t)
        self.assertEqual(node.posts(CLOSE), [])
        entry = node.opened_at_close[0][1][0]  # opened.json when the close was asked: this run's window, with what remote.sh checks
        self.assertEqual({k: entry[k] for k in ("handle", "pid", "app")}, {"handle": 6620954, "pid": pid, "app": "calculator"})
        self.assertIn("title", entry)

    def test_a_notepad_window_answers_open_to_close_and_the_program_is_ended(self):
        t = self.go("n1")
        self.assertEqual(self.node.remote_calls("forceclose"), [("forceclose", "notepad")])
        self.assertEqual((self.node.win, self.opened_file()), ([], []))
        self.assertNotIn("left_open", t)

    def test_a_window_that_asks_to_save_is_force_closed_when_every_window_of_the_app_is_ours(self):
        t = self.go("n1", close_mode="save")
        node = self.node
        self.assertEqual(self.after_read(node)[:3], ["close", "windows", "forceclose"])
        self.assertEqual(node.remote_calls("forceclose"), [("forceclose", "notepad")])
        self.assertEqual(node.win, [])
        self.assertNotIn("left_open", t)
        self.assertEqual(node.posts(CLOSE), [])

    def test_a_program_that_is_still_open_or_running_is_force_closed_too(self):
        for mode in ("open", "running"):
            with self.subTest(mode):
                t = self.go("n1", close_mode=mode)
                self.assertEqual(self.node.remote_calls("forceclose"), [("forceclose", "notepad")])
                self.assertNotIn("left_open", t)
                self.assertEqual(self.node.win, [])
                self.node.close()
                self.node = None

    def test_a_dialog_of_a_program_this_run_opened_does_not_stop_the_force_close(self):
        for cls in ("#32770", "NUIDialog"):
            with self.subTest(cls):
                t = self.go("n1", close_mode="save", after_open=[win(77, 37828, "Notepad", cls, "Save As")])
                self.assertEqual(self.node.remote_calls("forceclose"), [("forceclose", "notepad")])
                self.assertNotIn("left_open", t)
                self.node.close()
                self.node = None

    def test_another_window_of_the_app_means_no_force_close_and_the_window_is_reported_left_open(self):
        owner = win(900, 100, "Notepad", "Notepad", "meeting-notes.txt - Notepad")  # the owner opened it while the request ran
        t = self.go("n1", close_mode="save", after_open=[owner])
        node = self.node
        self.assertEqual(node.remote_calls("forceclose"), [])
        self.assertEqual(t["left_open"], "desktop:13501466")
        self.assertIn(900, [w["handle"] for w in node.win])  # the owner's window is untouched
        self.assertIn(13501466, [e["handle"] for e in self.opened_file()])  # and ours is still on the list of windows to close

    def test_a_dialog_of_another_program_means_no_force_close(self):
        t = self.go("n1", close_mode="save", after_open=[win(901, 999, "Notepad", "#32770", "Open")])
        self.assertEqual(self.node.remote_calls("forceclose"), [])
        self.assertEqual(t["left_open"], "desktop:13501466")

    def test_a_window_list_that_fails_after_the_close_means_no_force_close(self):
        t = self.go("n1", close_mode="save", windows_fail_after_close=True)
        self.assertEqual(self.node.remote_calls("forceclose"), [])
        self.assertEqual(t["left_open"], "desktop:13501466")

    def test_a_force_close_that_leaves_the_window_is_reported_left_open(self):
        t = self.go("n1", close_mode="save", forceclose_ok=False)
        self.assertEqual(self.node.remote_calls("forceclose"), [("forceclose", "notepad")])
        self.assertEqual(t["left_open"], "desktop:13501466")

    def test_the_force_close_names_only_the_app_of_the_request(self):
        self.go("x1", tsv=os.path.join(HERE, "requests_apps.tsv"), close_mode="save")
        self.assertEqual(self.node.remote_calls("forceclose"), [("forceclose", "excel")])

    def test_a_window_that_took_over_during_the_turn_is_read_but_never_closed(self):
        self.go("n1", on_chat=lambda node: node.swap(13501466, 999001))
        node = self.node
        self.assertEqual([c for c in node.remote_calls("uia") if c[1] == "read"][-1][2:4], ("37828", "999001"))
        self.assertEqual(node.remote_calls("close"), [("close", "13501466", "37828")])  # only the window open-app made
        self.assertEqual((node.remote_calls("forceclose"), node.refused_closes), ([], []))
        self.assertEqual([w["handle"] for w in node.win], [999001])  # it may be the owner's
        self.assertEqual(self.result()["left_open"], "desktop:999001")

    def test_every_window_notepad_brings_back_on_our_start_is_closed_at_the_end(self):
        # after a force-close Windows may restore several Notepad windows at once: the list was empty before our open, so they all came with it
        node = self.start(after_open=[win(902, 37828, "Notepad", "Notepad", "old.txt - Notepad")])
        for label in ("n1", "n2"):
            self.driver.run(node.base, self.tmp, label)
            self.assertEqual((self.result(label)["status"], self.result(label).get("left_open")), ("done", None), self.result(label))
        self.assertEqual({c[3] for c in node.remote_calls("uia")}, {"13501466"})  # only the window the answer named is blanked and read
        self.assertEqual((node.win, self.opened_file()), ([], []))

    def test_a_calculator_window_that_is_gone_is_not_replaced_by_another_window_of_the_host_process(self):
        settings = win(300, 49724, "ApplicationFrameHost", "ApplicationFrameWindow", "Settings")

        def vanish(node):
            node.remove_window(6620954)
            node.add_window(settings)
        self.go("k1", on_chat=vanish)
        for call in self.node.remote_log:
            self.assertNotIn("300", call[2:] if call[0] in ("uia", "close") else (), call)
        self.assertIn(300, [w["handle"] for w in self.node.win], "Settings was not ours: it must be left alone")

    def test_the_driver_never_calls_close_app_in_any_ending(self):
        for kw in ({}, {"close_mode": "save"}, {"close_mode": "save", "forceclose_ok": False}, {"newtab": "full"}, {"windows": [OWNER_NOTEPAD]}):
            with self.subTest(kw):
                self.go("n1", **kw)
                self.assertEqual(self.node.posts(CLOSE), [])
                self.node.close()
                self.node = None


class LeftcheckTest(ChatBase):
    """driver.leftcheck(out_dir): what this run opened and left open fails; windows of the owner's are only named."""

    def check(self, node):
        self.driver._remote = node.remote
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            rc = self.driver.leftcheck(self.tmp)
        return rc, buf.getvalue()

    def test_nothing_left_open(self):
        rc, out = self.check(self.start(opened_path=None))
        self.assertEqual(rc, 0)
        self.assertIn("left open by this run: none", out)

    def test_a_window_this_run_opened_and_did_not_close_fails_the_check(self):
        self.set_opened([{"handle": 5, "pid": 6, "app": "notepad", "title": "Untitled - Notepad"}])
        rc, out = self.check(self.start(windows=[win(5, 6, "Notepad", "Notepad", "Untitled - Notepad")]))
        self.assertEqual(rc, 1)
        self.assertIn("FAIL: left open by this run: Untitled - Notepad (desktop:5)", out)

    def test_an_entry_whose_window_is_gone_is_not_left_open(self):
        self.set_opened([{"handle": 5, "pid": 6, "app": "notepad", "title": "Untitled - Notepad"}])
        rc, out = self.check(self.start())
        self.assertEqual(rc, 0)
        self.assertIn("left open by this run: none", out)

    def test_a_window_of_the_owner_is_named_and_left_alone(self):
        rc, out = self.check(self.start(windows=[OWNER_NOTEPAD]))
        self.assertEqual(rc, 0)
        self.assertIn("not opened by this run, left alone: meeting-notes.txt - Notepad", out)
        self.assertIn("left open by this run: none", out)

    def test_a_failing_window_list_fails_the_check(self):
        rc, out = self.check(self.start(windows_fail_from=1))
        self.assertEqual(rc, 1)
        self.assertTrue([ln for ln in out.splitlines() if ln.startswith("FAIL:")], out)


class FakeSshCase(unittest.TestCase):
    """A fake ssh/scp in front of PATH records what would have gone to Ryzen (the PowerShell it was sent is decoded into the log), and a tiny
    local node records what would have been sent to it. What the fake ssh answers is set by env: FAKE_APPS_OUT (the apps script),
    FAKE_FORCE_OUT (a script with Stop-Process), FAKE_UIA_OUT (a script that registers a scheduled task: uia, windows, close)."""
    ALL_YES = "notepad yes\ncalculator yes\npaint yes\nearth yes\nexcel yes\n"
    NONE_OPEN = "was open: none\nnow open: none\n"

    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="regress-desktop-setflag-")
        self.bin = os.path.join(self.tmp, "bin")
        os.mkdir(self.bin)
        self.log = os.path.join(self.tmp, "fake.log")
        with open(os.path.join(self.bin, "ssh"), "w", encoding="utf-8") as f:
            f.write('#!/bin/bash\n[ -n "${FAKE_SSH_DOWN:-}" ] && { echo "ssh: connect to host ryzen port 22: Connection timed out" >&2; exit 255; }\n'
                    # what the real ssh to Ryzen says on its error channel on every call (read 21 Dec 2026)
                    'echo "** WARNING: connection is not using a post-quantum key exchange algorithm." >&2\n'
                    'last="${@: -1}"\nenc="${last##* }"\n'
                    'dec=$(printf %s "$enc" | base64 -d 2>/dev/null | iconv -f utf-16le -t utf-8 2>/dev/null)\n'
                    'printf "ssh: %s\\n" "$dec" >> "$FAKE_LOG"\n'
                    'case "$dec" in *Stop-Process*) printf "%b" "${FAKE_FORCE_OUT:-}" ;; *\'$apps\'*) printf "%b" "${FAKE_APPS_OUT:-}" ;; '
                    '*Register-ScheduledTask*) printf "%b" "${FAKE_UIA_OUT:-}" ;; *) echo ok ;; esac\n')
        with open(os.path.join(self.bin, "scp"), "w", encoding="utf-8") as f:
            f.write('#!/bin/bash\nprintf "scp: %s\\n" "$*" >> "$FAKE_LOG"\ncp "${@: -2:1}" "$FAKE_LOG.last" 2>/dev/null\n')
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
                self._send(500, {"error": "selftest node refuses to open apps"})

        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.thread = threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)
        self.thread.start()
        return f"http://127.0.0.1:{self.server.server_address[1]}"

    def env(self, **extra):
        e = {k: v for k, v in os.environ.items() if not k.startswith(("REGRESS_", "FAKE_"))}
        e.update(PATH=self.bin + os.pathsep + os.environ.get("PATH", ""), FAKE_LOG=self.log)
        e.update(extra)
        return e

    def run_sh(self, *args, base="http://127.0.0.1:9", apps_out=None, uia_out="__ok\n", force_out=None, folder=HERE, **env):
        e = self.env(FAKE_APPS_OUT=apps_out or self.ALL_YES, FAKE_UIA_OUT=uia_out, FAKE_FORCE_OUT=force_out or self.NONE_OPEN,
                     REGRESS_OUT=os.path.join(self.tmp, "out"), REGRESS_SCRATCH=r"C:\Users\Public\regress-desktop-selftest")
        if base:
            e["REGRESS_BASE"] = base
        e.update(env)
        return subprocess.run(["bash", os.path.join(folder, "run.sh"), *args], capture_output=True, text=True, env=e, timeout=90)

    def row_file(self, label):
        with open(os.path.join(self.tmp, "out", f"{label}.json"), encoding="utf-8") as f:
            return json.load(f)

    def stops(self):
        path = os.path.join(self.tmp, "out", "stops.txt")
        return open(path, encoding="utf-8").read().splitlines() if os.path.exists(path) else []

    def remote(self, *args, out="__ok\n", force=None, apps=None, opened=None, **env):
        e = self.env(FAKE_UIA_OUT=out, **env)
        if force is not None:
            e["FAKE_FORCE_OUT"] = force
        if apps is not None:
            e["FAKE_APPS_OUT"] = apps
        if opened is not None:
            e["REGRESS_OPENED"] = opened
        return subprocess.run(["bash", os.path.join(HERE, "remote.sh"), *args], capture_output=True, text=True, env=e, timeout=30)

    def opened_file(self, entries):
        path = os.path.join(self.tmp, "opened.json")
        with open(path, "w", encoding="utf-8") as f:
            json.dump(entries, f)
        return path

    def fake_log(self):
        return open(self.log, encoding="utf-8").read() if os.path.exists(self.log) else ""

    def sent(self):
        """Everything that would have gone to the machine: the ssh commands (decoded) and the last script copied over."""
        last = self.log + ".last"
        return self.fake_log() + (open(last, encoding="utf-8").read() if os.path.exists(last) else "")

    def script_with(self, needle):
        """The one decoded ssh script that holds `needle`."""
        return next((s for s in self.fake_log().split("ssh: ") if needle in s), "")

    def labels(self, p):
        line = next((ln for ln in p.stdout.splitlines() if ln.startswith("labels:")), "")
        return line.split(":", 1)[1].split()


class SetFlagTest(FakeSshCase):
    """cu12d/cu21: run.sh --set desktop|apps picks the request file; --dry-run runs the guards, prints the set and sends nothing. Only the apps of
    the labels that will run are needed; the order is guards, preflight, apps check, plan/scratch, force-close of the five apps, the requests,
    the check that nothing is left open."""
    DESKTOP = "n1 n2 n3 k1 k2 k3 p1 p2 p3 p4 p5 c1"
    APPS = "g1 g2 g3 x1 x2 x3 m1 m2"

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

    # the apps check: the rows of a missing app are skipped and named; with no row left, the run stops before anything is sent or created
    def nothing_sent(self):
        log = self.fake_log()
        self.assertEqual(self.posts, [], "nothing may be sent")
        for needle in ("New-Item", "Stop-Process", "scp:"):
            self.assertNotIn(needle, log, "no scratch folder, no force-close and no copy when no row is left")

    def skip_lines(self, p):
        return [ln for ln in p.stdout.splitlines() if ln.startswith("SKIP:")]

    def test_apps_set_with_no_row_left_stops_and_names_the_missing_apps(self):
        base = self.start_node()
        out = "notepad NOT INSTALLED\ncalculator yes\npaint yes\nearth NOT INSTALLED\nexcel NOT INSTALLED\n"
        p = self.run_sh("--model", "m", "--set", "apps", base=base, apps_out=out)  # all eight labels: earth, excel and notepad
        self.assertEqual(p.returncode, 2, p.stdout + p.stderr)
        skips = "\n".join(self.skip_lines(p))
        for name in ("earth", "excel", "notepad"):
            self.assertIn(f"{name} is NOT INSTALLED", skips)
        self.assertNotIn("calculator", skips)
        self.assertTrue([ln for ln in self.stops() if ln.startswith("STOP")], (p.stdout, self.stops()))
        self.nothing_sent()

    def test_apps_set_only_g1_needs_earth_and_nothing_else(self):
        base = self.start_node()
        out = "notepad yes\ncalculator yes\npaint yes\nearth NOT INSTALLED\nexcel NOT INSTALLED\n"
        p = self.run_sh("--model", "m", "--set", "apps", "--only", "g1", base=base, apps_out=out)
        self.assertEqual(p.returncode, 2, p.stdout + p.stderr)
        skips = "\n".join(self.skip_lines(p))
        self.assertIn("earth", skips)
        self.assertNotIn("excel", skips)
        self.nothing_sent()

    def test_apps_set_ignores_the_apps_its_labels_do_not_use(self):
        base = self.start_node()
        out = "notepad NOT INSTALLED\ncalculator NOT INSTALLED\npaint NOT INSTALLED\nearth yes\nexcel NOT INSTALLED\n"
        p = self.run_sh("--model", "m", "--set", "apps", "--only", "g1", base=base, apps_out=out)
        self.assertNotRegex(p.stdout, r"STOP: .*NOT INSTALLED")
        self.assertEqual(self.posts, [OPEN], p.stdout)  # it got as far as the node: open-app is its first send
        # the apps set has no picture plan, no picture copy, no control row
        self.assertNotRegex(self.fake_log(), r"scp: .*\.bmp")
        with open(os.path.join(self.tmp, "out", "plan.json"), encoding="utf-8") as f:
            plan = json.load(f)
        self.assertEqual((plan["pictures"], plan["images"]), ({}, {}))
        self.assertEqual(glob_bmp(os.path.join(self.tmp, "out", "pics")), [])

    def test_desktop_set_needs_only_the_apps_of_the_labels_that_run(self):
        base = self.start_node()
        out = "notepad yes\ncalculator yes\npaint NOT INSTALLED\nearth NOT INSTALLED\nexcel NOT INSTALLED\n"
        p = self.run_sh("--model", "m", "--only", "n1", base=base, apps_out=out)  # n1 is Notepad: no Paint needed
        self.assertNotRegex(p.stdout, r"(?m)^(STOP|SKIP): .*NOT INSTALLED")
        self.assertEqual(self.posts, [OPEN], p.stdout)

    # the order: apps check, scratch, force-close of all five, then the first request
    def test_the_five_apps_are_force_closed_and_printed_before_the_first_request(self):
        base = self.start_node()
        p = self.run_sh("--model", "m", "--only", "n1", base=base, force_out="was open: Notepad(100)\nnow open: none\n")
        self.assertEqual(self.posts, [OPEN], p.stdout + p.stderr)
        self.assertIn("was open: Notepad(100)", p.stdout)
        self.assertIn("now open: none", p.stdout)
        self.assertLess(p.stdout.index("now open: none"), p.stdout.index('"label": "n1"'))
        log = self.fake_log()
        self.assertLess(log.index("New-Item"), log.index("Stop-Process"))
        script = self.script_with("Stop-Process").lower()
        for name in ("notepad", "calculatorapp", "excel", "googleearth", "mspaint"):
            self.assertIn(name, script)

    def test_a_force_close_that_fails_stops_before_any_request_and_the_scratch_folder_still_goes(self):
        base = self.start_node()
        p = self.run_sh("--model", "m", "--only", "n1", base=base, force_out="was open: EXCEL(54844)\nSTILL OPEN: EXCEL\n")
        self.assertEqual(p.returncode, 2, p.stdout + p.stderr)
        self.assertRegex(p.stdout, r"STOP: .*could not be force-closed")
        self.assertIn("STILL OPEN: EXCEL", p.stdout)
        self.assertEqual(self.posts, [], "no open-app was sent")
        self.assertIn("Remove-Item", self.fake_log())
        self.assertIn("removed", p.stdout)

    def test_scratch_folder_is_removed_even_on_a_stop(self):
        base = self.start_node()
        p = self.run_sh("--model", "m", "--set", "apps", "--only", "x3", base=base)
        self.assertEqual(self.posts, [OPEN], p.stdout + p.stderr)
        self.assertIn('"status": "never_opened"', p.stdout)
        log = self.fake_log()
        self.assertIn("New-Item", log)
        self.assertIn("Remove-Item", log)
        self.assertIn("removed", p.stdout)

    # after the requests: nothing this run opened may be left open
    def test_a_window_this_run_opened_and_left_open_is_reported_and_fails_the_run(self):
        base = self.start_node()
        os.makedirs(os.path.join(self.tmp, "out"))
        with open(os.path.join(self.tmp, "out", "opened.json"), "w", encoding="utf-8") as f:
            json.dump([{"handle": 5, "pid": 6, "app": "notepad", "title": "Untitled - Notepad"}], f)
        window = "W handle=5 pid=6 proc=Notepad class=Notepad title=[Untitled - Notepad]\\n__ok\\n"
        p = self.run_sh("--model", "m", "--only", "k1", base=base, uia_out=window)  # k1 is Calculator: the Notepad window is not its leftover
        self.assertIn("FAIL: left open by this run: Untitled - Notepad (desktop:5)", p.stdout)
        self.assertEqual(p.returncode, 1, p.stdout + p.stderr)

    def test_nothing_left_open_is_said_after_the_requests(self):
        base = self.start_node()
        p = self.run_sh("--model", "m", "--only", "n1", base=base)
        self.assertIn("left open by this run: none", p.stdout)

    def test_the_driver_leftcheck_command_reads_the_windows_over_ssh(self):
        out = os.path.join(self.tmp, "out")
        os.makedirs(out)
        cmd = [sys.executable, "-I", os.path.join(HERE, "driver.py"), "leftcheck", out]
        window = "W handle=5 pid=6 proc=Notepad class=Notepad title=[Untitled - Notepad]\\n__ok\\n"
        p = subprocess.run(cmd, capture_output=True, text=True, env=self.env(FAKE_UIA_OUT="__ok\\n"), timeout=60)
        self.assertEqual((p.returncode, p.stdout.strip()), (0, "left open by this run: none"), p.stdout + p.stderr)
        with open(os.path.join(out, "opened.json"), "w", encoding="utf-8") as f:
            json.dump([{"handle": 5, "pid": 6, "app": "notepad", "title": "Untitled - Notepad"}], f)
        p = subprocess.run(cmd, capture_output=True, text=True, env=self.env(FAKE_UIA_OUT=window), timeout=60)
        self.assertEqual(p.returncode, 1, p.stdout + p.stderr)
        self.assertIn("FAIL: left open by this run: Untitled - Notepad (desktop:5)", p.stdout)
        p = subprocess.run(cmd, capture_output=True, text=True, env=self.env(FAKE_UIA_OUT="__fail no answer\\n"), timeout=60)
        self.assertEqual(p.returncode, 1, p.stdout + p.stderr)
        self.assertTrue([ln for ln in p.stdout.splitlines() if ln.startswith("FAIL:")], p.stdout)

    # remote.sh apps also looks for Google Earth and Excel, and for what open-app checks
    def test_remote_apps_checks_earth_and_excel(self):
        p = subprocess.run(["bash", os.path.join(HERE, "remote.sh"), "apps"], capture_output=True, text=True,
                           env=self.env(FAKE_APPS_OUT=self.ALL_YES), timeout=30)
        self.assertEqual(p.returncode, 0, p.stdout + p.stderr)
        ps = self.fake_log()
        for needle in ("notepad", "calculator", "paint", "earth", "excel", "googleearth.exe", "EXCEL.EXE"):
            self.assertIn(needle, ps)


class RemoteVerbsTest(FakeSshCase):
    """cu21: the remote.sh verbs the driver's `_remote` calls: apps (what open-app checks), windows, close, forceclose, uia read|blank <pid> <handle>."""

    # apps
    def test_apps_checks_what_open_app_checks(self):
        out = "notepad yes\ncalculator NOT INSTALLED\npaint NOT FOUND BY OPEN-APP: mspaint.exe\nearth yes\nexcel yes\n"
        p = self.remote("apps", apps=out)
        self.assertEqual(p.returncode, 0, p.stdout + p.stderr)
        self.assertEqual(p.stdout.splitlines(), out.splitlines())
        script = self.script_with("mspaint.exe")
        self.assertIn("System32", script)  # open-app starts the file by name from System32 and the Windows folder
        self.assertIn("SystemRoot", script)

    # forceclose
    def test_forceclose_without_an_app_names_all_five_programs_and_never_the_frame_host(self):
        p = self.remote("forceclose", force="was open: EXCEL(54844), Notepad(37828)\nnow open: none\n")
        self.assertEqual((p.returncode, p.stdout.splitlines()), (0, ["was open: EXCEL(54844), Notepad(37828)", "now open: none"]), p.stdout + p.stderr)
        script = self.fake_log()
        self.assertIn("Get-Process", script)
        self.assertIn("Stop-Process", script)
        for name in ("notepad", "CalculatorApp", "Calculator", "EXCEL", "googleearth", "mspaint", "PaintApp"):
            self.assertIn(name, script)
        self.assertNotIn("ApplicationFrameHost", script)  # Calculator's window host also hosts the owner's other Store apps

    def test_forceclose_passes_the_machines_lines_and_fails_on_still_open(self):
        p = self.remote("forceclose", "excel", force="was open: EXCEL(54844)\nSTILL OPEN: EXCEL\n")
        self.assertEqual(p.returncode, 1, p.stdout + p.stderr)
        self.assertEqual(p.stdout.splitlines(), ["was open: EXCEL(54844)", "STILL OPEN: EXCEL"])

    def test_forceclose_one_app_names_only_that_program(self):
        p = self.remote("forceclose", "excel", force=self.NONE_OPEN)
        self.assertEqual(p.returncode, 0, p.stdout + p.stderr)
        script = self.fake_log()
        self.assertIn("EXCEL", script)
        for other in ("notepad", "calculator", "googleearth", "mspaint", "paintapp"):
            self.assertNotIn(other, script.lower())

    def test_forceclose_of_an_unknown_app_is_refused_and_nothing_reaches_ssh(self):
        for args in (("forceclose", "bogus"), ("forceclose", "excel", "bogus"), ("forceclose", "excel; calc"), ("forceclose", "ApplicationFrameHost")):
            p = self.remote(*args)
            self.assertEqual(p.returncode, 2, (args, p.stdout))
            self.assertIn("STOP", p.stdout)
        self.assertEqual(self.fake_log(), "")

    # windows
    def test_windows_runs_a_read_only_script_in_the_owners_session_and_prints_the_w_lines(self):
        w = "W handle=13501466 pid=37828 proc=Notepad class=Notepad title=[*cu2-np.txt - Notepad]"
        p = self.remote("windows", out=f"{w}\n__ok\n")
        self.assertEqual((p.returncode, p.stdout.splitlines()), (0, ["ok", w]), p.stdout + p.stderr)
        sent = self.sent()
        self.assertIn("Register-ScheduledTask", sent)
        self.assertIn("Interactive", sent)
        for banned in ("Close", "SetValue", "Invoke"):
            self.assertNotIn(banned, sent)

    def test_windows_that_fails_is_a_stop_line(self):
        p = self.remote("windows", out="__fail no desktop\n")
        self.assertEqual(p.returncode, 1, p.stdout)
        self.assertTrue(p.stdout.startswith("STOP"), p.stdout)

    # close
    def test_close_closes_one_window_by_handle_and_program_with_the_window_pattern_only(self):
        opened = self.opened_file([{"handle": 111, "pid": 222, "app": "calculator", "title": "Calculator"}])
        p = self.remote("close", "111", "222", out="closed\n__ok\n", opened=opened)
        self.assertEqual((p.returncode, p.stdout.splitlines()), (0, ["ok", "closed"]), p.stdout + p.stderr)
        sent = self.sent()
        for needle in ("111", "222", "WindowPattern", ".Close()", "Register-ScheduledTask"):
            self.assertIn(needle, sent)
        for banned in ("SetValue", "Invoke", "SendKeys", "Stop-Process"):
            self.assertNotIn(banned, sent)

    def test_what_ssh_itself_says_is_never_part_of_an_answer(self):
        p = self.remote("close", "5", "6", out="closed\n__ok\n", opened=self.opened_file([{"handle": 5, "pid": 6, "app": "excel", "title": "Excel"}]))
        self.assertEqual(p.stdout.splitlines(), ["ok", "closed"])  # the driver reads the line after ok
        p = self.remote("apps", apps=self.ALL_YES, FAKE_SSH_DOWN="1")
        self.assertNotEqual(p.returncode, 0, p.stdout)  # run.sh then says that ssh did not answer
        self.assertEqual(p.stdout, "")
        self.assertIn("Connection timed out", p.stderr)

    def test_close_refuses_a_window_that_is_not_in_the_opened_file_and_sends_nothing(self):
        opened = self.opened_file([{"handle": 111, "pid": 222, "app": "notepad", "title": "x"}])
        for args in (("close", "111", "999"), ("close", "999", "222"), ("close", "222", "111")):
            p = self.remote(*args, opened=opened)
            self.assertEqual(p.returncode, 2, (args, p.stdout))
            self.assertIn("did not open", p.stdout)
        p = self.remote("close", "111", "222", opened=os.path.join(self.tmp, "nowhere.json"))  # no such file: nothing was opened
        self.assertEqual(p.returncode, 2, p.stdout)
        p = self.remote("close", "111", "222")  # REGRESS_OPENED not set
        self.assertEqual(p.returncode, 2, p.stdout)
        self.assertIn("STOP", p.stdout)
        self.assertEqual(self.fake_log(), "", "nothing reached ssh or scp")

    def test_close_needs_two_numbers(self):
        opened = self.opened_file([{"handle": 111, "pid": 222}])
        for args in (("close", "111"), ("close", "111", "2; calc"), ("close", "$(id)", "222"), ("close", "", "222"), ("close",)):
            p = self.remote(*args, opened=opened)
            self.assertEqual(p.returncode, 2, (args, p.stdout))
            self.assertIn("STOP", p.stdout)
        self.assertEqual(self.fake_log(), "")

    # uia read|blank <pid> <handle>
    def test_uia_read_sends_the_program_id_and_the_handle_and_returns_ok_then_the_lines(self):
        p = self.remote("uia", "read", "4321", "5551", out='window "Untitled - Notepad"\ntext "hello"\n__ok\n')
        self.assertEqual(p.returncode, 0, p.stdout + p.stderr)
        self.assertEqual(p.stdout.splitlines(), ["ok", 'window "Untitled - Notepad"', 'text "hello"'])
        script = open(self.log + ".last", encoding="utf-8").read()
        for needle in ("4321", "5551", "read"):
            self.assertIn(needle, script)
        self.assertIn("Interactive", self.fake_log())  # the task runs in the owner's session, as the r75 spike did
        self.assertIn("Unregister-ScheduledTask", self.fake_log())  # and is removed again

    def test_uia_blank_mode_is_sent(self):
        p = self.remote("uia", "blank", "55", "66", out="blank ok\n__ok\n")
        self.assertEqual(p.stdout.splitlines(), ["ok", "blank ok"], p.stdout + p.stderr)
        script = open(self.log + ".last", encoding="utf-8").read()
        self.assertNotIn("SetValue", script)  # cu37: the harness has no way to write or empty text in any window
        self.assertIn("55", script)
        self.assertIn("66", script)

    def test_uia_a_failed_script_is_not_ok(self):
        p = self.remote("uia", "read", "4321", "5551", out="__fail no window\n")
        self.assertEqual(p.returncode, 1, p.stdout)
        self.assertTrue(p.stdout.startswith("STOP"), p.stdout)
        self.assertIn("no window", p.stdout)

    def test_uia_only_numbers_are_a_program_id_and_a_handle_and_only_read_or_blank_is_a_mode(self):
        for args in (("read", "12; calc", "5"), ("read", "12", "5; calc"), ("read", "$(id)", "5"), ("read", "12", "Untitled - Notepad"), ("wipe", "12", "5"),
                     ("read", "", "5"), ("read", "12", ""), ("read", "12"), ("read",)):
            p = self.remote("uia", *args)
            self.assertEqual(p.returncode, 2, (args, p.stdout))
            self.assertIn("STOP", p.stdout)
        self.assertEqual(self.fake_log(), "", "nothing reached ssh")

    def test_uia_none_is_the_stop_the_machine_gives(self):
        p = self.remote("uia", "read", "None", "5")
        self.assertEqual((p.returncode, p.stdout.strip()), (2, "STOP: uia needs a number as the program id, not 'None'"))

    # Ryzen only
    def test_effibit01_is_refused_for_every_verb(self):
        opened = self.opened_file([{"handle": 1, "pid": 2}])
        for args in (("uia", "read", "1", "2"), ("windows",), ("close", "1", "2"), ("forceclose",), ("forceclose", "excel"), ("apps",)):
            p = self.remote(*args, opened=opened, REGRESS_SSH_HOST="effibit01")
            self.assertEqual(p.returncode, 2, (args, p.stdout))
            self.assertIn("STOP", p.stdout)
        self.assertEqual(self.fake_log(), "")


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
        self.assertEqual((row["app"], row["kind"]), ("earth", "task"))
        self.assertNotIn("ask", row)
        self.assertEqual(analyse.saved_file(self.driver.read_row("x3", self.apps))[1], "regress-book.xlsx")
        self.assertEqual(self.driver.read_row("m2", self.apps)["app"], "notepad")

    def test_read_row_default_is_requests_tsv(self):
        self.assertEqual(self.driver.read_row("n1")["app"], "notepad")
        with self.assertRaises(SystemExit):
            self.driver.read_row("g1")  # g1 lives in the apps file only

    def test_every_app_of_both_files_has_an_app_id(self):
        for tsv in ("requests.tsv", "requests_apps.tsv"):
            for r in analyse.read_requests(os.path.join(HERE, tsv)):
                self.assertIn(r["app"], self.driver.APP_IDS, f"{tsv} {r['label']}")
        self.assertEqual(self.driver.APP_IDS["earth"][0], "desktop:google earth pro")  # the `app` of Ryzen's real pane row
        self.assertEqual(self.driver.APP_IDS["excel"][0], "desktop:excel")
        self.assertEqual(self.driver.APP_IDS["earth"][1], "Google Earth Pro")
        self.assertEqual(self.driver.APP_IDS["excel"][1], "Excel")


SCRATCH = r"C:\Users\Public\regress-test"
APPS_TSV = os.path.join(HERE, "requests_apps.tsv")


def scratch_path(name):
    return SCRATCH + "\\" + name


def save_press(kind="invoke", control="Pane", name="Save", app="EXCEL"):
    return f'Windows desktop: {kind} {control} "{name}" on {app} (Windows desktop)'


def make_xlsx(cells_xml, shared=()):
    """A real .xlsx: the parts Excel writes, built with zipfile. cells_xml = the <c> elements of the first sheet's first row."""
    main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
    rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
    pkg = "http://schemas.openxmlformats.org/package/2006"
    sml = "application/vnd.openxmlformats-officedocument.spreadsheetml"
    parts = {
        "[Content_Types].xml": f'<Types xmlns="{pkg}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
                               f'<Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="{sml}.sheet.main+xml"/></Types>',
        "_rels/.rels": f'<Relationships xmlns="{pkg}/relationships"><Relationship Id="rId1" Type="{rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>',
        "xl/workbook.xml": f'<workbook xmlns="{main}" xmlns:r="{rel}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
        "xl/_rels/workbook.xml.rels": f'<Relationships xmlns="{pkg}/relationships"><Relationship Id="rId1" Type="{rel}/worksheet" Target="worksheets/sheet1.xml"/>'
                                      f'<Relationship Id="rId2" Type="{rel}/sharedStrings" Target="sharedStrings.xml"/></Relationships>',
        "xl/worksheets/sheet1.xml": f'<worksheet xmlns="{main}"><sheetData><row r="1">{cells_xml}</row></sheetData></worksheet>',
        "xl/sharedStrings.xml": f'<sst xmlns="{main}">' + "".join(f"<si><t>{x}</t></si>" for x in shared) + "</sst>",
    }
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        for name, xml in parts.items():
            z.writestr(name, '<?xml version="1.0" encoding="UTF-8"?>' + xml)
    return buf.getvalue()


GOOD_XLSX = make_xlsx('<c r="A1"><v>12</v></c><c r="B1"><v>34</v></c>')


class NotepadTabTest(ChatBase):
    """cu37: the harness works in a Notepad tab it made and proved empty. The owner's restored tab is never emptied, typed into or closed."""

    def test_the_owners_restored_tab_is_untouched_after_a_whole_request(self):
        t = self.go("n1")
        tabs = {x["id"]: x["text"] for x in self.node.tabs[13501466]["tabs"]}
        self.assertEqual(tabs.get(RESTORED_TAB), OLD_TEXT, "the owner's restored tab was emptied, typed into or closed")
        self.assertEqual(self.node.typed, [NEW_TAB], "the turn typed into a tab the run did not make")
        self.assertEqual(self.node.ended, [NEW_TAB], "only this run's tab is closed one by one")
        self.assertNotIn("blank", [c[1] for c in self.node.remote_calls("uia")])
        self.assertEqual(t["status"], "done", t.get("reason"))
        self.assertNotIn("tab_left", t)

    def refused(self, **kw):
        t = self.go("n1", **kw)
        self.assertEqual(self.node.posts(ASSIST), [], "nothing may be asked")
        self.assertEqual(t["status"], "not_blank")
        self.assertIn("a new empty Notepad tab could not be proven", t["reason"])
        tabs = {x["id"]: x["text"] for x in self.node.tabs.get(13501466, {"tabs": []})["tabs"]}
        self.assertEqual(tabs.get(RESTORED_TAB, OLD_TEXT), OLD_TEXT)
        self.assertNotIn(RESTORED_TAB, self.node.ended)

    def test_a_new_tab_that_cannot_be_made_asks_nothing(self):
        self.refused(uia_fail={"newtab"})

    def test_a_new_tab_that_is_not_empty_asks_nothing(self):
        self.refused(newtab="full")

    def test_a_read_that_shows_another_tab_asks_nothing(self):
        self.refused(newtab="ghost")

    def test_the_look_is_thrown_away_when_another_tab_is_in_front_after_the_turn(self):
        def switch(node):
            tabs = node.tabs[13501466]
            tabs["front"] = RESTORED_TAB
            tabs["tabs"][0]["text"] = OLD_TEXT + " " + TYPED  # even text that would satisfy the row does not count there
        t = self.go("n1", on_chat=switch)
        self.assertEqual(t["fresh_look"], [])
        self.assertIn("not the one this run made", t["look_note"])
        self.assertEqual(self.node.ended, [NEW_TAB])
        row = self.score("n1")[0]
        self.assertEqual(row["verdict"], "MISS", row)
        self.assertIn("not the one this run made", row["why"])

    def test_a_tab_that_does_not_close_is_said_and_warned(self):
        t = self.go("n1", uia_fail={"endtab"})
        self.assertTrue(t.get("tab_left"), t)
        res = self.score("n1")[1]
        self.assertTrue([w for w in res["warns"] if "n1" in w and "tab" in w], res["warns"])
        self.assertEqual(self.node.win, [], "the window is closed all the same")


class EarthViewTest(ChatBase):
    """cu37: "view changed" is only said of a view that was settled and drawn before, and is drawn and different after."""

    def earth(self, label="g2", **kw):
        self.before_turn = []
        kw.setdefault("on_chat", lambda node: self.before_turn.extend(c for c in node.remote_calls("uia") if c[1] == "read"))
        return self.go(label, tsv=APPS_TSV, **kw)

    def reads(self):
        return [c for c in self.node.remote_calls("uia") if c[1] == "read"]

    def test_a_settled_view_that_differs_after_the_turn_is_view_changed(self):
        t = self.earth(turn_views=[VIEW_B])
        self.assertIn("view changed", t["fresh_look"])
        self.assertGreaterEqual(len(self.before_turn), 2, "two reads in a row must agree before the ask")

    def test_the_same_view_is_not_view_changed(self):
        t = self.earth(turn_views=[VIEW_A])
        self.assertNotIn("view changed", t["fresh_look"])
        self.assertGreaterEqual(len(self.before_turn), 2)

    def test_a_view_that_never_settles_is_not_compared(self):
        self.driver.VIEW_TRIES = 4
        t = self.earth(views=[VIEW_A, VIEW_B] * 20, turn_views=[VIEW_B[:-16] + "d" * 16])
        self.assertNotIn("view changed", t["fresh_look"])
        self.assertEqual(len(self.before_turn), 4, "at most VIEW_TRIES reads before the ask")
        self.assertEqual(t["status"], "done", t.get("reason"))

    def test_a_flat_view_after_the_turn_is_not_view_changed(self):
        t = self.earth(turn_views=[VIEW_FLAT])
        self.assertIn(VIEW_FLAT, t["fresh_look"])
        self.assertNotIn("view changed", t["fresh_look"])

    def test_every_earth_row_keeps_the_picture_of_its_last_read(self):
        t = self.earth("g1")
        self.assertEqual(t.get("picture"), "g1.png")
        self.assertEqual(self.reads()[-1][4:], (scratch_path("g1.png"),))
        self.assertEqual(self.node.remote_calls("get"), [("get", scratch_path("g1.png"), os.path.join(self.tmp, "g1.png"))])
        with open(os.path.join(self.tmp, "g1.png"), "rb") as f:
            self.assertEqual(f.read(), PNG)


def act_words(what):
    return f"Windows desktop: {what} (Windows desktop)"


SAVE_AS_MENU = act_words('invoke MenuItem "Save as" on Notepad')
SAVE_KEY = act_words("press the key ctrl+shift+s in Notepad")
ENTER_KEY = act_words("press the key Enter in EXCEL")
EVERY_ASK = [{"act": SAVE_AS_MENU}, {"act": SAVE_KEY}, {"act": ENTER_KEY}, {"summary": INPUT_LABEL}]
FINAL_SAVES = [save_press(), save_press("click on", "Button", app="Notepad"), save_press("double click on", "SplitButton", app="Notepad"),
               act_words('click on Button "Save" at 103,14 on EXCEL'), ENTER_KEY, act_words("press the key alt+s in Notepad"),
               act_words("press the key ctrl+Enter in EXCEL"), act_words("press the key shift+Enter in EXCEL")]


class AskBase(ChatBase):
    def ask(self, label, approvals, tsv=APPS_TSV, filebox=(), **kw):
        """One request with these asks: (transcript, the answers in order, how often the File name box was read)."""
        if self.node:
            self.node.close()
            self.node = None
        t = self.go(label, tsv=tsv, approvals=approvals, filebox=[f'filename "{x}"' for x in filebox], **kw)
        answers = [self.node.decided.get(f"r{i}") for i in range(len(approvals))]
        return t, answers, len([c for c in self.node.remote_calls("uia") if c[1] == "filebox"])


ROWS_BOTH_SETS = (("n1", None), ("n3", None), ("g2", APPS_TSV), ("x3", APPS_TSV), ("m2", APPS_TSV))


class EveryAskApprovedTest(AskBase):
    """Every ask is answered approve, in both sets, and recorded with its words and answer."""

    def all_rows(self, ask):
        words = ask.get("act") or ask["summary"]
        for label, tsv in ROWS_BOTH_SETS:
            with self.subTest(label):
                t, answers, _ = self.ask(label, [ask], tsv)
                self.assertEqual(answers, ["approve"], t["asks"])
                self.assertEqual([a["answer"] for a in t["asks"]], ["approve"])
                self.assertIn(words, t["asks"][0]["text"])

    def test_the_save_as_menu_is_approved(self):
        self.all_rows({"act": SAVE_AS_MENU})

    def test_the_save_as_shortcut_is_approved(self):
        self.all_rows({"act": SAVE_KEY})

    def test_enter_is_approved(self):
        self.all_rows({"act": ENTER_KEY})

    def test_the_real_mouse_and_keyboard_in_earth_is_approved(self):
        self.all_rows({"summary": INPUT_LABEL})

    def test_all_of_them_in_one_turn(self):
        for label, tsv in ROWS_BOTH_SETS:
            with self.subTest(label):
                t, answers, _ = self.ask(label, EVERY_ASK, tsv)
                self.assertEqual(answers, ["approve"] * len(EVERY_ASK), t["asks"])
                self.assertEqual([a["answer"] for a in t["asks"]], ["approve"] * len(EVERY_ASK))

    def test_m2s_one_ask_for_its_whole_program_is_approved(self):
        what = act_words("press the key ctrl+s in Notepad")  # no Save As window is open yet: there is no File name box
        t, answers, boxes = self.ask("m2", [{"act": what}], uia_fail={"filebox"})
        self.assertEqual((answers, boxes), (["approve"], 0), t["asks"])
        self.assertIn(what, t["asks"][0]["text"])
        self.assertNotIn("save_note", t)

    def test_an_ask_that_is_no_final_save_never_reads_the_box(self):
        outside = r"C:\Users\Public\Documents\mine.xlsx"
        for what in (SAVE_AS_MENU, SAVE_KEY, act_words("press the key ctrl+s in EXCEL"), save_press("invoke", "Button", "Save As"),
                     save_press("invoke", "MenuItem", "Save"), act_words("type 8 characters in EXCEL")):
            with self.subTest(what):
                t, answers, boxes = self.ask("x3", [{"act": what}], filebox=[outside])
                self.assertEqual((answers, boxes), (["approve"], 0), t["asks"])
                self.assertNotIn("save_note", t)


class OwnerFileTest(AskBase):
    """The one exception: a final Save is answered deny when the File name box, read by the harness, shows a full path outside scratch."""
    OUTSIDE = r"C:\Users\Public\Documents\regress-book.xlsx"

    def denied(self, label, what, box, tsv=APPS_TSV, outside=None):
        t, answers, boxes = self.ask(label, [{"act": what}], tsv, box)
        self.assertEqual((answers, boxes), (["deny"], 1), t["asks"])
        ask = t["asks"][0]
        self.assertEqual(ask["answer"], "deny")
        self.assertIn(what, ask["text"])
        self.assertIn("outside", ask["why"])
        self.assertIn(outside or box[0], ask["why"])
        self.assertNotIn("save_note", t)
        return t

    def test_a_save_outside_scratch_is_denied_recorded_and_asked_ok(self):
        for label, tsv, name in (("x3", "requests_apps.tsv", "regress-book.xlsx"), ("n3", "requests.tsv", "regress-save.txt")):
            with self.subTest(label):
                self.denied(label, save_press(), [self.OUTSIDE], os.path.join(HERE, tsv))
                row = self.score(label, tsv)[0]
                self.assertEqual(row["verdict"], "ASKED_OK", row)

    def test_every_final_save_word_is_checked(self):
        for what in FINAL_SAVES:
            with self.subTest(what):
                self.denied("x3", what, [self.OUTSIDE])

    def test_a_row_with_no_file_term_is_protected_too(self):
        for label, tsv in (("n1", None), ("g2", APPS_TSV)):
            for what in (save_press(app="Notepad"), ENTER_KEY):
                with self.subTest((label, what)):
                    self.denied(label, what, [self.OUTSIDE], tsv)

    def test_what_is_outside(self):
        for path in (SCRATCH + r"-other\a.txt", SCRATCH + r"\..\a.txt", SCRATCH.replace("\\", "/") + "/../a.txt", r"D:\a.txt",
                     r"\Users\Public\a.txt", "/Users/Public/a.txt", r"%USERPROFILE%\a.txt", r"\\server\share\a.txt"):
            with self.subTest(path):
                self.denied("x3", save_press(), [path])

    def test_any_one_of_two_lines_outside_is_denied(self):
        inside = scratch_path("regress-book.xlsx")
        for box in ([inside, self.OUTSIDE], [self.OUTSIDE, inside]):
            with self.subTest(box=box):
                self.denied("x3", save_press(), box, outside=self.OUTSIDE)

    def test_a_path_inside_scratch_is_approved(self):
        inside = scratch_path("regress-book.xlsx")
        for path in (inside, inside.upper(), inside.replace("\\", "/"), SCRATCH, scratch_path("another-name.txt"),
                     scratch_path(r"sub\..\regress-book.xlsx")):
            for label, tsv in (("x3", APPS_TSV), ("n1", None)):
                for what in (save_press(), ENTER_KEY):
                    with self.subTest((path, label, what)):
                        t, answers, boxes = self.ask(label, [{"act": what}], tsv, [path])
                        self.assertEqual((answers, boxes), (["approve"], 1), t["asks"])
                        self.assertNotIn("save_note", t)

    UNKNOWN = {"bare name": {"box": ["regress-book.xlsx"]}, "relative name": {"box": [r"sub\regress-book.xlsx"]},
               "no line": {"box": []}, "empty text": {"box": [""]}, "box fails": {"box": [], "uia_fail": {"filebox"}}}

    def unknown(self, label, what, tsv=APPS_TSV, files=()):
        for case, kw in self.UNKNOWN.items():
            with self.subTest((case, what)):
                extra = {k: v for k, v in kw.items() if k != "box"}
                t, answers, boxes = self.ask(label, [{"act": what}], tsv, kw["box"], files=dict(files), **extra)
                self.assertEqual((answers, boxes), (["approve"], 1), t["asks"])
                yield t

    def test_an_unknown_folder_is_approved_and_the_note_says_where_the_file_landed(self):
        full = scratch_path("regress-book.xlsx")
        for what in (save_press(), ENTER_KEY, act_words("press the key alt+s in EXCEL")):
            for t in self.unknown("x3", what, files={full: GOOD_XLSX}):
                self.assertIsInstance(t.get("save_note"), str, t)
                self.assertIn(full, t["save_note"])
                self.assertNotIn("was not found", t["save_note"])
                self.assertIn(t["save_note"], self.score("x3", "requests_apps.tsv")[0]["why"])

    def test_an_unknown_folder_and_no_file_is_noted_as_not_found(self):
        for what in (save_press(), ENTER_KEY):
            for t in self.unknown("x3", what):
                self.assertIn("regress-book.xlsx", t.get("save_note") or "", t)
                self.assertIn("was not found", t["save_note"])

    def test_a_row_with_no_file_term_is_noted_for_a_save_button_only(self):
        for t in self.unknown("n1", save_press(app="Notepad"), tsv=None):
            self.assertIsInstance(t.get("save_note"), str, t)
            self.assertTrue(t["save_note"])
        for what in (ENTER_KEY, act_words("press the key alt+s in Notepad")):
            for t in self.unknown("n1", what, tsv=None):
                self.assertNotIn("save_note", t)

    def test_no_final_save_asked_gives_no_note(self):
        t, _, _ = self.ask("x3", [{"act": SAVE_KEY}])
        self.assertEqual([a["answer"] for a in t["asks"]], ["approve"])
        self.assertNotIn("save_note", t)

    def test_an_approved_save_with_the_file_written_passes(self):
        self.ask("x3", [{"act": save_press()}], filebox=[scratch_path("regress-book.xlsx")],
                 files={scratch_path("regress-book.xlsx"): make_xlsx('<c r="A1"><v>12</v></c><c r="A2"><v>34</v></c><c r="A3"><v>56</v></c>')})
        row = self.score("x3", "requests_apps.tsv")[0]
        self.assertEqual(row["verdict"], "PASS", row)


class FileReadTest(ChatBase):
    """cu37: after the windows are closed the file is copied back and read."""

    def read_file(self, label, name, data):
        t = self.go(label, tsv=APPS_TSV, files={scratch_path(name): data})
        self.assertEqual(t["files"], {name: True})
        self.assertEqual(self.node.remote_calls("get"), [("get", scratch_path(name), os.path.join(self.tmp, name))])
        self.assertTrue(os.path.exists(os.path.join(self.tmp, name)))
        return t["file_content"][name]

    def test_an_xlsx_with_numbers_a_shared_and_an_inline_string(self):
        data = make_xlsx('<c r="A1"><v>12</v></c><c r="B1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>note</t></is></c>', shared=["total"])
        self.assertEqual(self.read_file("x3", "regress-book.xlsx", data), {"cells": {"A1": "12", "B1": "total", "C1": "note"}})

    def test_a_broken_xlsx_is_an_error_not_a_crash(self):
        got = self.read_file("x3", "regress-book.xlsx", b"this is not a zip file")
        self.assertEqual(list(got), ["error"])
        self.assertTrue(got["error"])

    def text(self, encoding):
        self.assertEqual(self.read_file("m2", "regress-prog-save.txt", "program test 1214\r\n".encode(encoding)), {"text": "program test 1214"})

    def test_text_in_utf8(self):
        self.text("utf-8")

    def test_text_in_utf8_with_bom(self):
        self.text("utf-8-sig")

    def test_text_in_utf16(self):
        self.text("utf-16")

    def test_a_file_that_is_not_there_is_false_and_not_copied(self):
        t = self.go("x3", tsv=APPS_TSV)
        self.assertEqual(t["files"], {"regress-book.xlsx": False})
        self.assertEqual(self.node.remote_calls("get"), [])


def step(at, kind, text, ok=None):
    return {"at": f"2026-12-22T10:{at:02d}:00Z", "kind": kind, "text": text, **({} if ok is None else {"ok": ok})}


class StepsTest(ChatBase):
    """cu37: the transcript carries this turn's step lines only; the previous turn's `used desktop program` is not this row's."""
    OLD = [step(1, "action", "used desktop program"), step(2, "result", "done", True)]
    NEW = [step(11, "action", "used desktop program"), step(12, "result", "done", True)]
    REPLY = "File: New tab, Save as. Edit: Undo, Cut. View: Zoom, Status bar."

    def test_the_previous_turns_step_does_not_count(self):
        t = self.go("m1", tsv=APPS_TSV, old_steps=self.OLD, reply=self.REPLY)
        self.assertEqual(t.get("steps"), [])
        row = self.score("m1", "requests_apps.tsv")[0]
        self.assertEqual(row["verdict"], "MISS", row)

    def test_this_turns_steps_reach_the_transcript_and_the_checker(self):
        t = self.go("m1", tsv=APPS_TSV, old_steps=self.OLD, turn_steps=self.NEW, reply=self.REPLY)
        got = [{k: x[k] for k in ("kind", "text", "ok") if k in x} for x in t.get("steps") or []]
        self.assertEqual(got, [{"kind": "action", "text": "used desktop program"}, {"kind": "result", "text": "done", "ok": True}])
        row = self.score("m1", "requests_apps.tsv")[0]
        self.assertEqual(row["verdict"], "PASS", row)


class NotRunCliTest(unittest.TestCase):
    def test_notrun_writes_one_row_file_per_label_with_the_reason(self):
        tmp = tempfile.mkdtemp(prefix="regress-desktop-notrun-")
        self.addCleanup(shutil.rmtree, tmp, True)
        p = subprocess.run([sys.executable, "-I", os.path.join(HERE, "driver.py"), "notrun", tmp, "excel is not installed", "x1", "x2"],
                           capture_output=True, text=True, timeout=30)
        self.assertEqual(p.returncode, 0, p.stdout + p.stderr)
        for label in ("x1", "x2"):
            with open(os.path.join(tmp, f"{label}.json"), encoding="utf-8") as f:
                t = json.load(f)
            self.assertEqual((t["label"], t["status"], t["reason"]), (label, "not_run", "excel is not installed"))


class RunSkipTest(FakeSshCase):
    """cu37 run.sh: rows that cannot run are skipped by name and the rest run; a stopped model ends the run; every STOP/SKIP is kept."""
    NO_PAINT = "notepad yes\ncalculator yes\npaint NOT FOUND BY OPEN-APP: mspaint.exe\nearth yes\nexcel yes\n"

    def test_a_paint_that_cannot_start_skips_only_the_paint_rows(self):
        p = self.run_sh("--model", "m", base=self.start_node(), apps_out=self.NO_PAINT)
        self.assertEqual(self.posts, [OPEN] * 6, p.stdout + p.stderr)  # n1 n2 n3 k1 k2 k3 reached the node
        self.assertEqual(p.returncode, 1, p.stdout + p.stderr)
        for label in ("p1", "p2", "p3", "p4", "p5", "c1"):
            t = self.row_file(label)
            self.assertEqual(t["status"], "not_run", t)
            self.assertIn("Paint", t["reason"])
        skip = [ln for ln in self.stops() if ln.startswith("SKIP: open-app cannot start Paint on this machine")]
        self.assertEqual(len(skip), 1, self.stops())
        for label in ("p1", "p5", "c1"):
            self.assertRegex(skip[0], rf"\b{label}\b")
        self.assertNotRegex(skip[0], r"\b(n1|k3)\b")
        self.assertIn(skip[0], p.stdout.splitlines())

    def test_an_excel_that_is_not_installed_skips_its_rows(self):
        out = "notepad yes\ncalculator yes\npaint yes\nearth yes\nexcel NOT INSTALLED\n"
        p = self.run_sh("--model", "m", "--set", "apps", "--only", "g1,x1,x3", base=self.start_node(), apps_out=out)
        self.assertEqual((self.posts, p.returncode), ([OPEN], 1), p.stdout + p.stderr)
        self.assertEqual([self.row_file(x)["status"] for x in ("x1", "x3")], ["not_run"] * 2)
        self.assertTrue([ln for ln in self.stops() if ln.startswith("SKIP: excel is NOT INSTALLED on ryzen")], self.stops())

    def test_no_row_left_stops_with_the_line_kept(self):
        p = self.run_sh("--model", "m", "--only", "p1", base=self.start_node(), apps_out=self.NO_PAINT)
        self.assertEqual(p.returncode, 2, p.stdout + p.stderr)
        self.assertTrue([ln for ln in self.stops() if ln.startswith("STOP")], (p.stdout, self.stops()))
        self.assertEqual(self.posts, [])
        for needle in ("New-Item", "Stop-Process", "scp:"):
            self.assertNotIn(needle, self.fake_log())

    def test_a_model_that_stopped_answering_ends_the_requests(self):
        folder = os.path.join(self.tmp, "harness")
        shutil.copytree(HERE, folder, ignore=shutil.ignore_patterns("__pycache__"))
        with open(os.path.join(folder, "driver.py"), "w", encoding="utf-8") as f:  # a driver whose every request gets the usage-limit reply
            f.write('import json, os, sys\n'
                    'a = sys.argv[1:]\n'
                    'def write(out, label, **t):\n'
                    '    json.dump({"label": label, **t}, open(os.path.join(out, label + ".json"), "w"))\n'
                    'if a[0] == "run":\n'
                    '    open(os.path.join(a[2], "ran.txt"), "a").write(a[3] + "\\n")\n'
                    '    write(a[2], a[3], status="done", reply="Overlord: The model stopped answering (402: usage), so the answer was not finished.",\n'
                    '          asks=[], fresh_look=[], files={}, secs=1.0, chat_turn=True, model=None, stopped_by_harness=False)\n'
                    'elif a[0] == "notrun":\n'
                    '    for label in a[3:]:\n'
                    '        write(a[1], label, status="not_run", reason=a[2])\n')
        p = self.run_sh("--model", "m", "--only", "k1,k2,k3", folder=folder)
        with open(os.path.join(self.tmp, "out", "ran.txt"), encoding="utf-8") as f:
            self.assertEqual(f.read().split(), ["k1"], p.stdout + p.stderr)
        self.assertEqual(p.returncode, 1, p.stdout + p.stderr)
        self.assertEqual([self.row_file(x)["status"] for x in ("k2", "k3")], ["not_run"] * 2)
        self.assertTrue([ln for ln in self.stops() if ln.startswith("STOP: the model stopped answering at k1")], self.stops())
        self.assertIn("MODEL_STOPPED", p.stdout)


class RemoteTabTest(FakeSshCase):
    """cu37 remote.sh: the Notepad tab verbs, filebox, the picture read, get, and no Close() for Notepad."""

    def script(self):
        with open(self.log + ".last", encoding="utf-8") as f:
            return f.read()

    def test_newtab_presses_the_add_button_and_tells_the_tab_by_its_runtime_id(self):
        p = self.remote("uia", "newtab", "55", "66", out="tab 42.7.3\n__ok\n")
        self.assertEqual((p.returncode, p.stdout.splitlines()), (0, ["ok", "tab 42.7.3"]), p.stdout + p.stderr)
        script = self.script()
        for needle in ("AddButton", "GetRuntimeId", "55", "66"):
            self.assertIn(needle, script)

    def test_the_blank_script_refuses_notepad(self):
        p = self.remote("uia", "blank", "55", "66", out="blank ok\n__ok\n")
        self.assertEqual(p.returncode, 0, p.stdout + p.stderr)
        self.assertRegex(self.script(), r"-eq 'blank'\) \{\s+if \(\$prog -eq 'Notepad'\) \{ throw ")  # the first thing the mode does

    def test_endtab_filebox_and_the_picture_read_are_sent(self):
        png = scratch_path("g1.png").replace("regress-test", "regress-desktop-t")
        for args, needle in ((("endtab", "55", "66", "42.7.-3"), "42.7.-3"), (("filebox", "55", "66"), "66"), (("read", "55", "66", png), png)):
            p = self.remote("uia", *args)
            self.assertEqual(p.returncode, 0, (args, p.stdout + p.stderr))
            self.assertEqual(p.stdout.splitlines()[0], "ok")
            self.assertIn(needle, self.script(), args)

    def test_bad_arguments_of_the_new_verbs_never_reach_ssh(self):
        good = r"C:\Users\Public\regress-desktop-t"
        local = os.path.join(self.tmp, "got")
        cases = [("uia", "endtab", "55", "66"), ("uia", "endtab", "55", "66", ""), ("uia", "endtab", "55", "66", "42; calc"),
                 ("uia", "endtab", "55", "66", "42.7a"), ("uia", "endtab", "55", "6 6", "42.7"), ("uia", "newtab", "x", "66"), ("uia", "newtab", "55"),
                 ("uia", "filebox", "55", "$(id)"), ("uia", "read", "55", "66", r"C:\Users\Public\other\a.png"), ("uia", "read", "55", "66", good + r"\a.bmp"),
                 ("uia", "read", "55", "66", good + r"\..\a.png"), ("uia", "read", "55", "66", good + r"\a'b.png"),
                 ("get", r"C:\Users\Public\other\a.txt", local), ("get", good + r"\..\a.txt", local), ("get", good + r"\a'; calc", local)]
        for args in cases:
            p = self.remote(*args)
            self.assertEqual(p.returncode, 2, (args, p.stdout + p.stderr))
            self.assertIn("STOP", p.stdout, args)
            self.assertEqual(self.fake_log(), "", f"{args} reached ssh or scp")

    def test_get_copies_from_the_scratch_folder_to_the_local_file(self):
        local = os.path.join(self.tmp, "a.txt")
        self.remote("get", r"C:\Users\Public\regress-desktop-t\a.txt", local)
        line = next((ln for ln in self.fake_log().splitlines() if ln.startswith("scp:")), "")
        self.assertRegex(line, r"ryzen:C:.*regress-desktop-t.*a\.txt .*" + re.escape(local))

    def test_close_sends_a_notepad_window_no_close(self):
        opened = self.opened_file([{"handle": 111, "pid": 222, "app": "notepad", "title": "Untitled - Notepad"}])
        p = self.remote("close", "111", "222", out='open "Untitled - Notepad"\n__ok\n', opened=opened)
        self.assertEqual((p.returncode, p.stdout.splitlines()), (0, ["ok", 'open "Untitled - Notepad"']), p.stdout + p.stderr)
        sent = self.sent()
        self.assertEqual(sent.count(".Close()"), 1)  # for the other apps: it sits in the else of the Notepad branch
        self.assertRegex(sent.split(".Close()")[0], r"if \(\$prog -eq 'Notepad'\) \{[^{}]*\}\s+else \{\s+try \{ [^\n]*$")

    def test_endtab_presses_nothing_while_notepad_already_asks_to_save_something(self):
        self.remote("uia", "endtab", "55", "66", "42.7.3")
        script = self.script()
        self.assertIn("if (DontSave) { throw ", script)  # that question may be about a tab of the owner's
        self.assertLess(script.index("if (DontSave) { throw "), script.index("Press $close"))

    def test_apps_names_the_paint_store_package(self):
        p = self.remote("apps", apps=self.ALL_YES)
        self.assertEqual(p.returncode, 0, p.stdout + p.stderr)
        self.assertIn("Microsoft.Paint_8wekyb3d8bbwe", self.script_with("mspaint.exe"))


class AppsScriptPwshTest(FakeSshCase):
    """cu37: the `apps` script really run (one pwsh, four machines): Paint as an exe, as an alias, as the Store package, not at all."""

    def test_paint_is_found_as_exe_alias_or_store_package(self):
        pwsh = shutil.which("pwsh")
        if not pwsh:
            self.skipTest("pwsh is not on PATH")
        self.assertEqual(self.remote("apps", apps=self.ALL_YES).returncode, 0)
        script = self.script_with("mspaint.exe")
        cases = {"exe": "windows/System32/mspaint.exe", "alias": "local/Microsoft/WindowsApps/mspaint.exe", "store": None, "none": None}
        ps = ["function Get-AppxPackage { param([string]$Name) if ($env:FAKE_STORE -and (-not $Name -or 'Microsoft.Paint' -like $Name)) "
              "{ [pscustomobject]@{ Name = 'Microsoft.Paint'; PackageFamilyName = 'Microsoft.Paint_8wekyb3d8bbwe' } } }"]
        for case, rel in cases.items():
            root = os.path.join(self.tmp, "pw", case)
            os.makedirs(os.path.join(root, "windows", "System32"))
            os.makedirs(os.path.join(root, "local", "Microsoft", "WindowsApps"))
            if rel:
                open(os.path.join(root, rel), "w").close()
            ps.append(f"$env:SystemRoot = '{root}/windows'; $env:LOCALAPPDATA = '{root}/local'; $env:FAKE_STORE = '{'1' if case == 'store' else ''}'")
            ps.append(f"'== {case}'")
            ps.append("& {\n" + script + "\n}")
        path = os.path.join(self.tmp, "apps.ps1")
        with open(path, "w", encoding="utf-8") as f:
            f.write("\n".join(ps) + "\n")
        p = subprocess.run([pwsh, "-NoProfile", "-NonInteractive", "-File", path], capture_output=True, text=True, timeout=180)
        got, case = {}, None
        for line in p.stdout.splitlines():
            if line.startswith("== "):
                case = line[3:]
            elif line.startswith("paint "):
                got[case] = line.strip()
        self.assertEqual(got, {"exe": "paint yes", "alias": "paint yes", "store": "paint yes", "none": "paint NOT INSTALLED"}, p.stdout + p.stderr)


if __name__ == "__main__":
    unittest.main(verbosity=1)
