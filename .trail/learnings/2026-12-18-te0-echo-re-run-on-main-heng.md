---
title: "te0 echo re-run on main: not finished"
author: Heng
date: 2026-12-18
branch: sf/trellis-harness/t_62565e3c
cost: { minutes: 7, tokens: 81874 }
id: l-393d3d4a
scope: repo
status: active
src: agent
touches:
  - docs/v1.3.2/te0-talk-echo-main.md
---

te0 (t_62565e3c): re-ran the Talk echo harness against main (a80675f4 in HEAD). Only -50 (lead 150) and -38 (lead 45) wrote result files, both with 0 chat POSTs; -26, -14, cut, tail, owner (real interruption) and none (control) never finished, so the pass is NOT PROVEN. Cause of non-completion is the loaded Ryzen box (load 7-27, VAD load 29-148 s) plus the harness: the fake mic file plays from browser launch so a slow page misses the marker tone ('no tone', wait -15954), and cut/tail hit 'ReferenceError: toneT is not defined' at docs/v1.3.2/te0/echo_e2e.mjs:155. Decided: no product fix card, nothing posted an echo. Watch out: at -50 dBFS run A got synth.cancel (queued 2) + ws interrupt at 202785 ms from echo that arrived 3.2 s before synth.speak; not proven as a product bug. voice.mjs:40-43,641-647 'No sound from the microphone' hint fires in harness runs because the mic wav is silent after the echo; probably a harness effect. Next: te0b, fix the harness (LOCAL_VAD_ASSETS, tone start after ready, toneT bug) and run only when load is under 4. NOT done: the 6 runs above.
