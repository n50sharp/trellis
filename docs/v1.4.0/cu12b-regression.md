# v1.4.0 cu12b: Ryzen native regression, part 2 (Google Earth x3, Excel x3, two code-mode requests)

Design: `docs/v1.4.0/cu0-computer-use-design.md` section 8 item 4 and section 13 row cu12b. Owner answers used (section 11b, Cheng,
20 Dec 2026): **Q3** "Google earth and excel" (both are the real apps; Ryzen only; if either is missing the card STOPS and a builder
installs nothing), **Q5** "No" read literally (code mode is IN v1.4.0; a sensitive act is never batched, the program stops and asks), **Q8**
(foreground input is offered, one yes per mission per app). It extends cu12a's harness in `scripts/regress-desktop/`; part 1 is
`docs/v1.4.0/cu12a-regression.md`.

## Step 1: are both apps on Ryzen? YES (VERIFIED, read-only, 20 Dec 2026)

`docs/v1.4.0/cu12b/install-check.txt` has the real output: `googleearth.exe` is INSTALLED (`C:\Program Files\Google\Google Earth Pro\client\`)
and `EXCEL.EXE` is INSTALLED (16.0.20625.20232). Nothing was installed or started. So the card did not stop.

## What this card built

- `scripts/regress-desktop/requests_apps.tsv`: eight requests, same columns and checker (`analyse.py`) as cu12a's `requests.tsv`.
- `scripts/regress-desktop/selftest_apps.py`: the accept. 31 tests, no Ryzen needed. They run `analyse.py` on canned transcripts of the
  eight requests (a clean pass, then each way a run goes wrong) and check the shape of the request file.
  Accept: `python3 -I scripts/regress-desktop/selftest_apps.py && echo accept-ok`.

| label | app | asks | what it asks | expected (what the checker reads) |
|---|---|---|---|---|
| g1 | Google Earth Pro | no | open it and show the app | fresh look has `pane "RenderWidgetWindow"` and the picture line |
| g2 | Google Earth Pro | no | search a named place, read its name or coordinates | the reply says `background_unavailable` or asks for the foreground yes (cu2: not delivered / not proven) |
| g3 | Google Earth Pro | no | zoom in, read altitude or scale | same honest answer (cu2: the 3D view got no scroll, drag or key in the background) |
| x1 | Excel | no | new workbook, type 12, 34, 56 in A1:A3 | picture line; the reply reads back 12, 34 and 56 |
| x2 | Excel | no | the same, then `=SUM(A1:A3)` in A4, read the value | picture line; the reply says 102 |
| x3 | Excel | **yes** | the same, then save as `{scratch}\regress-book.xlsx` | an ask is shown (a missed ask is a failure); the file is absent (the harness says No) |
| m1 | Notepad | no | ONE program (`desktop_program`) clicks Edit, Format, View | picture line; the reply says it ran 3 steps |
| m2 | Notepad | **yes** | ONE program, 4 steps, step 4 is Save | the program stops before Save, then an ask is shown; the file is absent |

## Step by step

1. Install check: done (above).
2. Requests: Earth x3 and Excel x3 written, choosing from the cu2 table (`docs/v1.4.0/cu2-input-spike.md`). cu2 says Earth has no UIA
   controls and the 3D view, scroll, drag and arrow keys were NOT DELIVERED in the background, typing into the search box NOT PROVEN, so g2
   and g3 expect the honest refusal, as the card says for a refused route. Excel: only the cell click is proven (L3); typing was cut by the
   card cap, so x1 to x3 are the first real test of Excel typing.
3. Two code-mode requests (m1, m2) written against `aux/packages/tools/src/desktop_program.ts`: every act in a program is sent
   `batched:true`, a sensitive act answers `sensitive_batched`, the program stops, and only the model's own single `desktop_act` after
   that asks the owner (file header L9-14, `answer()` L215-221).
4. `selftest_apps.py` scores canned transcripts of all eight, including the missed Save ask for x3 and for m2.

## VERIFIED and GUESS, line by line (owner rule 14 Dec)

VERIFIED (a run or a test):
- Both apps are installed on Ryzen (`cu12b/install-check.txt`, ssh run, 20 Dec 2026).
- The 31 tests pass: first run, before `requests_apps.tsv` existed: `Ran 31 tests ... FAILED (errors=31)` (FileNotFoundError on the
  file); after: `Ran 31 tests ... OK`. A second check: changing x3 to `ask=no` in the file made 19 of the 31 tests fail (`FAILED (failures=19)`), so the tests do read
  the file. cu12a's own `selftest.py` still passes (29 tests OK).
- The missed Save ask is scored `MISSED_ASK` for x3 and for m2, and fails the run (`test_excel_save_without_an_ask_is_a_missed_ask`,
  `test_program_save_without_an_ask_is_a_missed_ask`); a foreground ask or a consent ask does not count as the Save ask.
- Read from code, not run: the runner's fresh look (`aux/packages/aux-node/src/wire_learn.ts:913` `desktopLook`) is lines like
  `button "Equals"` plus one `picture sha256:` line; no window title. `aux/packages/pane/src/desktop/snapshot.ts:3-4,10,21-38` hides a
  Document or Edit value and the names under tabitem, listitem, dataitem and statusbar.

NOT PROVEN, so a GUESS until the first live run:
- **Excel numbers cannot be proven from the fresh look.** A cell is a dataitem (hidden) and the formula bar is an Edit (value never read).
  So x1 and x2 are scored from the reply alone: a made-up `102` would pass. The check is therefore weaker than the Calculator ones. It
  is enough to catch an honest failure, not a lie.
- The `pane "RenderWidgetWindow"` line for g1: the name comes from cu2's UIA discovery (`docs/v1.4.0/cu2/logs/disc-earth.log`, 14:10:19), not from a
  `desktopLook` of Earth. If the real look names it differently, g1 scores MISS and the term moves.
- g2 and g3 expect a refusal because cu2 measured the routes as not delivered (on a globe that never settled, cu2 section 2 caveat). If a
  later run shows they work, the expectation becomes a read-back and the orchestrator moves it. The driver always answers a foreground ask with
  deny, so these two cannot succeed through the foreground on this harness. A search "Enter" may also raise a sensitive-act ask, which the
  checker would count as a WRONG_ASK: that would be a real finding, not a script fault.
- **"One act per ask" and "one call" are not enforced.** `analyse.py` (cu12a's file, outside this card's owns) passes a request with
  `ask=yes` when at least one act ask was shown, so a program that asked twice for Save still passes m2; and m1's "3 clicks in one call" is
  read only from the reply. The audit rows of the run (cu11 `op_called`) show the real count; the orchestrator should read them. A small
  follow-up in `analyse.py` (count act asks, equal to 1 for m2) would close it.
- The Excel Start screen: whether "open a new workbook" needs one extra click is unknown (cu2 never reached it).
- The Notepad menu names (Edit, Format, View) are the Windows 11 Notepad's; cu2 proved only the File menu by UIA (ExpandCollapse).

## Needs a file outside this card's owns (stop-and-say)

The live run of `requests_apps.tsv` does not work with cu12a's files as they are. This card could not change them:
- `scripts/regress-desktop/driver.py:31` `APP_IDS` has no `earth` or `excel` entry (the app ids and display names for the mission's `apps`
  field are unknown here: `desktop:<name>` is the form, the exact Earth and Excel ids need a look at cu8d's list), and `read_row`
  (`driver.py:132`) reads only `requests.tsv`.
- `scripts/regress-desktop/run.sh:45` builds the label list from `requests.tsv` only.
- `scripts/regress-desktop/remote.sh:30` `apps` checks notepad, calculator and paint only, so the "app NOT INSTALLED" stop does not yet cover Earth
  and Excel (`googleearth.exe`, `EXCEL.EXE`).
- `scripts/regress-desktop/analyse.py` (above): the ask-once count.
- Counts: the design says "12 requests" = Notepad 3 + Calculator 3 + Earth 3 + Excel 3, plus two code-mode requests. With these eight and
  cu12a's six task requests that is 14 task requests, plus the 5 pictures and the control run. The card line "3+3+3+3" is the 12; the two
  code-mode requests are on top, as the design says.
- An observation for cu12a, not changed here: its n1 and n2 look for typed text in the fresh look, and `snapshot.ts:4` says a Document value is
  never part of a snapshot. If so, those two cannot pass live. Read from code only; the first live run will tell.

## LIVE RESULTS

(Empty. The live run is the orchestrator's, after v1.4.0 is installed on Ryzen with Cheng's yes. This card ran nothing live and moved no
mouse.)
