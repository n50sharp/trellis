---
title: "Welcome Sign in to Claude: page keeps no code, Overlord only"
author: Heng
date: 2026-12-18
branch: sf/trellis-harness/t_30b73486
cost: { minutes: 25, tokens: 121596 }
id: l-af5ec49f
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/welcome.mjs
  - aux/packages/mission/static/welcome.test.mjs
  - aux/packages/mission/static/test-kit.mjs
  - aux/packages/mission/src/kanban/fakedom.ts
---

Decided: cs1b adds the Sign in to Claude flow inside ensureClaudeUi/renderClaudeAuth in aux/packages/mission/static/welcome.mjs (render at ~L805, startClaudeLogin/finishClaudeLogin/cancelClaudeLogin from ~L833). The pasted code is read from #claude-code, the box is emptied BEFORE the POST leaves, and the code lives only in that request body (no state field, no storage). A busy flag makes a double press post once. The last attempt's wording lives in state.claude.notice (wrong code, timed out) so the not-signed-in line does not overwrite it; fetchClaudeStatus clears it. The page overrides Claude Code's own not_signed_in line and hides its hint ('run claude auth login on this machine' would sign in the wrong Windows account) only when state.role is not minion: sign-in is the Overlord's only, minion pages keep the old status text. Cancel button, pagehide (opts.win), choosing another provider (onProviderChange) and a 10 minute page timer (opts.timers, unref'd) all send DELETE /mission/api/welcome/claude/login, and only when a sign-in is actually waiting. A 400 on the code post keeps the box (the server sign-in still waits); any other failure ends the page sign-in and sends a best-effort DELETE. Only an https:// url from the start route is shown as a link (target _blank, noopener). Ruled out: welcome.css (not owned; page-kit classes btn/btn pri/field-hint only), storing the code to retry. Watch out: the server's 409 on a timed-out code already carries the timed-out words, so the page shows errorMessage() as is. NOT verified: a real sign-in on Ryzen (the card's step 4, orchestrator after install); look in a real browser and the real claude link/plan strings are unchecked, only fake-fetch/fake-DOM tests ran.
