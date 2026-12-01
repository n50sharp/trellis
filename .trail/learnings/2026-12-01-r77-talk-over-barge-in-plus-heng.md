---
title: "R77 talk-over: barge-in plus a redraw-proof (interrupted) tag"
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_067c1bbb
cost: { minutes: 3, tokens: 61606 }
id: l-e5aaea6b
scope: repo
status: active
replaces: l-36c3d573
src: agent
---

Decided: barge-in lives in createVoice (static/voice.mjs). voice.mjs wraps the panel's speechSynthesis.speak to track each sentence and last-heard (lastHeard), then on VAD speech start does player.stop + synth.cancel in the same tick, sends {t:'interrupt'}, then sets listening (bargeIn/interrupt). Echo guard raises the VAD threshold 0.5->0.8 and minSpeechMs 150->250 while speaking and restores after (refreshEcho). A held utterance waits for onAgentBusy(false) and the next send gets beforeSend's marker line. The '(interrupted)' history tag: assist-panel.mjs draw() rebuilds the log from its messages array (log.replaceChildren) and that file is not owned by this card, so a tag appended to the DOM bubble vanished at the next draw. Fix is inside voice.mjs: markInterruptedBubble records {key = bubble text, n = which same-text agent bubble} in interruptedMarks (also saved in localStorage trellis.voice.interrupted, last 20), and a MutationObserver on .assist-log (watchLog, started in start(), disconnected in teardown via unwatchLog) re-tags matching bubbles after each redraw via reapplyInterruptedTags. Ruled out: editing assist-panel.mjs to carry an interrupted flag on the message (out of owns; would be the cleaner long-term fix); tagging by index only (history can grow above). Watch out: matching is by displayed text, so the observer only watches childList of the log (the tag is a child of the bubble, not of the log, so it cannot loop); static test voice-barge.test.mjs uses a fake log with replaceChildren and a fake MutationObserver, keep both in sync with the panel if its markup changes (.assist-log, .assist-msg-agent, .assist-msg-text).
