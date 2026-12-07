---
title: nodePaneAgent never returns an agent that is not on the node
author: Heng
date: 2026-12-07
branch: v1012-r150
id: l-3cf07fd5
scope: repo
status: active
src: agent
---

decided: fleet.ts nodePaneAgent reads listAgents() once and returns 'overlord' if listed, else [fleet] agent only if it is listed, else the first listed agent; the configured agent is used unverified only when listAgents throws. Why: a stale or mistyped aux.toml [fleet] agent (e.g. 'ghost') was handed to core, which refuses a pane for an unknown agent (E_NOT_FOUND), so the hidden skill-test pane again left 'untested here: app not open' (R150 review F2). ruled out: changing nodeDefaultAgent (startMinion's task default) to verify the config too: that is old behaviour outside R150; RV-150b pins it as 'ghost'. watch out: tests in fleet.test.ts 'R150 F2' pin one list call per pane open and the ghost case.
