---
title: "The no-action note counts desktop tool events, not only pane reports"
author: Heng
date: 2026-12-23
branch: sf/trellis-harness/t_e56c6e33
cost: { minutes: 11, tokens: 154803 }
id: l-6e2e8164
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/assist/evidence.ts
  - aux/packages/mission/src/chat/chat_turn.ts
  - aux/packages/mission/src/chat/cu48_desktop_note.test.ts
---

## Decided
The 'no action was run on the screen' line also ends desktop turns: chat_turn.ts answer() fed evidenceNote only the pane reports, and desktop tools never make one. screenSteps() in assist/evidence.ts now reads the turn's own tool events (desktop_act, desktop_program, pane_open, an app_op show command, a learned desktop op) and puts them beside the reports. The kind that ran last goes at the end, because the Overlord chat's reports arrive only after the turn, so arrival order cannot be used.

## Tried and ruled out
Counting every app_op that ran an op: its answer does not say whether it read or changed, so plain reads would hide a true warning. On the web only the show command's 'shown on the app screen: opened' line counts. For a learned desktop op (args.app starts 'desktop:' and args.op is given; without op it only lists) a failure is a failed step, and an ok answer counts only when its data is {done: true, steps: n}, which pane/src/desktop/replay.ts run() gives when the op read nothing (OP_ONLY_ACTED in evidence.ts matches formatOpAnswer's text).

## Watch out
- desktop_program's own acts raise no events: the count is read from its answer ('0 acts ran.' / 'No act ran.', tools/src/desktop_program.ts answer()). Change those words and the note is wrong again. A program whose acts all answered not-ok but which ended still counts as done.
- A failed desktop op counts as a failed step even if it only meant to read: the answer does not give the op's kind.
- NOT covered: a desktop op that returned a value is read as reading, also when it acted and then read. Its text is the same as a pure read's, so telling them apart needs the op's kind from outside evidence.ts (tools/src/app_op.ts or pane/src/desktop/driver.ts). Such a turn still gets the no-action note.
- NOT covered: an app command that changes something through app_op on a web app still gets the note; it needs formatOpAnswer in tools/src/app_op.ts to print the op's kind.
- NOT covered: tools called from inside execute_code raise no events (agent-runtime loop.ts goes straight to registry.runTool), so desktop acts made that way are not seen.
