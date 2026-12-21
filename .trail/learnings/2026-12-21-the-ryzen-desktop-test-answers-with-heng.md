---
title: "The Ryzen desktop test answers with Ryzen's own saved replies"
author: Heng
date: 2026-12-21
branch: sf/trellis-harness/t_795cb8bd
cost: { minutes: 1, tokens: 5734 }
id: l-5d975f5b
scope: repo
status: active
replaces: l-9907f16d
src: agent
touches:
  - docs/v1.4.0/cu21/green.txt
  - docs/v1.4.0/cu21/red-ssh-warning.txt
  - scripts/regress-desktop/README.md
  - scripts/regress-desktop/analyse.py
  - scripts/regress-desktop/driver.py
  - scripts/regress-desktop/remote.sh
  - scripts/regress-desktop/run.sh
  - scripts/regress-desktop/selftest.py
  - docs/v1.4.0/cu21/red-main.txt
  - scripts/regress-desktop/selftest_apps.py
---

## Decided
scripts/regress-desktop asks the Overlord chat with an app the harness opened (Ryzen has no minion, so a mission can never run a desktop app). Since cu21 every shape it reads is one Ryzen really sent: testdata/real-*.json are copies of docs/v1.4.0/cu20 and of two run folders, and FakeNode in selftest.py serves exactly those, because the invented fake is what kept the self-test green while all live requests failed. If Ryzen's answer changes, save the new reply first, never invent one.
driver.py find_window: the program id is answer.window.pid and the real window is found by it in `remote.sh windows`, because Excel's answer names its start-up window 'Opening - Excel' (gone in seconds) and the pane list never has Excel. APP_IDS earth is 'desktop:google earth pro' (the name as typed to open-app). CONSENT_RE accepts 'I need your approval to do this: Let Kheira use X?'.
Closing: close-app is not called (501 for every desktop pane). driver.py close_ours uses `remote.sh close <handle> <pid>`, and remote.sh itself refuses a window that is not in opened.json (REGRESS_OPENED). A window that asks to save is never saved; the program is ended with `remote.sh forceclose <app>` only when may_end_program sees that every window of that app is this run's own. This mid-run end was not spelled out by the owner: it follows from 'unsaved text is discarded, never saved' plus the gate 'none left open', because Excel with typed numbers will ask to save and a second Excel open then fails.
run.sh force-closes the five apps once, just before the first request (owner, 21 Dec 2026), after the app check so that a STOP closes nothing. It needs only the apps of the chosen requests. `remote.sh apps` looks for Paint where open-app looks (System32, Windows folder), so --set desktop STOPS until cu23; run --only n1,n2,n3,k1,k2,k3.
analyse.py: model calls are None ('not measured') when no transcript has a count, never 0; chat turns are counted per app.

## Tried and ruled out
Waiting for the pane list after open-app (Excel is never in it). Finding a window by program id alone for Calculator: ApplicationFrameHost is one program id for every Store app's window, so uia and close take the handle too. Closing a window that took over during the turn: it can be the owner's document in the same Excel, so it is read only and reported as left_open. Closing Notepad's restored '*cu2-np.txt': Windows brings it back on every start, so the blank step empties it.

## Watch out
ssh to Ryzen prints '** WARNING: connection is not using a post-quantum ...' on its error channel at every call. ps_run used to mix that into the answer, so the line after ok was the warning; it now stays on stderr, and the fake ssh in selftest.py prints it too.
Force-closing Google Earth can make its next start show 'Google Earth Crash Detected'; find_window closes that question and takes the window that follows (seen once on Ryzen, cu20 B0).
Older learnings 'regress-desktop --set apps' (earth id desktop:googleearth, the needed apps fixed per set) and 'Ryzen desktop test never worked live' (driver.py line numbers) describe the scripts before cu21.
NOT DONE: no live run by the builder. Not proven on Ryzen: the blank step, the read-back, seeing Excel's 'Don't Save' button, that Excel keeps its window for a new workbook, and forceclose from inside this script. The live gate is the orchestrator's.
