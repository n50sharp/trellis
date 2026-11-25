---
title: welcome api error envelope
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_3630c96a
cost: { minutes: 1, tokens: 884 }
id: l-93f5dc1c
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/welcome/api.test.ts
  - aux/packages/mission/src/welcome/api.ts
---

handleWelcome in aux/packages/mission/src/welcome/api.ts sends errors as {error:{code,message}} like trust/api.ts and chat/api.ts (tasks.md HTTP shapes); api.test.ts asserts body.error.code, not only status.
