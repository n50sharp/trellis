---
title: V13M open app on machine matching
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_c13b7d0f
id: l-8c6b12f0
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/assist/chat_actions.ts
  - aux/packages/mission/static/chat-cards.mjs
---

Decided: in chat_actions.ts pageActionOf, accept any machine text after 'on' and convert BARE_HOST to https://... without adding a trailing-word pattern. In chat-cards.mjs, matchOption matches exact then unique substring across id, shown text, display name, and host without trellis-m-/trellis-overlord- prefix, and open_app prefills the URL before checking machine so not-found/ambiguous keeps the Open app form open and prefilled. Ruled out: stripping trailing 'machine' in chat_actions.ts.
