---
title: v13q shared talk-control.mjs extracted from assist-panel.mjs
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_03dd4cdb
id: l-b237694c
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/talk-control.mjs
  - aux/packages/mission/static/assist-panel.mjs
---

Decided: Extracted the DOM-free Talk controller createTalk (TALK_LABELS, TALK_BUSY_ERROR, start/stop/toggle/mute/speakReply/loadStatus/close/talking, plus onReply/onAgentBusy/onToolStatus/onAnnouncement forwarding) into aux/packages/mission/static/talk-control.mjs and rewired aux/packages/mission/static/assist-panel.mjs (1926 -> 1780 lines) to call createTalk via onUi, deleting setVoiceUi, idleVoiceState, cancelSpeech, speakReply, startTalking, stopTalking, loadVoiceStatus, and applyBeforeSend. Ruled out: moving prefetchVoiceAssets into talk-control.mjs because the browser add-on bundles voice assets locally; gating onError E_BUSY on talking because voice.mjs calls onState('error') before onError(msg); editing voice-echo.test.mjs or test-kit.mjs (outside owns:) to export the fake VAD/socket rig, so talk-control.test.mjs imports createVoice and tick with a local fake rig and K60 strings. Watch out for: passing the exact same synth object to both createVoice (speechSynthesis) and speakReply so voice.mjs echo guard sees spoken replies. Not done here (out of scope): browser-ext plumbing (v13r) and sidepanel Talk UI + mic permission (v13s).
