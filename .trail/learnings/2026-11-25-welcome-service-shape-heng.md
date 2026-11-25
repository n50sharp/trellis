---
title: welcome service shape
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_3630c96a
cost: { minutes: 4, tokens: 64443 }
id: l-50395401
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/welcome/api.ts
  - aux/packages/mission/src/welcome/welcome.ts
  - aux/packages/mission/src/welcome/flow.ts
  - aux/packages/mission/src/welcome/providers.ts
  - aux/packages/mission/src/welcome/index.ts
---

T196: createWelcome.save writes [model."<id>"] to models.toml (replaces the same section, keeps others) and rewriteAgentModel on agents overlord+assistant (missing skipped, deps.agents overrides; assistant name is a guess until T197). Provider presets are data in welcome/providers.ts; google has no model list (no ids named in repo, free model id works). handleWelcome accepts (req,res,deps) or (deps,req,res) because the stub and card disagreed. get() before save pre-fills from agent profile + models.toml, done false.
