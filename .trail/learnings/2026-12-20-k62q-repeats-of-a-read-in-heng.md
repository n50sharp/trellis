---
title: "k62q: repeats of a read in one reply get the first read's text, never count toward the repeat stop"
author: Heng
date: 2026-12-20
branch: sf/trellis-harness/t_4bfc0dd3
cost: { minutes: 27, tokens: 161284 }
id: l-60321f63
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/turn_stop.test.ts
  - aux/packages/agent-runtime/src/turn_stop.ts
  - aux/packages/agent-runtime/src/r181_wall_hang.test.ts
  - aux/packages/mission/src/card/accept.test.ts
  - aux/packages/mission/src/runner/card_evidence.test.ts
  - aux/packages/mission/src/runner/card_loop.test.ts
  - aux/packages/mission/src/runner/card_loop.ts
  - aux/packages/tools/src/pane.ts
  - aux/packages/agent-runtime/src/session_store.ts
---

Decided: in turn_stop.ts beforeTool, an identical look-only call in one reply (sameCallEarlier) is still blocked (not run, not a step) but its block reason is now the first call's own result text (ReplyReads.answers, filled by afterTool). It no longer touches any stop counter; dupKey/dupCount were deleted. Cause (Opus 5.5, Ryzen 20 Dec, m2.jsonl): the old 3rd in-reply copy called stopTurn(repeat) and the owner saw the GUARD's line 'I could not read the page three times' (repeatDuplicateMessage), not the model's; the first read had worked. Pane tools are parallelSafe:false so registry.ts:210 makes the whole reply run sequentially (pi agent-loop.js executeToolCalls: any sequential tool => executeToolCallsSequential), so the first result exists before its copy is asked. A reply of only parallelSafe tools (read_file, list_dir) prepares all calls first: no result yet, the copy keeps the 'Not run ... use its result' line (the model gets the first result in the same batch). Ruled out: letting the copy run (pane_snapshot then answers 'no change' via PageViews, not the same text, and costs a read); a stop counter for in-reply bursts (it was the bug); matching results to call ids in a parallel reply (ReplyReads.overlap drops the answer instead of guessing). Still true: the same read over and over across replies stops via K26 steerKey (turn_stop.test.ts K26-3, r181 k62q loop test); failure repeats via failKey. Watch out: the copy is a block, so pi marks it isError (agent-loop.js prepareToolCall) and the owner's step list shows it as failed with the page text; fixing that needs loop.ts/session_store.ts (not owned). Seven copies of a 12k-char page go to the model word for word (token cost, trimmed from later turns by page_history). Not done: no live Opus rerun; page_history.ts and pane.ts needed no change.
