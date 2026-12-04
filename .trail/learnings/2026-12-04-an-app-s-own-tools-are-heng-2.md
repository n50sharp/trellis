---
title: "An app's own tools are a skill's first way: reads free, changes ask"
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_bccdd3ad
cost: { minutes: 11, tokens: 16745 }
id: l-515678c6
scope: repo
status: active
replaces: l-4a73a0d7
src: agent
touches:
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/mission/src/assist/explore_chat.ts
  - aux/packages/mission/src/learn/index.ts
  - aux/packages/mission/src/learn/objective.ts
  - aux/packages/mission/src/learn/replay.ts
  - aux/packages/mission/src/learn/seed.ts
  - aux/packages/mission/src/learn/service.ts
  - aux/packages/mission/src/learn/skillfile.ts
  - aux/packages/mission/src/learn/skilltest.ts
  - aux/packages/mission/src/learn/tool_way.ts
  - aux/packages/mission/src/learn/types.ts
  - aux/packages/pane/src/driver/seed_probe.ts
---

Decided: a skill saved by exploring can carry LearnedSkillData.tool (ToolWay: via mcp|api, endpoint, steps each marked read|change), tried BEFORE the direct address way and the clicks (replay.ts R116 block). The seed pass (seed.ts) now keeps SeedItem.tool (name, endpoint, params with schema examples); exploreObjectives asks surface.tool(item) -> tool_way.ts tryTool: a READ tool is called once with its schema example args and saved with a data done-check; a CHANGE tool is never called during exploring, saved untested only when every required input has an example, and always asks the owner at a run (LearnToolsPort.approve, wired to run approvals in wire_learn.ts). A declined change returns needs_input and does NOT fall back to clicks (that would do the same change around the owner's no). unsafeReason (skilltest.ts) makes a change-tool skill untested. Safety lives in toolClient (tool_way.ts): same origin only, no sign-in (node fetch has no cookies; pane fetch uses credentials omit via pane/src/driver/seed_probe.ts cdpToolFetch), timeouts, answer cut, private-looking tool or argument names refused. Ruled out: calling in-page action registry functions (no generic safe signature; the seed still lists them), guessing required string inputs (skipped with a plain reason), a new ReplayResult status (reused needs_input). Watch out: a tool-only skill has steps [] so cut() must not demand recorded steps when objective.tool is set; updateObjective drops the old tool unless the fresh one has it; apps whose MCP needs the owner's login answer 401 and simply get no tool way.
