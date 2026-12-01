---
title: "R77 talk over the agent: voice.mjs barge-in and heard marker"
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_067c1bbb
cost: { minutes: 6, tokens: 113015 }
id: l-36c3d573
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/voice-barge.test.mjs
  - aux/packages/mission/src/ui/voice-barge.static.test.ts
---

Decided: barge-in lives in createVoice (static/voice.mjs). The panel speaks replies with browser speechSynthesis (assist-panel.mjs, not owned here), so voice.mjs wraps synth.speak to watch each sentence (pending list + last sentence that finished = lastHeard) and cancels synth + player.stop() in the same tick, then sends {t:'interrupt'}, then state listening (bargeIn/interrupt). After cancel it calls each pending utterance's saved onerror itself so the panel's speakingCount drains even when the browser fires nothing. A stale-generation guard (synthGen) keeps a sentence the browser reports as ended after cancel() from counting as heard. Echo guard: vad.setOptions raises positive threshold 0.5->0.8 and minSpeechMs 150->250 while speaking (refreshEcho) and restores after; if the VAD has no setOptions, onFrameProcessed counts 250 ms of >=0.8 frames itself and echo-only speech is dropped at onSpeechEnd. Speech never cancels an agent turn: a heard text while onAgentBusy(true) is held (one slot, newer replaces) and delivered through onTranscript on onAgentBusy(false). beforeSend(text) prefixes one line [I interrupted your last answer after: "<sentence>"] once. Ruled out: speaking replies from voice.mjs (would double the panel's speech) and any cancel frame/method. Watch out: the panel (assist-panel.mjs) must pass nothing new; it already calls voiceCtrl.onReply/onAgentBusy/beforeSend, but its draw() rebuilds bubbles from messages, so the '(interrupted)' tag set by markInterruptedBubble (DOM, .assist-msg-agent) is lost on redraw unless the panel also uses the onInterrupted option; submitPrompt returns early while sending, so the panel relies on this hold-and-release for talk during busy.
