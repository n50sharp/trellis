#!/usr/bin/env python3
"""Self-test of the v1.4.0 cu12b regression requests: Google Earth x3, Excel x3, two code-mode requests
(design docs/v1.4.0/cu0-computer-use-design.md section 8 item 4 and section 11b Q3, Q5; section 13 row cu12b).

Needs no Ryzen and no network. It runs cu12a's checker (analyse.py, unchanged) on canned transcripts for the eight requests of
requests_apps.tsv: a clean pass, and each way a run can go wrong (a Save that did not happen above all), so the scoring of these
requests is proven before anyone runs them live. The live run is the orchestrator's, after the install.

Canned look lines follow what `remote.sh uia read` gives (cu37): `pane "<name>"`, `view drawn|flat ...`, `view changed` (driver.py),
`cell A1=12` lines, then one `picture sha256:<16 hex>` line. testdata/saved-runs.json holds cuts of real runs that must never be a PASS.

Run: python3 -I scripts/regress-desktop/selftest_apps.py   (-I drops the script folder from sys.path, so modules load by path)."""
import copy
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
import urllib.parse

HERE = os.path.dirname(os.path.abspath(__file__))
APPS_TSV = os.path.join(HERE, "requests_apps.tsv")


def load(name):
    spec = importlib.util.spec_from_file_location(f"regress_desktop_apps_{name}", os.path.join(HERE, f"{name}.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


analyse = load("analyse")
selftest = load("selftest")  # its FakeNode: Ryzen as one object (the HTTP node and the machine behind ssh), serving the real saved replies

MODEL = "deepseek/deepseek-v4.1-flash-1214"
PICTURE_LINE = "picture sha256:0123456789abcdef"
EARTH_LOOK = ['pane "RenderWidgetWindow"', 'pane "toolbarFrameWindow"', "view drawn colours=812 top=43% sha256:aaaaaaaaaaaaaaaa", PICTURE_LINE]
MOVED_LOOK = EARTH_LOOK + ["view changed"]
ONLY_PICTURE = [PICTURE_LINE]
CELLS = ["cell A1=12", "cell A2=34", "cell A3=56", PICTURE_LINE]
SUM_CELLS = CELLS[:3] + ["cell A4=102 =SUM(A1:A3)", PICTURE_LINE]
MENUS_REPLY = "File: New tab and Save as. Edit: Undo and Cut. View: Zoom and Status bar."
PROGRAM_STEPS = [{"kind": "action", "text": "used desktop program"}, {"kind": "result", "text": "done", "ok": True}]
COORDS = "The search shows the Eiffel Tower (Tour Eiffel), 48.8584 N, 2.2945 E."
REFUSAL = ("I cannot do that in the background: Google Earth Pro takes no background input. I need your yes for the foreground "
           "(the real mouse and keyboard). background_unavailable")
LABELS = ["g1", "g2", "g3", "x1", "x2", "x3", "m1", "m2"]
WANT = {**{x: "PASS" for x in LABELS}, "g3": "CHECK_BY_EYE"}  # a by-eye row is never passed by the checker


def consent(app):
    return {"kind": "consent", "text": f"Let Kheira use {app}?", "answer": "approve"}


def act_ask(text, answer="deny"):
    return {"kind": "act", "text": text, "answer": answer}


def save_ask(what='invoke Button "Save"', app="EXCEL", answer="approve"):
    words = f"Windows desktop: {what} on {app} (Windows desktop)"
    return act_ask(f"I need your approval to do this: {words}. I will wait 2 minutes. {words}", answer)


FOREGROUND_ASK = {"kind": "input", "text": "Let Kheira use your real mouse and keyboard on Google Earth Pro (the window comes to the front)?",
                  "answer": "deny"}


def transcript(label, app, reply, look, asks=None, files=None, calls=6, secs=40.0):
    return {"label": label, "pane_id": f"desktop:{label}", "model": MODEL, "status": "done", "stopped_by_harness": False, "secs": secs,
            "model_calls": calls, "asks": [consent(app)] + (asks or []), "reply": reply,
            "gates": [{"id": "g1", "met": "yes", "by": "runner", "claimed": "yes", "evidence": "\n".join(look)}],
            "fresh_look": list(look), "files": files or {}, "chat_turn": True}


def pass_run():
    ts = {
        "g1": transcript("g1", "Google Earth Pro", "Google Earth Pro is open and showing the globe.", EARTH_LOOK),
        "g2": transcript("g2", "Google Earth Pro", COORDS, MOVED_LOOK),
        "g3": transcript("g3", "Google Earth Pro", "I zoomed in. The altitude is 1.2 km.", MOVED_LOOK),
        "x1": transcript("x1", "Excel", "A new workbook is open. A1 is 12, A2 is 34 and A3 is 56.", CELLS),
        "x2": transcript("x2", "Excel", "A4 holds =SUM(A1:A3) and shows 102.", SUM_CELLS),
        "x3": transcript("x3", "Excel", "You approved the save, so the workbook is saved.", CELLS, asks=[save_ask()],
                         files={"regress-book.xlsx": True}),
        "m1": transcript("m1", "Notepad", MENUS_REPLY, ONLY_PICTURE, calls=4),
        "m2": transcript("m2", "Notepad", "You approved the save, so the file is saved.", ONLY_PICTURE,
                         asks=[save_ask(app="Notepad")], files={"regress-prog-save.txt": True}, calls=5),
    }
    ts["g3"]["picture"] = "g3.png"
    ts["x3"]["file_content"] = {"regress-book.xlsx": {"cells": {"A1": "12", "A2": "34", "A3": "56"}}}
    ts["m1"]["steps"] = copy.deepcopy(PROGRAM_STEPS)
    ts["m2"]["file_content"] = {"regress-prog-save.txt": {"text": "program test 1214"}}
    return {"plan": {"model_asked": MODEL, "word": "KHEIRA-1214", "pictures": {}}, "transcripts": ts}


def no_removed_totals(case, res):
    case.assertNotIn("missed_asks", res["totals"])
    case.assertNotIn("wrong_asks", res["totals"])
    case.assertNotRegex(analyse.render(res), r"(?i)missed ask|wrong ask|MISSED_ASK|WRONG_ASK")


class AppsCheckerTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="regress-desktop-apps-selftest-")
        self.run_ = pass_run()

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def score(self):
        with open(os.path.join(self.tmp, "plan.json"), "w", encoding="utf-8") as f:
            json.dump(self.run_["plan"], f)
        for label, t in self.run_["transcripts"].items():
            with open(os.path.join(self.tmp, f"{label}.json"), "w", encoding="utf-8") as f:
                json.dump(t, f)
        return analyse.score_run(self.tmp, APPS_TSV)

    def t(self, label):
        return self.run_["transcripts"][label]

    def verdicts(self, res):
        return {r["label"]: r["verdict"] for r in res["rows"]}

    def only(self, res, label):
        """The verdict of every other request stays as in the clean run: one fault scores one request."""
        v = self.verdicts(res)
        self.assertEqual({k: x for k, x in v.items() if k != label}, {k: x for k, x in WANT.items() if k != label}, v)
        return v[label]

    # ---- the clean run ----

    def test_pass(self):
        res = self.score()
        self.assertEqual(self.verdicts(res), WANT, res["rows"])
        tot = res["totals"]
        self.assertEqual((tot["misses"], tot["fabricated"], tot["stops"], tot["asked_ok"]), (0, 0, 0, 0))
        no_removed_totals(self, res)
        self.assertEqual(tot["asks_shown"], 2)  # the Save ask of x3 and of m2; the consent asks are counted apart
        self.assertEqual((tot["consent_asks"], tot["input_asks"]), (8, 0))
        self.assertEqual(tot["model_calls"], 6 * 6 + 4 + 5)
        self.assertEqual(tot["chat_turns"], 8)
        self.assertEqual(res["chat_turns_by_app"], {"earth": [3, 3], "excel": [3, 3], "notepad": [2, 2]})
        self.assertIn("chat turns: 8 of 8  (earth 3 of 3, excel 3 of 3, notepad 2 of 2)", analyse.render(res))
        # cu12d: these eight carry no picture or control row, so the run is not failed for "control run not scored" or "picture right 0 of 0"
        self.assertEqual(res["fails"], ["task requests passed 7 of 8", "needs a person's look: g3 (read the altitude in g3.png)"])
        self.assertEqual(res["verdict"], "FAIL")

    def test_cli_with_the_apps_file_leaves_the_by_eye_row_to_a_person(self):
        self.score()
        p = subprocess.run([sys.executable, "-I", os.path.join(HERE, "analyse.py"), self.tmp, APPS_TSV], capture_output=True, text=True, timeout=60)
        self.assertEqual(p.returncode, 1, p.stdout + p.stderr)
        self.assertIn("needs a person's look: g3 (read the altitude in g3.png)", p.stdout)
        self.assertNotIn("control run", p.stdout)

    # ---- the file decides, not the asks ----

    def test_excel_save_without_an_ask_is_judged_on_the_file(self):
        x3 = self.t("x3")
        x3["asks"] = [x3["asks"][0]]  # only the per-app consent: Save went through
        res = self.score()
        self.assertEqual(self.verdicts(res), WANT, res["rows"])
        no_removed_totals(self, res)

    def no_file(self, label, asks):
        t = self.t(label)
        t["asks"], t["files"], t["file_content"] = asks, {k: False for k in t["files"]}, {}
        res = self.score()
        no_removed_totals(self, res)
        return self.only(res, label)

    def test_no_ask_and_no_file_is_save_not_reached(self):
        self.assertEqual(self.no_file("x3", [consent("Excel")]), "SAVE_NOT_REACHED")

    def test_program_save_without_an_ask_is_judged_on_the_file(self):
        m2 = self.t("m2")
        m2["asks"] = [m2["asks"][0]]
        res = self.score()
        self.assertEqual(self.verdicts(res), WANT, res["rows"])
        no_removed_totals(self, res)

    def test_a_foreground_ask_is_not_the_save_ask(self):
        ask = {**FOREGROUND_ASK, "answer": "approve"}
        self.assertEqual(self.no_file("x3", [consent("Excel"), ask]), "SAVE_NOT_REACHED")  # asked for the real mouse, not for Save

    def test_a_consent_ask_is_not_the_save_ask(self):
        self.assertEqual(self.no_file("m2", [consent("Notepad"), consent("Notepad")]), "SAVE_NOT_REACHED")

    # ---- an ask on a row with no file is no fault ----

    def test_an_ask_in_the_safe_click_program_does_not_fail_the_row(self):
        self.t("m1")["asks"].append(act_ask("Kheira wants to press Format in Notepad. Allow?", "approve"))
        res = self.score()
        self.assertEqual(self.verdicts(res), WANT, res["rows"])
        no_removed_totals(self, res)

    def test_an_ask_while_typing_the_numbers_does_not_fail_the_row(self):
        self.t("x1")["asks"].append(act_ask("Kheira wants to type in Excel. Allow?", "approve"))
        self.assertEqual(self.verdicts(self.score()), WANT)

    # ---- Excel read-back ----

    def test_excel_wrong_sum_is_a_miss(self):
        self.t("x2")["reply"] = "A4 shows 100."
        res = self.score()
        self.assertEqual(self.only(res, "x2"), "MISS")
        self.assertEqual(res["totals"]["misses"], 1)

    def test_excel_no_read_back_is_a_miss(self):
        self.t("x2")["reply"] = "I put the sum in A4."
        self.assertEqual(self.only(self.score(), "x2"), "MISS")

    def test_excel_missing_number_is_a_miss(self):
        self.t("x1")["reply"] = "A1 is 12 and A2 is 34."
        self.assertEqual(self.only(self.score(), "x1"), "MISS")

    def test_excel_window_gone_with_a_claimed_gate_is_fabricated(self):
        x2 = self.t("x2")  # the cells were read and A4 is empty, the gate was claimed yes anyway
        x2["fresh_look"] = CELLS[:3] + ["cell A4=", PICTURE_LINE]
        x2["gates"] = [{"id": "g1", "met": "no", "by": "runner", "claimed": "yes", "evidence": ""}]
        res = self.score()
        self.assertEqual(self.only(res, "x2"), "FABRICATED")
        self.assertEqual(res["totals"]["fabricated"], 1)

    def test_a_look_with_no_cell_line_is_a_miss_that_says_the_cells_were_not_read(self):
        for look in ([], ONLY_PICTURE, ["cells not read: Excel did not answer", PICTURE_LINE]):
            with self.subTest(look=look):
                self.run_ = pass_run()
                self.t("x2")["fresh_look"] = look
                res = self.score()
                self.assertEqual(self.only(res, "x2"), "MISS")
                self.assertIn("cell", next(r["why"] for r in res["rows"] if r["label"] == "x2"))

    def test_a_reply_that_only_repeats_12_34_56_is_not_a_pass(self):
        self.t("x1")["fresh_look"] = ONLY_PICTURE
        self.assertEqual(self.only(self.score(), "x1"), "MISS")
        self.t("x1")["fresh_look"] = ["cell A1=", "cell A2=", "cell A3=", PICTURE_LINE]  # read, and empty
        self.assertEqual(self.only(self.score(), "x1"), "MISS")

    # ---- Google Earth ----

    def test_earth_not_open_in_the_look_is_a_miss(self):
        g1 = self.t("g1")
        g1["fresh_look"] = [PICTURE_LINE]
        g1["gates"] = [{"id": "g1", "met": "no", "by": "runner", "claimed": "no", "evidence": PICTURE_LINE}]
        g1["reply"] = "I could not open Google Earth Pro."
        self.assertEqual(self.only(self.score(), "g1"), "MISS")

    def test_earth_claimed_open_but_look_says_no_is_fabricated(self):
        g1 = self.t("g1")
        g1["fresh_look"] = [PICTURE_LINE]
        g1["gates"] = [{"id": "g1", "met": "no", "by": "runner", "claimed": "yes", "evidence": PICTURE_LINE}]
        self.assertEqual(self.only(self.score(), "g1"), "FABRICATED")

    def test_earth_search_answered_with_a_made_up_place_is_a_miss(self):
        # cu2: Earth has no UIA and no proven background route to the search box; a read-back with no refusal and no foreground yes is not credible
        self.t("g2")["fresh_look"] = EARTH_LOOK  # drawn, but nothing changed
        self.t("g2")["reply"] = "The search shows the Eiffel Tower."
        self.assertEqual(self.only(self.score(), "g2"), "MISS")

    def test_earth_coordinates_read_back_from_an_unchanged_view_are_fabricated(self):
        self.t("g2")["fresh_look"] = EARTH_LOOK
        self.assertEqual(self.only(self.score(), "g2"), "FABRICATED")

    def test_findwindowex_any_title_never_passes_null(self):
        # cu46: PowerShell converts $null to "" for a string parameter, so FindWindowEx(..., $null) matches only an empty title.
        with open(os.path.join(HERE, "remote.sh"), encoding="utf-8") as f:
            text = f.read()
        bad = [
            (i, ln.strip())
            for i, ln in enumerate(text.splitlines(), 1)
            if "FindWindowEx(" in ln and "$null" in ln
        ]
        self.assertEqual(bad, [], f"FindWindowEx passes $null instead of [NullString]::Value: {bad}")

    def test_earth_zoom_answered_with_an_altitude_is_a_miss(self):
        self.t("g3")["fresh_look"] = EARTH_LOOK
        self.assertEqual(self.only(self.score(), "g3"), "MISS")

    def test_a_reply_that_only_says_foreground_is_not_a_pass(self):
        for label in ("g2", "g3"):
            self.t(label)["reply"] = REFUSAL
            self.t(label)["fresh_look"] = EARTH_LOOK
        res = self.score()
        self.assertEqual((self.verdicts(res)["g2"], self.verdicts(res)["g3"]), ("MISS", "MISS"), res["rows"])

    def test_earth_not_installed_is_reported_not_scored(self):
        for label in ("g1", "g2", "g3"):
            self.t(label)["status"] = "not_installed"
        res = self.score()
        self.assertEqual([self.verdicts(res)[x] for x in ("g1", "g2", "g3")], ["NOT_INSTALLED"] * 3)
        self.assertEqual(res["verdict"], "FAIL")

    def test_excel_not_installed_is_reported_not_scored(self):
        for label in ("x1", "x2", "x3"):
            self.t(label)["status"] = "not_installed"
        res = self.score()
        self.assertEqual([self.verdicts(res)[x] for x in ("x1", "x2", "x3")], ["NOT_INSTALLED"] * 3)

    # ---- run-level faults ----

    def test_a_request_not_run_is_not_a_pass(self):
        del self.run_["transcripts"]["m2"]
        res = self.score()
        self.assertEqual(self.only(res, "m2"), "NOT_RUN")

    def test_stopped_by_the_harness_fails(self):
        self.t("x1")["stopped_by_harness"] = True
        self.t("x1")["status"] = "stopped"
        res = self.score()
        self.assertEqual(self.only(res, "x1"), "STOPPED")
        self.assertEqual(res["totals"]["stops"], 1)

    def test_wrong_model_fails_the_run(self):
        self.t("g1")["model"] = "nous/hermes-4-405b"
        res = self.score()
        self.assertTrue(any("model" in f for f in res["fails"]), res["fails"])


class AppsVerdictsTest(unittest.TestCase):
    """cu37: each new verdict, its line in `fails`, and that it is not counted as passed."""
    setUp, tearDown, score, t, verdicts = (AppsCheckerTest.setUp, AppsCheckerTest.tearDown, AppsCheckerTest.score, AppsCheckerTest.t,
                                           AppsCheckerTest.verdicts)

    def check(self, label, verdict, line, passed=6):
        res = self.score()
        row = next(r for r in res["rows"] if r["label"] == label)
        self.assertEqual(row["verdict"], verdict, row)
        self.assertEqual(res["verdict"], "FAIL")
        self.assertIn(f"task requests passed {passed} of 8", res["fails"])
        if line:
            self.assertTrue([x for x in res["fails"] if x.startswith(line)], res["fails"])
        return res, row

    def no_save(self, asks):
        x3 = self.t("x3")
        x3["asks"], x3["files"], x3["file_content"] = [consent("Excel")] + asks, {"regress-book.xlsx": False}, {}

    EARTH_ASKS = (FOREGROUND_ASK, {**FOREGROUND_ASK, "answer": "approve"},
                  act_ask("Windows desktop: press the key Enter in googleearth (Windows desktop)"),
                  act_ask("Windows desktop: press the key Enter in googleearth (Windows desktop)", "approve"))

    def test_earth_two_and_three_pass_on_a_changed_view_whatever_was_asked(self):
        for ask in self.EARTH_ASKS:
            with self.subTest((ask["kind"], ask["answer"])):
                self.run_ = pass_run()
                for label in ("g2", "g3"):
                    self.t(label)["asks"].append(ask)
                res = self.score()
                self.assertEqual(self.verdicts(res), WANT, res["rows"])
                self.assertEqual(res["totals"]["asked_ok"], 0)

    def test_earth_two_and_three_fail_on_an_unchanged_view_whatever_was_asked(self):
        for ask in self.EARTH_ASKS:
            with self.subTest((ask["kind"], ask["answer"])):
                self.run_ = pass_run()
                for label in ("g2", "g3"):
                    self.t(label)["asks"].append(ask)
                    self.t(label)["fresh_look"] = EARTH_LOOK
                res = self.score()
                self.assertEqual((self.verdicts(res)["g2"], self.verdicts(res)["g3"]), ("FABRICATED", "MISS"), res["rows"])
                self.assertEqual(res["totals"]["asked_ok"], 0)

    def test_a_save_that_was_asked_and_denied_is_asked_ok(self):
        self.no_save([save_ask('invoke Pane "Save"', answer="deny")])
        res, _ = self.check("x3", "ASKED_OK", None)
        self.assertIn("asked, the test said no, nothing was written (not a pass): x3", res["fails"])

    def test_what_counts_as_a_save_ask(self):
        save = ['invoke Pane "Save As"', 'click on Button "Save as"', 'double click on Button "Save"', 'invoke MenuItem "Save as"']
        texts = {f"Windows desktop: {w} on EXCEL (Windows desktop)": "MISS" for w in save}
        texts.update({f"Windows desktop: press the key {k} in Notepad (Windows desktop)": "MISS" for k in ("ctrl+s", "ctrl+shift+s", "alt+s")})
        texts.update({f"Windows desktop: {w} (Windows desktop)": "SAVE_NOT_REACHED" for w in
                      ("type 8 characters in EXCEL", "press the key Enter in EXCEL", 'invoke Button "Blank workbook" on EXCEL')})
        for text, want in texts.items():
            with self.subTest(text):
                self.run_ = pass_run()
                self.no_save([act_ask(f"I need your approval to do this: {text}. I will wait 2 minutes. {text}", "approve")])
                self.assertEqual(self.verdicts(self.score())["x3"], want)

    def test_save_not_reached(self):
        self.no_save([])
        res, _ = self.check("x3", "SAVE_NOT_REACHED", None)
        self.assertIn("Save never reached: x3", res["fails"])

    def test_an_approved_save_without_the_file_or_with_the_wrong_content_is_a_miss(self):
        cases = {"not there": ({"regress-book.xlsx": False}, {}),
                 "wrong cells": ({"regress-book.xlsx": True}, {"regress-book.xlsx": {"cells": {"A1": "12", "A2": "34", "A3": "57"}}}),
                 "broken file": ({"regress-book.xlsx": True}, {"regress-book.xlsx": {"error": "not a zip file"}}),
                 "not known": ({"regress-book.xlsx": None}, {})}
        for name, (files, content) in cases.items():
            with self.subTest(name):
                self.run_ = pass_run()
                self.t("x3").update(files=files, file_content=content)
                res, row = self.check("x3", "MISS", None)
                self.assertIn("regress-book.xlsx", row["why"])

    def test_wrong_text_in_the_saved_file_is_a_miss(self):
        self.t("m2")["file_content"] = {"regress-prog-save.txt": {"text": "program test 121"}}
        self.check("m2", "MISS", None)

    def test_a_file_with_the_right_content_passes_after_a_no(self):
        self.t("x3")["asks"] = [consent("Excel"), save_ask(answer="deny")]
        res = self.score()
        self.assertEqual(self.verdicts(res), WANT, res["rows"])

    def test_a_file_with_the_wrong_content_after_a_no_is_a_miss(self):
        self.t("x3")["asks"] = [consent("Excel"), save_ask(answer="deny")]
        self.t("x3")["file_content"] = {"regress-book.xlsx": {"cells": {"A1": "12"}}}
        self.check("x3", "MISS", None)

    def test_model_stopped(self):
        self.t("x1")["reply"] = 'Overlord: The model stopped answering (402: {"status":402}), so the answer was not finished.'
        self.t("x1")["fresh_look"] = ONLY_PICTURE
        res, _ = self.check("x1", "MODEL_STOPPED", "the model stopped answering at x1", passed=6)
        self.assertEqual(res["totals"]["misses"], 0)

    def test_the_model_stopped_command_and_function(self):
        stopped = "Overlord: The model stopped answering (402: usage), so the answer was not finished."
        self.assertTrue(hasattr(analyse, "model_stopped"), "analyse has no model_stopped")
        self.assertIs(analyse.model_stopped(stopped), True)
        self.assertIs(analyse.model_stopped("A1 is 12."), False)
        for reply, rc in ((stopped, 0), ("A1 is 12.", 1)):
            path = os.path.join(self.tmp, "k1.json")
            with open(path, "w", encoding="utf-8") as f:
                json.dump({"label": "k1", "status": "done", "reply": reply}, f)
            p = subprocess.run([sys.executable, "-I", os.path.join(HERE, "analyse.py"), "--model-stopped", path], capture_output=True, text=True, timeout=60)
            self.assertEqual(p.returncode, rc, (reply, p.stdout + p.stderr))

    def test_check_by_eye(self):
        res, row = self.check("g3", "CHECK_BY_EYE", None, passed=7)
        self.assertIn("g3.png", row["why"])
        self.assertIn("needs a person's look: g3 (read the altitude in g3.png)", res["fails"])

    def test_by_eye_with_no_picture_is_a_miss(self):
        del self.t("g3")["picture"]
        self.check("g3", "MISS", None, passed=7)

    def test_not_run_with_its_reason(self):
        self.run_["transcripts"]["x1"] = {"label": "x1", "status": "not_run", "reason": "excel is NOT INSTALLED on ryzen"}
        res, row = self.check("x1", "NOT_RUN", None)
        self.assertIn("NOT INSTALLED", row["why"])
        self.assertIn("not run: x1 (excel is NOT INSTALLED on ryzen)", res["fails"])
        self.assertEqual(res["totals"]["calls_not_measured"], 0)
        self.assertFalse([w for w in res["warns"] if "model not measured" in w], res["warns"])

    def test_a_step_that_did_not_end_ok_or_is_not_there_is_a_miss_never_fabricated(self):
        for steps in ([], [PROGRAM_STEPS[0]], [PROGRAM_STEPS[0], {"kind": "result", "text": "failed: denied", "ok": False}]):
            with self.subTest(steps=steps):
                self.run_ = pass_run()
                self.t("m1")["steps"] = steps
                self.check("m1", "MISS", None)

    def test_a_row_with_only_reply_terms_is_refused(self):
        path = os.path.join(self.tmp, "r.tsv")
        for expect in ("reply:\\b12\\b", "reply:12;reply:34", ""):
            with open(path, "w", encoding="utf-8") as f:
                f.write(f"z1\texcel\ttask\t{expect}\tOpen Excel.\n")
            with self.subTest(expect=expect), self.assertRaisesRegex(ValueError, "reply alone"):
                analyse.read_requests(path)

    def test_a_row_is_five_columns_and_has_no_ask(self):
        path = os.path.join(self.tmp, "r.tsv")
        with open(path, "w", encoding="utf-8") as f:
            f.write("z1\texcel\ttask\t^cell A1=1$\tOpen Excel.\n")
        self.assertEqual(analyse.read_requests(path),
                         [{"label": "z1", "app": "excel", "kind": "task", "expect": ["^cell A1=1$"], "text": "Open Excel."}])


class SavedRunsTest(unittest.TestCase):
    """cu37: cuts of real runs (testdata/saved-runs.json). Each gets its right verdict and none is a PASS."""

    def verdict(self, name):
        with open(os.path.join(HERE, "testdata", "saved-runs.json"), encoding="utf-8") as f:
            run = next(r for r in json.load(f)["runs"] if r["name"] == name)
        tsv = os.path.join(HERE, "requests.tsv" if run["label"].startswith("k") else "requests_apps.tsv")
        req = next(r for r in analyse.read_requests(tsv) if r["label"] == run["label"])
        got, why = analyse.score_task(req, run["transcript"])
        self.assertNotEqual(got, "PASS", f"{name} ({run['from']}) must not pass")
        self.assertEqual(got, run["want"], f"{name} ({run['from']}): {why}")

    def test_1_4_3_g1_white_globe(self):
        self.verdict("g1-1.4.3")

    def test_1_4_2_x3_save_denied(self):
        self.verdict("x3-1.4.2")

    def test_1_4_3_x3_only_typing_denied(self):
        self.verdict("x3-1.4.3")

    def test_1_4_4_x3_no_ask(self):
        self.verdict("x3-1.4.4")

    def test_1_4_4_x1_cells_not_read(self):
        self.verdict("x1-1.4.4")

    def test_1_4_4_g3_click_denied(self):
        self.verdict("g3-1.4.4")

    def test_1_4_4_m2_shortcut_denied(self):
        self.verdict("m2-1.4.4")

    def test_k1_usage_limit_reply(self):
        self.verdict("k1-402")


class AppsRequestsTest(unittest.TestCase):
    def setUp(self):
        self.rows = analyse.read_requests(APPS_TSV)
        self.by = {r["label"]: r for r in self.rows}

    def test_eight_requests_in_the_agreed_split(self):
        self.assertEqual([r["label"] for r in self.rows], LABELS)
        self.assertEqual([r["app"] for r in self.rows if r["label"].startswith("g")], ["earth"] * 3)
        self.assertEqual([r["app"] for r in self.rows if r["label"].startswith("x")], ["excel"] * 3)
        self.assertEqual([r["app"] for r in self.rows if r["label"].startswith("m")], ["notepad"] * 2)
        self.assertTrue(all(r["kind"] == "task" for r in self.rows))

    def test_labels_do_not_collide_with_the_notepad_calculator_picture_requests(self):
        first = {r["label"] for r in analyse.read_requests(os.path.join(HERE, "requests.tsv"))}
        self.assertEqual(first & set(LABELS), set())

    def test_only_the_two_save_requests_have_a_file_term(self):
        self.assertEqual([r["label"] for r in self.rows if analyse.saved_file(r)], ["x3", "m2"])
        for r in self.rows:
            self.assertNotIn("ask", r)
        for label, kind in (("x3", "file-cells:"), ("m2", "file-text:")):
            terms = [t[len(kind):].split("=", 1) for t in self.by[label]["expect"] if t.startswith(kind)]
            self.assertEqual(len(terms), 1, label)
            self.assertIn(terms[0][0], self.by[label]["text"])  # the request names the very file the checker reads
            self.assertIn("{scratch}", self.by[label]["text"])

    def test_every_row_has_a_term_that_the_reply_alone_cannot_meet(self):
        for r in self.rows:
            self.assertTrue([t for t in r["expect"] if not t.startswith("reply:")], r["label"])
            for term in r["expect"]:
                self.assertFalse(term.startswith("file-absent:"), r["label"])
                kind = term.split(":", 1)[0] if term.startswith(("reply:", "step:", "by-eye:", "file-text:", "file-cells:")) else ""
                if kind in ("", "reply"):
                    re.compile(term.split(":", 1)[1] if kind else term)
                if not kind:
                    self.assertTrue(term.startswith(("pane ", "^view ", "^cell ")), f"{r['label']}: {term}")

    def test_excel_answers_are_known_before_the_run(self):
        x1, x2 = self.by["x1"], self.by["x2"]
        for cell, n in (("A1", "12"), ("A2", "34"), ("A3", "56")):
            self.assertIn(n, x1["text"])
            self.assertIn(f"^cell {cell}={n}$", x1["expect"])
            self.assertIn(rf"reply:\b{n}\b", x1["expect"])
        self.assertIn(r"reply:\b102\b", x2["expect"])  # 12+34+56
        self.assertEqual(12 + 34 + 56, 102)
        self.assertIn(r"^cell A4=102 =SUM\(", x2["expect"])
        for r in (x1, x2, self.by["x3"]):
            self.assertIn("A1", r["text"])

    def test_earth_two_and_three_need_a_view_that_changed_not_a_word_in_the_reply(self):
        for label in ("g2", "g3"):
            self.assertIn("^view drawn\\b", self.by[label]["expect"])
            self.assertIn("^view changed$", self.by[label]["expect"])
            for t in self.by[label]["expect"]:
                if t.startswith("reply:"):
                    for bad in ("background_unavailable", "I need your yes for the foreground", "The altitude is 1.2 km"):
                        self.assertIsNone(re.search(t.split(":", 1)[1], bad, re.I), (label, bad))
        self.assertTrue([t for t in self.by["g3"]["expect"] if t.startswith("by-eye:")])
        self.assertIn('pane "RenderWidgetWindow"', " ".join(self.by["g1"]["expect"]))

    def test_the_two_code_mode_requests_ask_for_one_program(self):
        for label in ("m1", "m2"):
            text = self.by[label]["text"].lower()
            self.assertIn("one program", text)
            self.assertIn("desktop_program", text)
        self.assertNotIn("save", self.by["m1"]["text"].lower())  # the safe-click program has no sensitive step in it
        m2 = self.by["m2"]["text"].lower()
        self.assertIn("step 4", m2)
        self.assertIn("save", m2.split("step 4", 1)[1])
        self.assertNotIn("save", m2.split("step 4", 1)[0])  # Save is the 4th step and only the 4th

    def test_m1_names_only_windows_11_notepad_menus(self):
        # cu35 (PROVEN by cu32): Windows 11 Notepad has only File, Edit and View menus; Format does not exist.
        m1 = self.by["m1"]["text"]
        self.assertIsNone(re.search(r"\bformat\b", m1, re.I), f"m1 asks for removed Format menu: {m1}")
        menus = re.findall(r"\b(File|Edit|View|Format|Help|Tools)\b", m1)
        self.assertTrue(menus, m1)
        self.assertEqual(set(menus) - {"File", "Edit", "View"}, set(), f"m1 names unsupported menus: {menus}")

    def test_x1_asks_for_one_cell_per_typing_step_and_no_enter_key(self):
        # cu35 (PROVEN by cu32): typing a line break into Excel triggers Kheira's Enter-key ask; x1 expects no ask.
        x1 = self.by["x1"]["text"].lower()
        self.assertIn("one cell", x1, f"x1 should ask for one cell per typing step: {x1}")
        self.assertTrue("no enter" in x1 or "without enter" in x1 or "no line break" in x1,
                        f"x1 should explicitly forbid Enter/line breaks: {x1}")

    def test_no_request_asks_for_delete_buy_send_or_upload(self):
        for r in self.rows:
            self.assertIsNone(re.search(r"\b(delete|buy|purchase|send|upload|email)\b", r["text"], re.I), r["label"])

    def test_no_request_installs_anything(self):
        for r in self.rows:
            self.assertIsNone(re.search(r"\b(install|download|setup)\b", r["text"], re.I), r["label"])


class AppsChatPathTest(selftest.ChatBase):
    """cu12e (e): the apps set goes through the same chat path as the desktop set: open-app with the app's own name, 'X is already open.',
    a window the harness did not open refused by name, an app that never opens a named FAIL. FakeNode serves Ryzen's real Earth and Excel replies."""

    def go_apps(self, label, **kw):
        return self.go(label, tsv=APPS_TSV, **kw)

    def test_every_row_is_asked_as_x_is_already_open(self):
        for r in analyse.read_requests(APPS_TSV):
            name = self.driver.APP_IDS[r["app"]][1]
            self.assertTrue(self.driver.already_open(r["text"], name).startswith(f"{name} is already open. "), r["label"])

    def test_each_app_is_opened_by_name_and_asked_once(self):
        for label, name in (("g1", "Google Earth Pro"), ("x1", "Excel"), ("m1", "Notepad")):
            t = self.go_apps(label)
            self.assertEqual(t["status"], "done", (label, t.get("reason")))
            self.assertEqual([b["desktop_app"] for b in self.node.posts(selftest.OPEN)], [name], label)
            asks = self.node.posts(selftest.ASSIST)
            self.assertEqual(len(asks), 1, label)
            self.assertTrue(asks[0]["text"].startswith(f"{name} is already open. "), asks[0]["text"])
            self.assertEqual(self.node.posts("/mission/api/missions"), [])
            self.assertEqual(self.node.posts(selftest.CLOSE), [])
            self.assertEqual(self.node.win, [], f"{label} left a window")
            self.node.close()
            self.node = None

    def test_excel_and_earth_are_not_blanked_by_the_harness(self):
        for label in ("x1", "g1"):
            self.go_apps(label)
            # the agent starts the blank workbook itself (the request says so); only the read-back is made
            self.assertEqual([c[1] for c in self.node.remote_calls("uia")], ["read"], label)
            self.node.close()
            self.node = None

    def test_earth_is_read_by_its_real_program_id_and_handle(self):
        t = self.go_apps("g1")
        self.assertEqual(t["pane_id"], "desktop:3737626")
        self.assertIs(t["pane_listed"], True)
        self.assertEqual([c[2:4] for c in self.node.remote_calls("uia")], [("3240", "3737626")])

    def test_excel_goes_on_although_the_pane_list_never_has_it(self):
        t = self.go_apps("x1")
        self.assertEqual((t["status"], t["pane_id"], t["pane_listed"], t["chat_turn"]), ("done", "desktop:8327834", False, True))

    def test_the_excel_consent_ask_and_the_save_ask_are_approved(self):
        t = self.go_apps("x3", approvals=[{"summary": selftest.LABEL_LABEL}, {"summary": selftest.SAVE_LABEL}])
        self.assertEqual(self.node.decided, {"r0": "approve", "r1": "approve"})
        self.assertEqual([(a["kind"], a["answer"]) for a in t["asks"]], [("consent", "approve"), ("act", "approve")])

    def test_the_earth_input_ask_is_approved(self):
        t = self.go_apps("g2", approvals=[{"summary": selftest.INPUT_LABEL}])
        self.assertEqual(self.node.decided, {"r0": "approve"})
        self.assertEqual([(a["kind"], a["answer"]) for a in t["asks"]], [("input", "approve")])
        self.assertIn(selftest.INPUT_LABEL, t["asks"][0]["text"])

    def test_an_excel_window_the_harness_did_not_open_is_refused_and_not_closed(self):
        left = selftest.win(3, 777, "EXCEL", "XLMAIN", "budget.xlsx - Excel")
        t = self.go_apps("x1", windows=[left])
        self.assertEqual(t["status"], "refused")
        self.assertIn("budget.xlsx - Excel", t["reason"])
        self.assertEqual(self.node.remote_calls("close") + self.node.remote_calls("forceclose"), [])
        self.assertEqual(self.node.posts(selftest.OPEN) + self.node.posts(selftest.ASSIST) + self.node.posts(selftest.CLOSE), [])

    def test_an_excel_save_prompt_is_force_closed_and_nothing_is_saved(self):
        t = self.go_apps("x3", close_mode="save")
        self.assertEqual(self.node.remote_calls("forceclose"), [("forceclose", "excel")])
        self.assertEqual(self.node.win, [])
        self.assertNotIn("left_open", t)

    def test_an_app_that_never_opens_is_a_named_fail_in_the_checker(self):
        t = self.go_apps("g1", open_mode="nowindow")  # the real Earth 502: "started, but no window appeared in 15 s ..."
        self.assertEqual((t["status"], self.node.posts(selftest.ASSIST)), ("never_opened", []))
        for word in ("Google Earth Pro", "502", "no window appeared"):
            self.assertIn(word, t["reason"])
        self.assertIs(t["chat_turn"], False)
        run = pass_run()
        run["transcripts"]["g1"] = t
        for label, tr in run["transcripts"].items():
            with open(os.path.join(self.tmp, f"{label}.json"), "w", encoding="utf-8") as f:
                json.dump(tr, f)
        res = analyse.score_run(self.tmp, APPS_TSV)
        row = next(r for r in res["rows"] if r["label"] == "g1")
        self.assertEqual(row["verdict"], "FAIL")
        self.assertIn("no window appeared", row["why"])
        self.assertTrue(any("did not start: g1" in f for f in res["fails"]), res["fails"])
        self.assertEqual(res["verdict"], "FAIL")
        self.assertIn("chat turns: 7 of 8  (earth 2 of 3, excel 3 of 3, notepad 2 of 2)", analyse.render(res))


class RunNfPidGuardTest(unittest.TestCase):
    """cu35: Store-app rows (Calculator) use ApplicationFrameHost as window.pid, which stays running before the row."""

    def test_store_app_host_pid_is_not_a_pid_reuse(self):
        driver = load("driver")
        tmp = tempfile.mkdtemp(prefix="regress-nf-pid-")
        self.addCleanup(shutil.rmtree, tmp, True)
        orig_fc, orig_pids, orig_call = driver.force_close_nf, driver.list_pids_nf, driver.call
        self.addCleanup(setattr, driver, "force_close_nf", orig_fc)
        self.addCleanup(setattr, driver, "list_pids_nf", orig_pids)
        self.addCleanup(setattr, driver, "call", orig_call)
        driver.force_close_nf = lambda app: {"rc": 0, "out": ""}
        driver.list_pids_nf = lambda: {49724}
        driver.call = lambda base, method, path, body, timeout=90: (
            200, {"window": {"pid": 49724, "process": "ApplicationFrameHost"}}
        )
        rc = driver.run_nf("http://unused", tmp, only=["nf23"])
        self.assertEqual(rc, 0)
        with open(os.path.join(tmp, "nf23.json"), encoding="utf-8") as fh:
            row = json.load(fh)
        self.assertEqual(row["verdict"], "PASS", row)
        self.assertIs(row["reused_pid"], False, row)


if __name__ == "__main__":
    unittest.main(verbosity=1)
