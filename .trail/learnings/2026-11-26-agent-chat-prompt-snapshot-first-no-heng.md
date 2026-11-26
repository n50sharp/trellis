---
title: "Agent Chat prompt: snapshot first, no promises, last turns of the chat in the prompt"
author: Heng
date: 2026-11-26
branch: acloop
id: l-c2538785
scope: repo
status: active
src: agent
touches:
  - "aux/packages/mission/src/assist/assist.ts#assistPrompt"
  - aux/packages/mission/src/assist/assist.test.ts
  - aux/packages/mission/static/assist-panel.mjs
---

Live check on 0.9.13-ui: What is on the screen was answered from the mission snapshot (no page text), a search request was answered with a promise and no pane_act, and the follow-up Read me the first title said it had no pane tool because every assist turn is a new agent session with no memory of the chat. Decided: PANE_HELP now says snapshot first for any question about the screen, act only with a ref from a snapshot, re-read after acting, never promise without the pane_act in the same answer, never say you cannot; assistPrompt carries the last 6 chat turns (Conversation so far) from the assist history; the Done lines say a snapshot was done without its page dump. The panel keeps a just-decided order row approved when a poll still reads it pending, and rewrites its text. Watch out: the prompt is the only memory of the chat; long turns are cut to 500 chars each.
