---
title: In the desktop test a pass means the test itself saw the job done
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_3eee0e69
cost: { minutes: 1, tokens: 8015 }
id: l-a9659c5e
scope: repo
status: active
src: agent
touches:
  - scripts/regress-desktop/analyse.py
  - scripts/regress-desktop/driver.py
  - scripts/regress-desktop/remote.sh
---

## Decided
A request passes only on something the harness reads itself: Excel's cells, the saved file, the 3D view, the text in its own Notepad tab. A reply can add to that, never replace it. ASKED_OK (it asked, was told no, nothing written) is its own verdict and still fails the run, because the job is not done.
The harness works in a Notepad tab it made and proved new, in front and empty; Windows brings the owner's tabs back on every start and the old blank step emptied one of them.
It says yes to one act only: the Save button, when it reads this run's full scratch path in the File name box.
In the code: score_task, score_save and read_requests (scripts/regress-desktop/analyse.py) refuse a task row with only reply: terms; new_tab, save_answer and take_steps (scripts/regress-desktop/driver.py); modes newtab, endtab, filebox and the CLOSE_PS Notepad branch (scripts/regress-desktop/remote.sh).

## Tried and ruled out
Reading the File name box from the UI Automation pane line: its name may be older than what is in the box, and a wrong yes would save outside the scratch folder. So filebox asks the box itself with WM_GETTEXT.
Close() on the Notepad window: it may close one tab only, maybe the owner's. The program is ended instead and the tabs come back.
Calling a repeated request word FABRICATED: x1's numbers are in the request, so repeating them is a MISS.
Taking 'Eiffel Tower' in the g2 reply as proof: it is in the request.

## Watch out
A Save can only get a yes while a Save As window is open. An ask for 'Save as' or ctrl+shift+s comes before there is a box to read, so it gets a No by design and the row ends in ASKED_OK (n3, m2).
Steps of an earlier chat turn are still in the chat's answer; take_steps skips those seen before the ask, or m1 would pass on an old program step.
endtab presses nothing when Notepad already asks to save something: that question may be about a tab of the owner's.
