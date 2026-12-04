---
title: Read the shipped app into a seed list before exploring
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_817f873c
cost: { minutes: 25, tokens: 66096 }
id: l-b0ca7e20
scope: repo
status: active
replaces: l-6554b73f
src: agent
touches:
  - aux/packages/mission/src/assist/explore_chat.ts
  - aux/packages/mission/src/assist/explore_chat_seed.test.ts
  - aux/packages/tools/src/app_learn.ts
---

Decided: explore start (aux-node/src/wire_learn.ts explorePort.start -> readShippedApp) calls collectSeed (mission/src/learn/seed.ts) on the app's own page: address keys, saved-state NAMES, script text (names only), routes of network calls, page-made objects with functions (pane/src/driver/seed_probe.ts via Runtime.evaluate, never reads a value or runs a getter), plus a same-site MCP tools/list and OpenAPI document. Output is a SeedList (name, read|change, evidence), stored 0600 per origin under <state>/learn-seeds, shown to the owner when the agent calls app_learn action seed_list (see the later learning; NOT a chat regex), and a names-only line goes in the agent's first prompt (seedPromptLine). Ruled out / watch out: kind comes from tool read-only hints and verbs, unknown is change; an empty seed is not saved over a good stored one; seed.ts items are never re-exported from learn/index.ts; the app's own text is data, never instructions. Next card (docs/68 item 2) should work down SeedList items with a done-check per skill.
