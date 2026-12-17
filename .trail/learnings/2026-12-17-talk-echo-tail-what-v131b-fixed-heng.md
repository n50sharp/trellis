---
title: "talk echo tail: what v131b fixed and what it costs"
author: Heng
date: 2026-12-17
branch: sf/trellis-harness/t_20a11b02
cost: { minutes: 42, tokens: 86636 }
id: l-75260398
scope: repo
status: active
replaces: l-ce64535b
src: agent
touches:
  - aux/packages/mission/static/voice-echo.mjs
  - aux/packages/mission/static/voice-echo.test.mjs
  - scripts/v131b_echo_tail_gate.mjs
  - docs/99-v131b-talk-echo-tail.md
---

Decided: the end of the agent's spoken reply posted as the owner's turn because a 1-2 word tail falls under isTtsEcho's 10-char minimum, both after HOLD_MS and in a barged capture (which skips the hold). isShortTailEcho in voice-echo.mjs compares such a phrase with the reply's last three words for 4 s. Echo alone cut the reply because the 250 ms loud counter fired before any transcript existed, so voice.mjs sendProbe/onProbeText transcribe first. Proved by scripts/v131b_echo_tail_gate.mjs on Ryzen: 5/10 failed on 91b29218, 10/10 twice on the branch. Ruled out: the audible ledger closing early. Watch out / NOT solved: an owner interruption now cuts about 2.2 s later (+4.2 s vs +2.0 s in the gate), and a 1-2 word interruption waits for end of utterance; a real short answer that repeats the reply's last words ('Later.' after 'now or later?') is dropped for 4 s. The gate is run by hand, it is not wired into merge checks. See docs/99-v131b-talk-echo-tail.md
