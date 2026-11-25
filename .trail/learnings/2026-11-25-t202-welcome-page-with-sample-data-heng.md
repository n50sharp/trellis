---
title: T202 welcome page with sample-data fallback and key clearing
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_3eaffbd0
id: l-60128f02
scope: repo
status: active
replaces: l-1823989d
src: agent
---

Built welcome.html, welcome.css, welcome.mjs, welcome.test.mjs, and src/ui/welcome.static.test.ts. mountWelcome calls GET /mission/api/welcome, GET /ops/setup/provider, and GET /mission/api/flow, falling back to SAMPLE_WELCOME and showing #sample-tag ('Sample data') if GET /mission/api/welcome is unavailable. Uses createElement('option') + replaceChildren + setting select.value for browser and FakeDocument compatibility. Clears #ai-key in a finally block right after POST /ops/setup/provider regardless of outcome, omits key when empty, and only calls PUT /mission/api/welcome and flow navigation after provider POST succeeds.
