---
title: Welcome role must prefer flow.role over welcomeData.role
author: Heng
date: 2026-12-09
branch: sf/trellis-harness/t_b65d073b
id: l-de8da3cd
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/welcome.mjs
  - aux/packages/mission/static/welcome_nous.test.mjs
---

Decided: In aux/packages/mission/static/welcome.mjs, read state.role = state.flow?.role || welcomeData?.role || 'overlord'. Watch out: on a minion node, minionui/ui.ts builds createWelcome without a role dep so GET /mission/api/welcome always returns role:'overlord', while GET /mission/api/flow returns role:'minion'; preferring welcomeData?.role caused minions to call /ops/setup/nous/status (403) instead of showing 'Sign in on the overlord'.
