---
title: Read the shipped app into a feature seed list before exploring
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_817f873c
cost: { minutes: 11, tokens: 201865 }
id: l-6554b73f
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/aux-node/src/wire_learn_seed.test.ts
  - aux/packages/mission/src/assist/explore_chat.ts
  - aux/packages/mission/src/assist/explore_chat_seed.test.ts
  - aux/packages/mission/src/learn/index.ts
  - aux/packages/mission/src/learn/seed.test.ts
  - aux/packages/mission/src/learn/seed.ts
  - aux/packages/pane/src/driver/seed_probe.test.ts
  - aux/packages/pane/src/driver/seed_probe.ts
  - skills/starter/explore-an-app/SKILL.md
---

Decided: explore start (aux-node/src/wire_learn.ts explorePort.start -> readShippedApp) calls collectSeed (mission/src/learn/seed.ts) on the app's own page: address keys, saved-state NAMES, script text (names only), routes of network calls, page-made objects with functions (pane/src/driver/seed_probe.ts, run through Runtime.evaluate, never reads a value or runs a getter), plus a same-site MCP tools/list and OpenAPI document. Output is a SeedList (name, read|change, evidence per item), stored 0600 per origin under <state>/learn-seeds, shown on request in chat (explore_chat.ts matchSeedShow -> port.seedList), and a short names-only line goes in the agent's first prompt (seedPromptLine). Kind: tool readOnlyHint / GET = read, unknown = change (safe side); address keys = read (exploring may navigate anyway), saved state = change. Ruled out: calling any tool to learn what it does (tools/call is never sent; probe refuses any POST except initialize / notifications/initialized / tools/list, in seed_probe.ts and fetchSeedProbe); fetching other sites' scripts (counted in a note only); keeping values or secret-looking names (auth/token/key/session words are dropped and counted); free-text tool descriptions in the agent prompt (prompt-injection risk: only short plain names pass). For the owner's own-browser tab (no CDP) fetchSeedProbe reads the page HTML from the node, so it misses saved state, globals and network routes. Watch out: strip-only TypeScript (no constructor parameter properties); humanize is already exported from learn/index.ts by another module, so it is not re-exported; an empty seed is not saved over a good stored one; the starter skill text lives at repo-root skills/starter/explore-an-app/SKILL.md (outside this card's owns), so the agent hint rides the prompt instead. Next card (docs/68 item 2) should work down SeedList items with a done-check per skill.
