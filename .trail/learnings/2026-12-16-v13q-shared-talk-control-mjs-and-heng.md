---
title: v13q shared talk-control.mjs and minion static allowlist
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_03dd4cdb
id: l-e6d66430
scope: repo
status: active
replaces: l-b237694c
src: agent
touches:
  - aux/packages/mission/static/talk-control.mjs
  - aux/packages/mission/static/assist-panel.mjs
  - aux/packages/aux-node/src/minion_pages.ts
---

Decided: Extracted the DOM-free Talk controller createTalk (TALK_LABELS, TALK_BUSY_ERROR, start/stop/toggle/mute/speakReply/loadStatus/close/talking, plus onReply/onAgentBusy/onToolStatus/onAnnouncement forwarding) into aux/packages/mission/static/talk-control.mjs, rewired aux/packages/mission/static/assist-panel.mjs (1926 -> 1780 lines) to call createTalk via onUi (deleting setVoiceUi, idleVoiceState, cancelSpeech, speakReply, startTalking, stopTalking, loadVoiceStatus, and applyBeforeSend), and added talk-control.mjs to PAGES (MINION_STATIC_NAMES) in aux/packages/aux-node/src/minion_pages.ts because assist-panel.mjs now imports ./talk-control.mjs and minion_pages.ts serves only allowlisted static files. Ruled out: moving prefetchVoiceAssets into talk-control.mjs because the browser add-on bundles voice assets locally; gating onError E_BUSY on talking because voice.mjs calls onState('error') before onError(msg); editing voice-echo.test.mjs or test-kit.mjs (outside owns:) to export the fake VAD/socket rig, so talk-control.test.mjs imports createVoice and tick with a local fake rig and K60 strings. Watch out for: passing the exact same synth object to both createVoice (speechSynthesis) and speakReply so voice.mjs echo guard sees spoken replies, and updating PAGES in minion_pages.ts whenever assist-panel.mjs gains a new static module import. Not done here (out of scope): sidepanel Talk UI + mic permission (v13s).
