---
title: "Agent Chat chains pane actions: a click needs the snapshot refs first"
author: Heng
date: 2026-11-26
branch: acloop
id: l-403d95a0
scope: repo
status: active
src: agent
touches:
  - "aux/packages/mission/src/assist/assist.ts#createAssist"
  - aux/packages/mission/src/assist/assist.test.ts
  - aux/packages/aux-node/src/wire_ui_overlord.test.ts
---

Live check on 0.9.12-ui (both machines): Agent Chat answered Click Agents and search for Trellis with only a snapshot (or navigate), never the click or the typing. Cause: assist.ts ask() ran ONE pane_act per answer and appended the raw page dump; a click or type needs a ref, which only a snapshot gives, so the second step never came. Decided: ask() now hands each pane result back to the agent (same prompt plus the actions so far, followUpPrompt) and asks again, until the answer has no pane_act, a step is refused (REFUSED regex, not retried), the follow-up is not JSON (the last say stays) or MAX_PANE_STEPS (6) is hit; the final say is the agent last words plus one short Done line per action (first line of the result, 200 chars), not the page dump. Ruled out: a native pane tool loop for the assist turn (wire_ui_overlord runTurn drops the profile and session, every turn is a fresh planner-agent session, so the loop must carry its own history in the prompt). Watch out: wire_ui_overlord.test.ts scripted replies need a final no-pane_act answer after each action, or the loop consumes the next scripted action; assist.test.ts bans the words api key, token and secret in assist.ts.
