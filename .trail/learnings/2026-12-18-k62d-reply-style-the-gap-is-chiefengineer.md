---
title: "k62d reply style: the gap is the runner cut, not the prompt"
author: chiefengineer
date: 2026-12-18
branch: main
cost: { minutes: 25 }
id: l-1b5f8045
scope: repo
status: active
src: agent
touches:
  - "aux/packages/mission/src/runner/progress.ts#plainText"
  - aux/packages/mission/src/runner/step_loop.ts
  - aux/packages/agent-runtime/src/reply_style.ts
---

decided: one reply style on both chats = keep REPLY_STYLE (aux/packages/agent-runtime/src/reply_style.ts:5) as the only copy; every chat session already imports it via session_store.ts:225 withBuiltInRules (default_rules.ts:68). The mission chat loses tables because step_loop.ts:718 plainText(said, RESULT_MAX) joins all lines and clips at 400 (progress.ts:28-46), so the fix is a line-keeping step-answer path in the runner, not a prompt edit.
ruled out: a 'both personas carry the style block' test as the k62b proof: it passes on main (both agents already get REPLY_STYLE), so it cannot fail first. Also ruled out B (plain replies): against the owner's words and it does not fix the line-break loss.
watch out: action/status lines (progress.ts:152 actionLine, steps.ts:788 'I stopped at step') must stay one line; the path from task.progress to the mission chat GET was not followed end to end, test it before trusting progress.ts alone. assist.ts:586 'Start your reply with your name only' contradicts REPLY_STYLE 'Do not start with your name'.
