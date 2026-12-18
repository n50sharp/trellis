---
title: "r181 five quick POSTs: order comes from the chat, not a timer"
author: Heng
date: 2026-12-18
branch: sf/trellis-harness/t_bb687609
cost: { minutes: 1, tokens: 1461 }
id: l-6f768169
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/r181_minion_queue.test.ts
---

Decided: in aux/packages/aux-node/src/r181_minion_queue.test.ts (test 'minion page HTTP: five quick POSTs', ~L70) each POST goes out only after the page's chat has taken the one before. The test wraps chat.ask with a spy that resolves a per-question promise the moment ask(Qi) is called. wire_ui_minion.ts ask() (~L801) reaches queue.run (createChatQueue in mission/src/assist/turn_queue.ts) with no await before it, so a message's place in the queue is fixed at that call. Assertions are unchanged (200 x5, A1..A5, history order). Ruled out: a longer spacing than 12 ms (still a timer, only slower); waiting on the HTTP 'request' event (the body is read async, so two requests can still swap before ask is called). Watch out: the old timed version could only fail inside the full aux-node run, where node --test runs the files at once and the Ryzen VM is loaded; looping the one file never shows it, so loop the whole package to reproduce a flake. Other aux-node tests flake the same way under full-suite load: 'K1 explore port closing + continuedFrom + no 3rd verify', 'startPanes', 'routes live.lease for ext- tabs', 'Learn API: the node Stop and a closed pane end a session'.
