---
title: R77 Talk button and browser speechSynthesis in Agent Chat
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_85404feb
id: l-6dbad7a7
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/minion_pages.test.ts
  - aux/packages/aux-node/src/minion_pages.ts
  - aux/packages/mission/src/minionui/ui.test.ts
  - aux/packages/mission/src/minionui/ui.ts
  - aux/packages/mission/static/assist-panel.css
  - aux/packages/mission/static/assist-panel.mjs
  - aux/packages/mission/static/assist-panel.test.mjs
---

Decided: mounted voice.mjs and voice.css inside assist-panel.mjs (shared by overlord operate and minion pages), routed spoken transcripts through submitPrompt(text, { spoken: true }) with a mic mark (.assist-msg-mic) and beforeSend filter, and used browser speechSynthesis (splitSentences + en/zh voice pick + cancel() on Stop, once-only notice when no browser voice exists) instead of server Kokoro voice.say. Ruled out: editing voice.mjs/voice-player.mjs directly (outside card owns:) or calling voice.say() for replies. Watch out: FakeElement lacks removeAttribute(), so guard talkBtn.removeAttribute?.('title'); also minion_pages.ts PAGES and minionui/ui.ts static regex must both list voice.mjs, voice-player.mjs, and voice.css.
