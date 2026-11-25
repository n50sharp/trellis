---
title: T202 welcome page static module and FakeDocument select handling
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_3eaffbd0
id: l-1823989d
scope: repo
status: active
src: agent
---

Built welcome.html, welcome.css, welcome.mjs, welcome.test.mjs, and src/ui/welcome.static.test.ts. In welcome.mjs, mountWelcome orders providers with default/nous first via orderProviders, populates <select> using createElement('option') + replaceChildren + setting select.value (compatible with both browser DOM and FakeDocument without select.add), clears #ai-key in a finally block right after POST /ops/setup/provider regardless of outcome, omits key when empty, and only calls PUT /mission/api/welcome and GET /mission/api/flow navigation after provider POST succeeds.
