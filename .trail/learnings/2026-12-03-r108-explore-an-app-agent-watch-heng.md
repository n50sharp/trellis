---
title: "R108 explore-an-app: agent Watch/Learn rides app_name"
author: Heng
date: 2026-12-03
branch: sf/trellis-harness/t_60132a7c
cost: { minutes: 12, tokens: 236340 }
id: l-4e0fecf7
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/pane-host.test.ts
  - aux/packages/agent-runtime/src/pane-host.ts
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/tools/src/app_learn.test.ts
  - aux/packages/tools/src/app_learn.ts
  - aux/packages/tools/src/pane.test.ts
  - aux/packages/tools/src/pane.ts
  - aux/packages/aux-node/src/wire_learn.test.ts
  - skills/starter/explore-an-app/SKILL.md
  - aux/packages/mission/src/learn/cut.test.ts
---

Decided: the agent's full Watch/Learn (steps + data calls, ONE card) is started by app_learn start with explore/watch; the extras (explore, minutes, skill name, keep) travel packed in the app_name field as 'wl1:'+JSON (CoreAppLearnHost.hint in agent-runtime/pane-host.ts, decodeLearnHint in aux-node/wire_learn.ts) because aux-node/panes.ts (not owned by R108) forwards only action, pane_id and app_name of a pane.act {kind:'app_learn'}, and the core forwards only fixed pane.* methods. A skill 'save' is a 'stop' with keep:true. If panes.ts is ever opened, pass real fields and drop the packing. The agent's own clicks/typing are recorded by wrapping the pane actor's act (hookActor in wire_learn.ts) and feeding mission/src/learn/explore.ts agentEvents to LearnService.events; the element is named from the snapshot taken BEFORE the action (a target hint on the event) because the Recorder would otherwise look up the already-changed page. LearnService.cut/stop(name) let one session save one skill per path. Ruled out: editing PaneActor (pane/ not owned) and a second approval for the data-call half (preapprovedApi reuses the one card, like R106). Watch out: stop must call api.stop BEFORE service.stop (calls link to step timeline); the data-call side has its own 10 min cap (API_LEARN_CAP_MS) so a 15 min explore keeps recording steps after calls stop; a click on a link with no known href is checked after the fact (page origin) and undone with a navigate back; tests that share a process leak TRELLIS_SHARED_SKILLS_DIR from startServices, so exploreSetup in wire_learn.test.ts deletes it. Not done: explore on browser-extension tabs (E_UNAVAILABLE; add-on card).
