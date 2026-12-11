---
title: "Another mission's tab is refused in the agent process; only desktop apps make a mission wait"
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_2c5aa37f
cost: { minutes: 1, tokens: 20179 }
id: l-76a57e2a
scope: repo
status: active
replaces: l-ae26f03f
src: agent
touches:
  - aux/packages/agent-runtime/src/pane-host.ts
  - aux/packages/mission/src/runner/pane_claims.ts
  - aux/packages/mission/src/runner/run.ts
---

## Decided
- A mission's tab is refused to other sessions in the agent's pane host: the node names a pane call's session from the AGENT's running mission (runner.missionOfAgent), so a chat turn of that agent passed as the mission.
- Only a desktop app makes a second mission wait. A web app, the owner's attached tab too, gets the second mission its own tab: the owner's R180 words beat the R205 design, whose 'wait for the attached tab' was an unanswered question (Q3).
In the code: agent-runtime/src/pane-host.ts tabGuard (on via probePaneHost), mission/src/runner/pane_claims.ts, run.ts #waitForApp.

## Tried and ruled out
Waiting for the attached tab too: hung aux-node r180_one_session_per_tab 'the second gets its own new tab', both missions stuck.

## Watch out
- Not fixed: browserext/holds.ts sessionOfAgent still goes by agent, so with two missions running on one agent the node can refuse a mission its OWN tab; it should read the mission from a mission:<id> session id.
- desktop_act carries no session id, so the desktop is guarded only by the runner's wait.
