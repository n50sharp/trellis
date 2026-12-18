---
title: "k62b: step answer keeps its Markdown in the mission chat"
author: Heng
date: 2026-12-18
branch: sf/trellis-harness/t_0c5be32c
cost: { minutes: 24, tokens: 89413 }
id: l-628e58ee
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/assist/assist.ts
  - aux/packages/mission/src/runner/progress.ts
  - aux/packages/mission/src/runner/step_loop.ts
  - aux/packages/mission/src/assist/assist.test.ts
  - aux/packages/mission/src/runner/k62b_result_markdown.test.ts
  - aux/packages/mission/src/runner/r148_verbose_steps.test.ts
  - aux/packages/mission/src/chat/project.ts
  - aux/packages/mission/src/runner/review_reach_t_f4f692b4.test.ts
---

Decided: the runner's 'result:' chat post uses resultText (progress.ts:57, new) not plainText: keeps line breaks and tables, drops fences, untrusted wrappers, JSON dumps, 'Step done' and 'step N:' lines, cap RESULT_TEXT_MAX=1500 cut at the last line end with a '…' line (step_loop.ts:719). plainText stays for one-line status lines (step_loop.ts skill 'said', 160 chars). missionAgentPrompt (assist.ts ~586) now ends with PLAIN_REPLY only: the 'Start your reply with your name only' line is gone; REPLY_STYLE text untouched (k62d option A, one shared style). Ruled out: keeping fenced blocks (chat/project.ts isTraceLine drops any progress line containing three backticks, so a fence would hide the whole result). Watch out: NOT DONE and outside owns: chat/project.ts:222-226 readableLine caps every task_progress line at PROGRESS_LINE_MAX=600 and cuts mid-line, so the mission chat still shows only the first 600 chars of a long answer (probe run: runner posted 1453 chars, chat line was 600 ending in '…'). A short table (under 600) reaches the chat intact (k62b_result_markdown.test.ts). Raise that cap (to about 1600) in a card that owns chat/project.ts.
