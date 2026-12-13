---
title: N34 assist-panel voice/listbox/routing cleanup
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_92d5a2d6
id: l-ceb99196
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/ui/assist_panel_parts.static.test.ts
  - aux/packages/mission/static/assist-panel.mjs
  - aux/packages/mission/static/voice.mjs
---

Decided: exported detectLang and pickBrowserVoice from voice.mjs and imported them in assist-panel.mjs (removing detectReplyLang and duplicate pickBrowserVoice); extracted listboxKeys(list, ev, {onPick, onClose, allowEnter}) for slashList and mentionList keydown handling; extracted resolveRecipient(text, talk, {to, missionId}) for command/@agent/@machine/assist/task routing; extracted fail() inside submitPrompt for the two error cleanup blocks. Watch out: assist-panel-parts.test.mjs is bridged by src/ui/assist_panel_parts.static.test.ts (two levels up to static/).
