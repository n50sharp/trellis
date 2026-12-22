---
title: Which desktop test failures come from the test and which from Kheira
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_3eee0e69
cost: { minutes: 1, tokens: 7202 }
id: l-4bbe7430
scope: repo
status: active
replaces: l-97d1a329
src: agent
touches:
  - scripts/regress-desktop/analyse.py
  - scripts/regress-desktop/remote.sh
  - scripts/regress-desktop/run.sh
  - docs/v1.4.0/cu36-fulltest-144-diagnose.md
---

## Decided
Sort a failed desktop run by cause before blaming Kheira: some failures come from the test, others from the product. This takes over from the cu36 lesson, whose two test faults (no pass of the apps set proved its job; the Paint check looked only in System32) no longer describe the scripts.
In the code, the test side (scripts/regress-desktop): a pass needs the harness's own read (score_task and score_save in analyse.py), because x1 and x2 used to pass on numbers from the request. `remote.sh apps` finds Paint by open-app's own rule (exe, WindowsApps alias or Store package), because a stricter check stopped a set that Kheira could run. run.sh skips only the rows of an app that cannot start.
The product side (docs/v1.4.0/cu36-fulltest-144-diagnose.md):
- Excel x3: in Save As the File name box, Save and Cancel read as ControlType.Pane, so set value is refused (helper/uia-helper.ps1:515), the dialog is not in TopWindows (:470), and clicks and typing aim only at child windows of the named window (:127-157). With that code x3 cannot pass.
- Earth g3 raises an ask for an unnamed spot (driver.ts:76 of the pane package).

## Tried and ruled out
A 1.4.4 regression: the two release tars differ only in open-app naming and the plan-card prompt, and the Save As fault is already in the 1.4.2 run. The uia_stale lines as a cause (driver.ts:612, by design). Excel's own Button Save as proof that the dialog's Save can be a Button: it was not the dialog.

## Watch out
A pass saved by the scripts before cu37 proves nothing: read its asks and steps. Saved runs are in ~/.cache/regress-desktop and ~/kheira-test-results; shipped code can be diffed from ~/trellis-demo/release-v<x>/.
Not proven: why those controls read as Pane, and why Earth's globe is white (probes A and B in the cu36 doc). A white globe makes g1 a MISS.
