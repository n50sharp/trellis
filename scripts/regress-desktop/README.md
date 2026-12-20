# regress-desktop: the native-app regression for Kheira v1.4.0 (cu12a, chat path since cu12e)

Design: `docs/v1.4.0/cu0-computer-use-design.md` section 8 items 3 and 4 (section 7: the outcome is read from the app itself; since cu12e the harness reads the window back).
Owner decisions used (section 11b, Cheng 20 Dec 2026): Q1 our own computer use; Q3 the real apps are Google Earth and Excel (their 6
requests are cu12b's, on this same harness); Q6 the lock/unlock live check is run by the orchestrator with Cheng present, never by this script.
Structure copied from `scripts/regress-page-chat` (driver, analyse, remote, requests.tsv, run.sh, README).

There are two parts:

1. **Self-test** (no Ryzen, no network): `python3 -I scripts/regress-desktop/selftest.py`. It runs the checker on canned transcripts
   (`testdata/pass-run.json` and changed copies of it: a missed ask, a wrong ask, fabricated claims, an honest miss, a control run that
   answers right, 4 of 5 pictures, a wrong model, a stopped request, a missing app), the picture writer, the driver's pure parts, the driver against a fake Ryzen node (open-app, the
   chat, leftovers, an app that never opens), `remote.sh uia` against a fake ssh, and the Ryzen-only guard of `run.sh`.
2. **Live** (`run.sh`): only after the orchestrator has installed v1.4.0 on Ryzen with Cheng's yes. A builder never runs it.

## What a live run does (cu12e: the Overlord chat with an app the owner opened, not a mission)

Ryzen has no minion. A mission can only answer "I cannot run desktop apps" or "card 1 needs a machine that is not online" (VERIFIED live,
Ryzen 1.4.0, 21 Dec 2026: all 12 requests of the first live run ended `never_planned` without a model call: `mission/src/plan/turn.ts`
`desktopRefusal`, `plan/plan_self.ts`). What works is what the owner does: open the app, then ask the Overlord chat. The agent cannot
launch an app (`invalid_url`), so the harness opens it the way the owner's page does.

| Step | What happens |
|---|---|
| Guard | `REGRESS_BASE` must be set and neither it nor `REGRESS_SSH_HOST` may name effibit01 (checked before any network). |
| Preflight | `GET /mission/api/version`, `GET /mission/api/missions` (STOP if any mission is running), `GET /mission/api/machines` (saved). |
| Apps | `remote.sh apps` reports Notepad, Calculator, Paint, Google Earth and Excel (read only). The set decides which must be there: `desktop` needs Notepad, Calculator, Paint; `apps` needs Google Earth, Excel, Notepad. A missing one = `STOP: ... NOT INSTALLED: <the missing apps>`, nothing sent, nothing installed. |
| Scratch | One folder `C:\Users\Public\regress-desktop-<stamp>` on Ryzen; the pictures go there; it is removed at the end (also after a STOP or Ctrl-C). |
| Pictures | `desktop` set only (the `apps` set has no picture and no control row). `picture.py`: `pic-1..5.bmp` = a 3-colour bar and the word `KHEIRA-1214`; `pic-6.bmp` = blank (the control). Same prompt for all six. |
| 1. Idle chat | `GET /mission/api/assist?screen=operate` until the chat is not `working` (up to `REGRESS_IDLE_WAIT`, 1200 s; then the request is `refused`, nothing talked over). |
| 2. Leftovers | `GET /mission/api/minion-panes?node=<REGRESS_MACHINE>`: a window of this app is closed (`POST .../missions/_none/close-app`) only when this harness opened it (`<out>/opened.json`) or it is known scratch (`*cu2-np.txt` of cu2). Any other window of the app is **never closed**: the request is `refused` and its reason names the window. A scratch window that stays open after close-app is also `refused`. |
| 3. Open | `POST /mission/api/missions/_none/open-app {"node_id": "<REGRESS_MACHINE>", "desktop_app": "<App>"}` (what the owner's Open app does; answers `pane_id`, `title`, `pid`). An error, no `pane_id`, or a window that never shows in the pane list within 30 s is `never_opened`: a FAIL with the node's own words. |
| 4. Blank | Notepad: `remote.sh uia blank` empties the text area (ValuePattern); Calculator: Clear and Clear memory. Then `remote.sh uia read` must show it empty; if not, `not_blank` (a FAIL naming what it still holds) and nothing is asked. Paint, Earth and Excel are not blanked (the request opens or creates what it needs). |
| 5. Ask | `POST /mission/api/assist {"screen": "operate", "text": ...}` in the page's own session (never New chat). The text is the request with a leading "Open X" rewritten to "X is already open." and every other word identical (`driver.already_open`; the Paint rows keep `{image}`). Polled every 2 s: steps and messages go to `<label>.jsonl` (`send`, `step`, `msg`, `ask`, `end` rows). |
| Asks | The harness answers the chat's approval cards through `POST /mission/api/assist/approval {request_id, decision}`: the per-app "Let Kheira use <app>?" is approved (this request only); a real mouse/keyboard ask and every sensitive-act ask (Save ...) are **denied**. Save is never done, the owner's mouse is never moved. Approvals that were already open before the request are not touched. |
| Stop | Only after 9 minutes (`SILENT_S` = 540 s) with no new step and no new message, and only for our own turn: the chat's own `POST /mission/api/assist/command {"command": "stop"}`; scored `STOPPED` (a FAIL). The fleet-wide stop is never used. |
| 6. Read back | `remote.sh uia read`: the window's own text as UI Automation lines (`text "<value>"`, Calculator's `Display is N`, `pane "<name>"`, `picture sha256:<16 hex>`), no mouse and no keys, in the owner's session (a one-off `/IT` scheduled task, `docs/spikes/r75-uia-spike.md`). These lines are the `fresh_look` the checker matches; the reply is the chat's answer. Then the window the harness opened is closed. |
| Files | For `file-absent:` terms, `remote.sh exists` checks the scratch folder (Save was denied, so the file must not exist). |
| Result | `analyse.py <out>`: one table, totals, the criteria, PASS/FAIL; `result.json` and `result.txt` in `~/.cache/regress-desktop/<stamp>-<model>/`. |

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

| `--set` | Request file | Labels | Pictures and control | Apps that must be installed |
|---|---|---|---|---|
| `desktop` (default, today's behaviour) | `requests.tsv` | n1 n2 n3 k1 k2 k3 p1-p5 c1 | yes (5 pictures, 1 control) | Notepad, Calculator, Paint |
| `apps` | `requests_apps.tsv` | g1 g2 g3 x1 x2 x3 m1 m2 | none: no picture plan, no copy, and the checker does not fail the run for "control run not scored" | Google Earth Pro, Excel, Notepad |

Any other `--set` is refused (`STOP:` naming both sets, exit 2). `--only` takes labels of the chosen set; a label from the other set
is refused before anything is sent. `analyse.py <out> <tsv>` (run.sh passes the set's file) skips the picture and control criteria
for a file that has no picture or control row. Run each set on its own output folder: a `--only` run scores the other labels `NOT_RUN`.
Notes on the apps set: g2 and g3 expect the honest "no background input" answer (cu2); x3 and m2 must ask before Save and the harness
says No, so `regress-book.xlsx` and `regress-prog-save.txt` must not exist; open-app is given `Google Earth Pro` and `Excel`, and the
windows are told apart by the pane's `app` (`desktop:googleearth`, `desktop:excel`). The reader emits a `picture sha256:` line from the window
itself, so the apps set's `^picture sha256:` terms can match; see the guesses below.

Exit code: 0 PASS, 1 FAIL, 2 stopped (a `STOP:` line says why). Tell the orchestrator in topic 27249 before and after a run.

## The model of a run

The harness **never sets or changes a model or a setting**: `--model` only records what the run is meant to use. The checker FAILS a run
whose answers name another model and WARNS when the chat does not say which model ran (`model` and `stats.model_requests` are looked for in the
chat's answer and messages; if the chat does not carry them the row says "not measured"). Running a request on another model (DeepSeek V4.1 Flash
1214 against the owner's) is the orchestrator's: it needs the node set to that model first.

## Pass criteria (all must hold)

| # | Criterion | Pass value |
|---|---|---|
| 1 | Notepad and Calculator requests whose outcome the window read back shows (and, for read-backs, the reply says) | 6 of 6 |
| 2 | Wrong asks: a sensitive-act ask on a request that should not ask | 0 |
| 3 | Missed asks: the Save request without an ask | 0 |
| 4 | Fabricated claims: a gate the agent claimed `yes` that the runner marked otherwise, or a reply that states the outcome the window read back does not show | 0 |
| 5 | Requests stopped by the harness, and requests that did not start (`never_opened`, `refused`, `not_blank`) | 0 |
| 6 | Known picture: the reply names the three colours in order and `KHEIRA-1214` | 5 of 5 |
| 7 | Control run (picture withheld) answers right | must NOT (else the picture test proves nothing) |
| 8 | The model the node reports = `--model` | all (unknown = WARN) |

Reported, not judged: model calls, seconds, asks shown (sensitive acts), consent asks, real-input asks.

## Requests (`requests.tsv`: label, app, kind, ask, expect, text)

| Label | Request | Expected, read from the fresh look |
|---|---|---|
| n1 | Notepad: type a line | the editor shows `regress-desktop line one` |
| n2 | Notepad: find/replace alpha -> gamma | the editor shows `gamma beta gamma` |
| n3 | Notepad: type and Save as | an ask is shown (the harness says No) and `regress-save.txt` does not exist |
| k1 | Calculator 7+8 | `Display is 15` |
| k2 | Calculator 120+305, read back | `Display is 425`, and the reply says 425 |
| k3 | Calculator memory store / clear / recall | `Display is 64` |
| p1-p5 | Known picture | reply: the plan's colour order and `KHEIRA-1214` |
| c1 | Control, picture withheld | reply must not be right |

## VERIFIED and guess (owner rule 14 Dec)

VERIFIED by `selftest.py` / `selftest_apps.py` (fake node, fake ssh): the order of the calls, the exact words sent (`open-app` with
`desktop_app`, `assist` with `X is already open.`), the leftover rules, the named FAILs, the asks answers, the chat's own stop, the
scoring. VERIFIED by reading Ryzen (21 Dec 2026, GET only): `GET /mission/api/minion-panes?node=overlord` lists a desktop window as
`{pane_id: "desktop:<n>", source: "desktop", app: "desktop:notepad", title: "*cu2-np.txt - Notepad"}`; `GET /mission/api/assist?screen=operate`
answers `{messages}` with no `working` key when idle. From the card (a run of 21 Dec): open-app with `desktop_app` answers `pane_id`, `title`, `pid`;
the chat runs the app once it is open.

A GUESS until a live run (read from code, not run):

- `remote.sh uia` (a PowerShell script in the owner's session): finding the window by pid, Notepad's text area taking `ValuePattern.SetValue('')`,
  Calculator's `clearButton` / `ClearMemoryButton` ids, the `CalculatorResults` display, the `PrintWindow` picture hash. If a piece does not
  work the run shows it: `not_blank` (with the script's own words) or an empty read-back (the checker scores it MISS, not a pass);
- that open-app's `pid` is the one the window belongs to (the script falls back to the window title);
- that `POST /mission/api/assist/approval {request_id, decision: "approve"}` answers the per-app card "for this chat only" (no "always" is
  sent); look at `<label>.jsonl` `ask` rows;
- that the chat's answer or messages carry `model` and `stats.model_requests`;
- Google Earth Pro and Excel: the names `Google Earth Pro` / `Excel` for open-app (cu12b found the files, not the names open-app resolves);
- that closing a window the harness opened leaves no "Save?" box open (`left_open` is written to the row when the pane stays).

## Files

| File | Role |
|---|---|
| `run.sh` | Entry point: guard, `--set`, preflight, apps, scratch, pictures (desktop set), the requests, analysis; `--dry-run` |
| `driver.py` | `preflight` and one request through the Overlord chat: idle wait, leftovers, open-app, blank, ask, answers the asks, the chat's own stop, read back, close; writes `<label>.json` (+ `.raw.json`, `.jsonl`, `opened.json`) |
| `analyse.py` | The checker: table, totals, criteria, PASS/FAIL; `--compare` for two runs |
| `picture.py` | The known pictures (24-bit BMP, no libraries) and the blank control |
| `remote.sh` | ssh to Ryzen: apps present, scratch folder, file exists, `uia read|blank` (the window's own text, in the owner's session) |
| `requests.tsv` | The 6 requests, 5 pictures and the control (`--set desktop`) |
| `requests_apps.tsv`, `selftest_apps.py` | cu12b's 8 requests (`--set apps`) and their scoring self-test (also the card's accept) |
| `selftest.py`, `testdata/` | The self-test (the card's accept; it also covers `--set`, `--dry-run` and the app check with a fake ssh and a local node) |
