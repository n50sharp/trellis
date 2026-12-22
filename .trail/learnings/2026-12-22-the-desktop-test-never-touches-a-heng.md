---
title: The desktop test never touches a Notepad tab it did not make
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_3eee0e69
cost: { minutes: 4, tokens: 92081 }
id: l-4b96a280
scope: repo
status: active
replaces: l-5d975f5b
src: agent
touches:
  - scripts/regress-desktop/analyse.py
  - scripts/regress-desktop/driver.py
  - scripts/regress-desktop/remote.sh
  - scripts/regress-desktop/run.sh
  - scripts/regress-desktop/selftest.py
---

## Decided
The harness opens the app and asks the Overlord chat, as since cu21, but in Notepad it works only in a new empty tab it made. This takes over from the cu21 lesson, whose blank step emptied whatever tab Windows brought back; that wiped an unsaved tab of the owner's.
In the code (scripts/regress-desktop):
- new_tab in driver.py with `remote.sh uia newtab`: new by runtime id, in front and empty, or the row is not_blank and nothing is asked. `uia blank` refuses Notepad and only clears Calculator.
- A Notepad window gets no Close(), which may close one of the owner's tabs. endtab closes the run's own tab, then the program is ended, only when may_end_program sees that every window of it is this run's own.
- run.sh: an app that cannot start skips only its own rows (NOT_RUN, so the run fails) instead of stopping the set; Paint counts as startable by open-app's own rule. STOP and SKIP lines are kept in stops.txt.
Still true from the old lesson: the fake node in selftest.py serves replies Ryzen really sent (testdata/real-*.json), because an invented fake kept the self-test green while live runs failed; save a new reply first, never invent one. find_window looks for the window by answer.window.pid, because Excel's answer names its start-up window. Kheira's close-app is not used. remote.sh close refuses a window that is not in opened.json. run.sh force-closes the five apps once before the first request, after the app check. Model calls are None, not 0, when no transcript has a count.

## Tried and ruled out
Finding Calculator by program id alone: ApplicationFrameHost shows every Store app's window, so the handle is needed too. Closing a window that took over during the turn: it can be the owner's document, so it is only read and reported as left_open.

## Watch out
ssh to Ryzen prints a post-quantum warning on its error channel at every call; ps_run keeps that out of the answer.
A force-close can make Google Earth ask "Crash Detected" on its next start; find_window closes that question.
The new tab, the File name box and the cell reads have not run live as a whole; the first live run is the orchestrator's.
