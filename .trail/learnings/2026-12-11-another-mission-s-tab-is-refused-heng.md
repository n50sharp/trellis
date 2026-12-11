---
title: "Another mission's tab is refused in the agent process, not only on the node"
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_2c5aa37f
cost: { minutes: 17, tokens: 229405 }
id: l-ae26f03f
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/pane-host.test.ts
  - aux/packages/aux-node/src/r205d_agent_turn_pane.test.ts
  - aux/packages/mission/src/runner/r205d_pane_claims.test.ts
  - aux/packages/mission/src/runner/pane_claims.ts
  - aux/packages/mission/src/runner/run.ts
  - aux/packages/agent-runtime/src/pane-host.ts
---

## Decided
A tab a mission holds is used only by that mission's session, and a second mission needing an app that cannot be split (a desktop app, the owner's attached tab) waits: one line, a look every 10 s, after 2 min the owner is asked, or in Supervisor the task stops.
Why in the agent process: the node names a pane call's session from the AGENT's latest running mission (runner.missionOfAgent), so a chat turn of the same agent passed as the mission and clicked its tab (R203 note). Only the pane host sees the real session id.
In the code: agent-runtime/src/pane-host.ts tabGuard reads the pane.list row's session and mission/src/runner/pane_claims.ts tabRefusal words the refusal; the app wait is MissionRunner #waitForApp in run.ts.

## Tried and ruled out
- Asking the runner's claim table (runner.claims) from the pane host: they are two processes. The node's TabHolds row is what crosses.
- Turning the check on in every CorePaneHost: older tests expect pane.act to be the first core call, so it is the claims option that probePaneHost sets.

## Watch out
- NOT fixed here: browserext/holds.ts sessionOfAgent still goes by agent, so with two missions running at once on one agent the node can refuse a mission its OWN tab. It should take the mission from a mission:<id> session id when the call carries one.
- desktop_act and desktop_snapshot carry no session id (tools DesktopToolHost), so a desktop app is guarded only by the runner's wait, not per call.
- A web app claims nothing unless the step got the owner's attached tab; a mission with its own pane never makes another wait.
