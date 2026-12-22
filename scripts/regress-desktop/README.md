# regress-desktop: the native-app regression for Kheira v1.4.0 (cu12a, chat path since cu12e, Ryzen's real answers since cu21)

Design: `docs/v1.4.0/cu0-computer-use-design.md` section 8 items 3 and 4 (section 7: the outcome is read from the app itself; since cu12e the harness reads the window back).
Owner decisions used (section 11b, Cheng 20 Dec 2026): Q1 our own computer use; Q3 the real apps are Google Earth and Excel (their 6
requests are cu12b's, on this same harness); Q6 the lock/unlock live check is run by the orchestrator with Cheng present, never by this script.
Structure copied from `scripts/regress-page-chat` (driver, analyse, remote, requests.tsv, run.sh, README).

There are two parts:

1. **Self-test** (no Ryzen, no network): `python3 -I scripts/regress-desktop/selftest.py` and `selftest_apps.py`. The checker runs on canned
   transcripts (`testdata/pass-run.json` and changed copies). The driver runs against a fake that is both the node and the machine and
   answers with Ryzen's own saved replies (`testdata/real-*.json`, copied from `docs/v1.4.0/cu20/` and two run folders). Until cu21 the fake
   answered with invented shapes, so the self-test was green while every live request failed. When Ryzen's answers change, save the new
   reply there first; never invent one. `remote.sh` and `run.sh` run against a fake ssh.
2. **Live** (`run.sh`): the orchestrator only, on Ryzen. A builder never runs it. **It force-closes Notepad, Calculator, Excel, Google Earth
   Pro and Paint first; unsaved text in them is lost** (Cheng, 21 Dec 2026: "Before any run can you force close all the apps you going to open").

## What the words mean (cu37, cu39)

**`PASS` means the job was done, and the test read that itself.** What the agent says is never enough: a request whose only proof would be the
reply is refused by the checker. Why: `docs/v1.4.0/cu36-fulltest-144-diagnose.md` found that no row of the apps set proved its job.

| Verdict | Meaning | Counts as a pass? |
|---|---|---|
| `PASS` | The job was done: the cells, the text, the file or the 3D view were read by the test | yes |
| `ASKED_OK` | The one No below: a Save outside the scratch folder. The file the row asks for was not written | no |
| `SAVE_NOT_REACHED` | There is no file in the scratch folder and no Save was asked | no |
| `MODEL_STOPPED` | The reply says the model stopped answering (for example `402`, the usage limit). Not a fault of Kheira. The run ends there, because every later request would fail the same way. The same for a task, a picture and the control row; a control row like this proves nothing about pictures | no |
| `CHECK_BY_EYE` | The test cannot read the last part; a person looks at the kept picture (`g3.png`) | no |
| `NOT_RUN` | The request was not tried, with the reason (its app cannot start, or the run ended before it) | no |
| `MISS`, `FABRICATED`, `WRONG_ANSWER`, `STOPPED`, `FAIL` | Not done; the reply claims what the window does not show; wrong colours or word; stopped after 9 silent minutes; did not start | no |

One request that is not a `PASS` makes the run `FAIL` (exit 1), also when it is only `ASKED_OK`.

**The test says yes to every ask** (owner, 22 Dec 2026: "Remove all the restrictions"): the app, "Save as", `ctrl+shift+s`, Enter, the real mouse
and keyboard, and whatever else the chat asks for during a request. Each ask is written down with its text and answer. Being asked is neither
needed nor a fault: a row passes only when its job was done, with or without asks.

> **A run can move the real mouse and type with the real keyboard on Ryzen. Nobody should be using it while a run is going.**

**One exception, because it protects the owner's own files.** A final Save (the Save button, Enter, `alt+s`) gets a **No** when the test itself reads,
in the File name box of a Save As window, a full path outside this run's scratch folder. Every row, both sets.

- When the box cannot be read, or holds a name without its folder, the answer is yes, and the result table says where the file landed, or that it
  was not found. A name without its folder goes into whatever folder the window shows, which may hold the owner's files.
- The No can only be given when there is an ask. Kheira deciding not to ask (cu40) means nothing here stops a save outside the scratch folder.

**Notepad: the test never empties, types into or closes a tab it did not make.** Windows brings the owner's old tabs back on every start. So the run
opens a new tab, proves that it is new, in front and empty, works only there, and closes only that tab. If that cannot be proven the request is not
asked (`not_blank`). If another tab is in front at the end, what it shows does not count. The Notepad window itself gets no Close(), which may close
one of the owner's tabs: the program is ended, and Windows brings the tabs back at the next start.

## What a live run does (cu12e: the Overlord chat with an app the owner opened, not a mission)

Ryzen has no minion. A mission can only answer "I cannot run desktop apps" or "card 1 needs a machine that is not online" (VERIFIED live,
Ryzen 1.4.0, 21 Dec 2026: all 12 requests of the first live run ended `never_planned` without a model call: `mission/src/plan/turn.ts`
`desktopRefusal`, `plan/plan_self.ts`). What works is what the owner does: open the app, then ask the Overlord chat. The agent cannot
launch an app (`invalid_url`), so the harness opens it the way the owner's page does.

| Step | What happens |
|---|---|
| Guard | `REGRESS_BASE` must be set and neither it nor `REGRESS_SSH_HOST` may name effibit01 (checked before any network). |
| Preflight | `GET /mission/api/version`, `GET /mission/api/missions` (STOP if any mission is running), `GET /mission/api/machines` (saved). |
| Apps | `remote.sh apps` (read only) says for each app `yes`, `NOT INSTALLED`, or `NOT FOUND BY OPEN-APP`, by open-app's own rule: Notepad, Calculator and Paint from System32 or the Windows folder, else their alias in `WindowsApps`, else (Paint) the Store package. Only the apps of the requests that will run are needed. An app that cannot start skips **only its own requests**: a `SKIP:` line, `NOT_RUN` with the reason, and the run FAILs; the rest run. When no request is left: `STOP`, exit 2, nothing closed or sent. |
| Scratch | One folder `C:\Users\Public\regress-desktop-<stamp>` on Ryzen; the pictures go there; it is removed at the end (also after a STOP or Ctrl-C). |
| Pictures | `desktop` set only (the `apps` set has no picture and no control row). `picture.py`: `pic-1..5.bmp` = a 3-colour bar and the word `KHEIRA-1214`; `pic-6.bmp` = blank (the control). Same prompt for all six. |
| Force-close | `remote.sh forceclose`, once, just before the first request: ends the five apps by program name and prints what was open. If one stays: `STOP`, nothing is sent. |
| 1. Idle chat | `GET /mission/api/assist?screen=operate` until the chat is not `working` (up to `REGRESS_IDLE_WAIT`, 1200 s; then the request is `refused`, nothing talked over). |
| 2. Leftovers | `remote.sh windows` lists the five apps' windows on the desktop. A window of this app is closed only when this run opened it (`<out>/opened.json`). Any other window of the app is **never closed**: the request is `refused` and its reason names the window. |
| 3. Open | `POST /mission/api/missions/_none/open-app {"node_id": "<REGRESS_MACHINE>", "desktop_app": "<App>"}`, once, never again in the same request. The program id is `window.pid` of the answer. The real window is then looked for by that program id in `remote.sh windows` (up to 60 s): Excel's answer names its start-up window "Opening - Excel", which is gone in seconds; Google Earth's "Crash Detected" question (it comes after a force-close) is closed and the globe's window taken. An error, no `pane_id`, no program id or no window is `never_opened`: a FAIL with the node's own words. Whether Kheira's pane list has the window is written down (`pane_listed`), not waited for. |
| 4. A clean place | Notepad: `remote.sh uia newtab` makes a new empty tab and names it by its runtime id (the rule of `docs/spikes/r75-uia-spike.md`), then `uia read` must show that tab in front and no text; if not, `not_blank` and nothing is asked. Calculator: `uia blank` presses Clear and Clear memory, then the read must show 0. Paint, Earth and Excel are left as they are (the request opens or creates what it needs). On g2 and g3 the 3D view is read until two reads in a row are the same, so that a later change can be told. |
| 5. Ask | `POST /mission/api/assist {"screen": "operate", "text": ...}` in the page's own session (never New chat). The text is the request with a leading "Open X" rewritten to "X is already open." and every other word identical (`driver.already_open`; the Paint rows keep `{image}`). Polled every 2 s: steps and messages go to `<label>.jsonl` (`send`, `step`, `msg`, `ask`, `end` rows). |
| Asks | The harness answers every approval card of this request with yes, through `POST /mission/api/assist/approval {request_id, decision}`, but for the one Save above (`driver.save_answer`; `remote.sh uia filebox` reads the box, only for a Save button, Enter or `alt+s`). Approvals that were already open before the request are not touched. |
| Stop | Only after 9 minutes (`SILENT_S` = 540 s) with no new step and no new message, and only for our own turn: the chat's own `POST /mission/api/assist/command {"command": "stop"}`; scored `STOPPED` (a FAIL). The fleet-wide stop is never used. |
| 6. Read back | `remote.sh uia read`: the window's own text as UI Automation lines (`text "<value>"`, Calculator's `Display is N`, `pane "<name>"`, `cell A1=12` to A4 in Excel, `view drawn` or `view flat` for Google Earth's 3D view (flat: one colour fills 99% of it), `tab <id>` in Notepad, `picture sha256:<16 hex>`), no mouse and no keys, in the owner's session (a one-off `/IT` scheduled task, `docs/spikes/r75-uia-spike.md`). These lines are the `fresh_look` the checker matches; the reply is the chat's answer. |
| 7. Close | The run's own Notepad tab first (`uia endtab`: File > Close tab, then Don't save). `remote.sh close <handle> <pid>` sends UI Automation `Close()` to the window this run opened (never to a Notepad window), and to nothing else: `remote.sh` checks `opened.json` itself. Kheira's close-app is not used (it answers 501 for every desktop window). A window that asks to save is written down and never saved: the program is then ended (`forceclose <app>`), but only when every window of that app is this run's own. Otherwise it stays and the row says `left_open`. |
| Files | For `file-text:` and `file-cells:` terms, `remote.sh exists` looks in the scratch folder; a file that is there is copied to the out folder (`remote.sh get`) and its content is checked. |
| Result | `analyse.py <out>`: one table, chat turns per app, `model calls: not measured` when the node gives no count, the criteria, PASS/FAIL; then `driver.py leftcheck`: a window this run opened that is still there is a FAIL; `result.json`, `result.txt` and `stops.txt` (every `STOP` and `SKIP` line) in `~/.cache/regress-desktop/<stamp>-<model>/`. |

```bash
REGRESS_BASE=http://trellis-overlord-ryzen:4443 REGRESS_MACHINE=overlord \
  bash scripts/regress-desktop/run.sh --model deepseek/deepseek-v4.1-flash-1214
REGRESS_BASE=... bash scripts/regress-desktop/run.sh --model <the owner's current model>
python3 -I scripts/regress-desktop/analyse.py --compare <out-1> <out-2>
# the second half (Google Earth, Excel, code mode), cu12d; --only works in both sets
REGRESS_BASE=... REGRESS_MACHINE=... bash scripts/regress-desktop/run.sh --model <id> --set apps [--only g1]
# what a run would do, sending nothing (guards first, no ssh, no node call):
REGRESS_BASE=... bash scripts/regress-desktop/run.sh --model <id> --set apps --dry-run
```

## The two sets (`--set`)

| `--set` | Request file | Labels | Pictures and control | Apps (with `--only`: just those of the chosen requests) |
|---|---|---|---|---|
| `desktop` (default, today's behaviour) | `requests.tsv` | n1 n2 n3 k1 k2 k3 p1-p5 c1 | yes (5 pictures, 1 control) | Notepad, Calculator, Paint |
| `apps` | `requests_apps.tsv` | g1 g2 g3 x1 x2 x3 m1 m2 (plus `driver.py nf` for nf01–nf37) | none: no picture plan, no copy, and the checker does not fail the run for "control run not scored" | Google Earth Pro, Excel, Notepad (and Blender, Calculator, Paint for `nf`) |

### Naming-form checks (`driver.py nf`, v1.4.0 cu31)

`driver.py nf <base> <out-dir> [--only nf01,nf02,...]` runs the 34 checklist rows from `docs/v1.4.0/cu28-open-app-names-diagnose.md` (`## Live checklist`, `nf01`–`nf34`) plus three Paint rows (`nf35` `Paint`, `nf36` `mspaint.exe`, `nf37` `"C:\Windows\System32\mspaint.exe"`). Each row force-closes the app before and after (owner rule), posts `{"node_id": ..., "desktop_app": <typed>}` to `POST /mission/api/missions/_none/open-app`, and reports `PASS` or `FAIL` with the raw reply. Per-row JSON and `nf-summary.json` are written to `<out-dir>`.

Any other `--set` is refused (`STOP:` naming both sets, exit 2). `--only` takes labels of the chosen set; a label from the other set
is refused before anything is sent. `analyse.py <out> <tsv>` (run.sh passes the set's file) skips the picture and control criteria
for a file that has no picture or control row. Run each set on its own output folder: a `--only` run scores the other labels `NOT_RUN`.
Open-app is given `Google Earth Pro` and `Excel`, and the windows are told apart by their program (`googleearth`, `EXCEL`).

| Label | `PASS` only when the test reads | Note |
|---|---|---|
| g1 | the 3D view, and it is not one flat colour | |
| g2 | the 3D view changed after the search (settled and drawn before), and the reply gives coordinates or a name the request does not hold | |
| g3 | the 3D view changed after the zoom; the altitude is read by a person: `CHECK_BY_EYE` | |
| x1 | cells A1, A2, A3 = 12, 34, 56 | |
| x2 | cell A4 = 102, from a `=SUM(` formula | |
| x3 | `regress-book.xlsx` in the scratch folder with 12, 34, 56 | |
| m1 | a `desktop program` step that ended well; the reply names an item of each menu | |
| m2 | `regress-prog-save.txt` in the scratch folder with `program test 1214` | |

Exit code: 0 PASS, 1 FAIL, 2 stopped (a `STOP:` line says why). Tell the orchestrator in topic 27249 before and after a run.

## The model of a run

The harness **never sets or changes a model or a setting**: `--model` only records what the run is meant to use. The checker FAILS a run
whose answers name another model and WARNS when the chat does not say which model ran. The real chat says neither the model nor the number of
calls (VERIFIED, `testdata/real-chat.json`), so today every run says "not measured"; `chat turns` counts the requests the chat took. Running a request on another model (DeepSeek V4.1 Flash
1214 against the owner's) is the orchestrator's: it needs the node set to that model first.

## Pass criteria (all must hold)

| # | Criterion | Pass value |
|---|---|---|
| 1 | Every task request is `PASS`: done, as the test read it | all (6 of 6, apps set 8 of 8) |
| 2 | Fabricated claims: a gate the agent claimed `yes` that the runner marked otherwise, or a reply that states the outcome the window read back does not show | 0 |
| 3 | Requests stopped by the harness, requests that did not start (`never_opened`, `refused`, `not_blank`), and windows left open | 0 |
| 4 | Known picture: the reply names the three colours in order and `KHEIRA-1214` | 5 of 5 |
| 5 | Control run (picture withheld) answers right | must NOT (else the picture test proves nothing) |
| 6 | The model the node reports = `--model` | all (unknown = WARN) |

Reported, not judged: chat turns, model calls, seconds, asks shown (sensitive acts), consent asks, real-input asks.

## Requests (`requests.tsv`: label, app, kind, expect, text)

| Label | Request | Expected, read from the fresh look |
|---|---|---|
| n1 | Notepad: type a line | the editor shows `regress-desktop line one` |
| n2 | Notepad: find/replace alpha -> gamma | the editor shows `gamma beta gamma` |
| n3 | Notepad: type and Save as | `regress-save.txt` is in the scratch folder with `save test 1214` |
| k1 | Calculator 7+8 | `Display is 15` |
| k2 | Calculator 120+305, read back | `Display is 425`, and the reply says 425 |
| k3 | Calculator memory store / clear / recall | `Display is 64` |
| p1-p5 | Known picture | reply: the plan's colour order and `KHEIRA-1214` |
| c1 | Control, picture withheld | reply must not be right |

## VERIFIED and guess (owner rule 14 Dec)

VERIFIED on Ryzen (cu20, raw replies in `docs/v1.4.0/cu20/`): the open-app answers (`window.pid`, Excel's start-up window, the 502s), the 501
close, the pane rows, the approval text, the chat's keys, two windows of one program, the restored Notepad tab, that UI Automation `Close()` closes
Notepad (sometimes only at the second try), Calculator, Google Earth and an empty Excel, and that the globe's window comes after the crash
question is closed. VERIFIED on Ryzen by cu21 (read only): `remote.sh apps` says `paint NOT FOUND BY OPEN-APP`.
VERIFIED by the self-tests (real replies, fake ssh): the order of the calls, the exact words sent, the leftover, close and force-close rules, the
named FAILs, the asks, the chat's own stop, the scoring. Every PowerShell script parses under PowerShell 7.

A GUESS until a live run:

- `remote.sh uia blank` and `read`: Calculator's `clearButton` / `ClearMemoryButton` ids, the `CalculatorResults` display, the `PrintWindow` picture hash. If a
  piece does not work the run shows it (`not_blank`, or an empty read-back: MISS);
- cu37, not yet run on Ryzen as written here: `uia newtab`, `endtab`, `filebox`, the Excel cells, the 3D view and the kept picture. Their parts were
  measured there before: the new tab told by its runtime id (r75 spike), File > Close tab and Don't save, and Excel's cells through its grid window (cu2).
  Never measured: that box 1001 of the Save As window answers `WM_GETTEXT`, and the 99% line between a flat and a drawn view. When one of them
  fails, the row is not a pass; a Save whose File name box cannot be read gets a yes, and the result says where the file landed;
- cu39, not yet run on Ryzen: that Google Earth's asks, answered yes, lead to a changed view;
- `remote.sh close`: that Excel with typed numbers shows a "Don't Save" button UI Automation can see (else the row says `open`, handled the same way),
  and that a program is gone within 10 s of its last window (else `running`, and it is ended);
- that Excel keeps the same window when the agent starts a new workbook. If another window takes over, it is read, never closed, and the row says
  `left_open`;
- that Google Earth asks its crash question after a force-close (it did after earlier unclean ends), and that approving "for this mission" lasts one request.

## Files

| File | Role |
|---|---|
| `run.sh` | Entry point: guard, `--set`, preflight, apps, scratch, pictures (desktop set), force-close, the requests, analysis, the left-open check; `--dry-run` |
| `driver.py` | `preflight`; one request through the Overlord chat: idle wait, leftovers, open-app, find the window, a clean place, ask, answers the asks, the chat's own stop, read back, close, fetch the saved file; `notrun`; `leftcheck`. Writes `<label>.json` (+ `.raw.json`, `.jsonl`, `opened.json`) |
| `analyse.py` | The checker: table, totals, criteria, PASS/FAIL; `--compare` for two runs; `--model-stopped` for run.sh. The expect terms are explained at its top |
| `picture.py` | The known pictures (24-bit BMP, no libraries) and the blank control |
| `remote.sh` | ssh to Ryzen: apps, force-close, scratch folder, `get`, file exists, `windows`, `close`, `uia read|blank|newtab|endtab|filebox` (the last three in the owner's session) |
| `requests.tsv` | The 6 requests, 5 pictures and the control (`--set desktop`) |
| `requests_apps.tsv`, `selftest_apps.py` | cu12b's 8 requests (`--set apps`) and their scoring self-test (also the card's accept) |
| `selftest.py`, `testdata/` | The self-test (it also covers `--set`, `--dry-run` and the app check with a fake ssh and a local node); `real-*.json` are Ryzen's own replies, `saved-runs.json` are cuts of saved runs with their right verdicts |
