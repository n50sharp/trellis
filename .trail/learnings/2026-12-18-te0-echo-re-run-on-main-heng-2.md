---
title: "te0 echo re-run on main: 3 of 8 runs, 0 POSTs, owner and control not run"
author: Heng
date: 2026-12-18
branch: sf/trellis-harness/t_62565e3c
cost: { minutes: 3, tokens: 73015 }
id: l-ed3e24d3
scope: repo
status: active
replaces: l-393d3d4a
src: agent
touches:
  - docs/v1.3.2/te0/echo_e2e.mjs
---

te0 (t_62565e3c): re-ran the Talk echo harness on main (a80675f4 is in main). Three runs wrote result files, all with 0 chat POSTs: -50 (Run A, lead 150), -38 (Run B, lead 45) and realistic-stop cut_-26_0 (Run C, run_cut_-26_0.json, 12:17, echo lined up with synth.speak within 16 ms, vad.realstart + 2 utt frames, reply not cut). NOT run to the end: -26 full echo, -14, tail, owner (real interruption, must be 1 POST) and none (control, must be 0), so the pass is NOT PROVEN and no echo POST was seen. Cause of non-completion: loaded Ryzen (load 7-27) plus a fragile marker-tone wait in docs/v1.3.2/te0/echo_e2e.mjs: -14_0 missed the tone (schedule wait -1699) after an 84 s micVAD start; tail_-26 never heard the tone and the page's idle close ended the session so page.evaluate threw at echo_e2e.mjs:170. CORRECTION of the earlier learning: the 'ReferenceError: toneT is not defined at echo_e2e.mjs:155' came from an older unkept version of the file; in the committed file line 155 is page.goto and let toneT is declared at line 168, and cut ran fine on it, so that is not a reproducible bug. Watch out: Run C's text 'The mission is running.' (reply echo) arrived 0.57 s before the idle ws close, so 0 POSTs there does not prove the echo guard in voice-echo.mjs dropped it; the harness needs a tail after the last text frame. Decided: no product fix card (nothing posted an echo). Next: te0b, make the tone wait robust and run owner and none first, only at load under 4.
