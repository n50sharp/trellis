---
title: regress-desktop asks the Overlord chat with owner-opened apps (cu12e)
author: Heng
date: 2026-12-20
branch: sf/trellis-harness/t_6ab61ba5
cost: { minutes: 24, tokens: 285422 }
id: l-9907f16d
scope: repo
status: active
src: agent
touches:
  - scripts/regress-desktop/selftest.py
  - scripts/regress-desktop/driver.py
  - aux/packages/aux-node/src/minion_pages.ts
  - aux/packages/mission/src/assist/api.ts
  - scripts/regress-desktop/selftest_apps.py
---

DECIDED: Ryzen has no minion, so a mission can only answer 'cannot run desktop apps' (all 12 requests of the 21 Dec run ended never_planned, no model call). scripts/regress-desktop/driver.py run() (L201+) now does what the owner does: wait for an idle chat, close only leftover windows this harness opened (<out>/opened.json) or known scratch (KNOWN_SCRATCH, the '*cu2-np.txt' Notepad tab), POST /mission/api/missions/_none/open-app {node_id, desktop_app}, blank the window (remote.sh uia blank, L128+ of remote.sh), then POST /mission/api/assist {screen:operate, text} with the leading 'Open X' rewritten to 'X is already open.' (already_open, L67), then read the window back (remote.sh uia read) as the fresh_look the unchanged scoring in analyse.py matches. Windows are told apart by the pane list row's app field ('desktop:notepad'), read live on Ryzen. A window the harness did not open is never closed: the request is status refused with the window named; open errors are never_opened; a window that stays full is not_blank. These three are FAIL rows in analyse.py (NOT_STARTED). The stop is only the chat's own POST /mission/api/assist/command after SILENT_S (540 s) with no new step or message; nothing under /ops/. RULED OUT: the mission path (create/plan/approve/start) was deleted, not kept behind a flag, because it can never run on Ryzen; reading the text through a mission card gate (not available in the chat path); closing an unknown Notepad to get a blank window (could lose the owner's text). WATCH OUT: NOT RUN LIVE in this card, so these are guesses until the n1 run: the PowerShell in remote.sh (Notepad ValuePattern.SetValue, Calculator clearButton/ClearMemoryButton ids, PrintWindow picture hash), open-app's pid being the window's pid, 'approve' meaning this chat only, and the chat answer carrying model/model_requests (else analyse warns 'not measured'). The apps set's '^picture sha256:' expect terms depend on that PrintWindow hash. NOT DONE: the live n1 proof on Ryzen, docs/v1.4.0/cu12e run files, the full run and DeepSeek (orchestrator's).
