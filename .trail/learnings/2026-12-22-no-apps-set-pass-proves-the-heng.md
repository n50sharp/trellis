---
title: No apps-set PASS proves the desktop job was done
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_8d6ad565
cost: { minutes: 1, tokens: 5453 }
id: l-97d1a329
scope: repo
status: active
replaces: l-03ce6a9d
src: agent
touches:
  - docs/v1.4.0/cu36-fulltest-144-diagnose.md
  - scripts/regress-desktop/remote.sh
---

## Decided
cu36: three 1.4.4 full-test failures split by cause, and every apps-set row checked, docs/v1.4.0/cu36-fulltest-144-diagnose.md. Count a test row as done only when the test reads the outcome itself. No product or test file changed. Proven: the Paint stop is the test's own check (scripts/regress-desktop/remote.sh:195-201 wants the exe in System32, helper/uia-helper.ps1:715-719 also starts the Store app). Excel x3: in Save As the File name box, Save and Cancel read as ControlType.Pane so set value is refused (uia-helper.ps1:515), the dialog is not in TopWindows (:470), and TrellisUiaInput.At and Focus (:127-157) aim only at child windows of the named window, so clicks and typing do not go to the dialog. Earth g3 failed only on the ask for an unnamed spot (driver.ts:76).
## Tried and ruled out
A 1.4.4 regression: the two release tars differ only in open-app naming and the plan-card prompt, and the Save As fault is in the 1.4.2 run ~/.cache/regress-desktop/20261221T231748Z. Reading PASS as done: analyse.py score_task passes g1 with no reply check, g2/g3 on a word like foreground, x1/x2/m1 on a number in the reply (cells and menus never read), x3/m2 on any act ask plus no file. uia_stale as a cause (driver.ts:612, by design). Excel's own Button Save (run 20261222T021834Z) as proof the dialog's Save can be a Button: it was not the dialog.
## Watch out
Saved apps runs are in ~/.cache/regress-desktop too, not only ~/kheira-test-results. Shipped code can be diffed from ~/trellis-demo/release-v<x>/ tars. NOT proven: why the controls read as Pane, and why Earth's globe is white (probes A and B in the doc, not run).
