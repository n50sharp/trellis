---
title: "Talk in the side panel is the pages' Talk controller with a mic gate"
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_7f97bbba
cost: { minutes: 16, tokens: 225790 }
id: l-fa124898
scope: repo
status: active
src: agent
touches:
  - aux/packages/browser-ext/src/sidepanel.ts
  - aux/packages/browser-ext/src/sidepanel_api_flow.test.ts
  - aux/packages/browser-ext/src/sidepanel_status.test.ts
  - aux/packages/browser-ext/src/sidepanel_talk.ts
  - THIRD_PARTY_NOTICES.md
  - aux/packages/browser-ext/src/mic_permission.ts
  - aux/packages/browser-ext/static/mic-permission.html
  - aux/packages/browser-ext/static/sidepanel.css
  - aux/packages/browser-ext/static/sidepanel.html
  - docs/voice.md
---

Decided: sidepanel_talk.ts createPanelTalk draws talk-control.mjs createTalk in the composer strip; it never calls createVoice, so the state words, the echo guard and speakReply stay shared. createTalk keeps its wsUrl for life (voiceCtrl is made once), so createPanelTalk.sync closes the controller and makes a new one when the node origin changes, and makes none until voice/bundle.min.js is found in the add-on. The mic grant is a beforeStart hook (mic_permission.ts ensureMicrophone, ported from Hermes 0.4.2); Talk clicked during the wait must abort that wait, because the controller is not talking yet.
Ruled out: a second send path for speech. sidepanel.ts ask(text, spoken) is shared by the form and Talk; spoken text skips slash commands and leaves the typed draft alone. The form's submit listener must keep awaiting ask: sidepanel_status.test.ts awaits the listener to see the status line clear.
Watch out: the older panel tests import sidepanel.ts with stub DOMs, so anything renderState touches on an element (dataset, setAttribute) must exist in those stubs, and document/window addEventListener are called with ?.. ryzen-test.sh leaves docs/ out, so a test that reads docs/voice.md is skipped there.
NOT done: no live check. That Edge gives the side panel a mic stream after the grant, and that VAD/ONNX run under the add-on's CSP, are both unproven until someone clicks Talk in the unpacked add-on.
