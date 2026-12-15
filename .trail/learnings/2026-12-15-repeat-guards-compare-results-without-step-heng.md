---
title: "Repeat guards compare results without step numbers, clocks and view ids"
author: Heng
date: 2026-12-15
branch: sf/trellis-harness/t_9a22dd4f
cost: { minutes: 10, tokens: 132030 }
id: l-65256562
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/turn_stop.test.ts
  - aux/packages/agent-runtime/src/turn_stop.ts
  - aux/packages/tools/src/guard.ts
  - aux/packages/tools/src/registry.ts
  - aux/packages/tools/src/guard.test.ts
  - aux/packages/agent-runtime/src/session_store.ts
  - aux/packages/tools/src/pane.ts
  - aux/packages/tools/src/page_view.ts
---

Decided: tools/src/guard.ts sameResultText (exported through registry.ts, so @trellis/tools has it) swaps step N of a pane.ts stepLine, and the clock and view ids of a page_view.ts header, for fixed tokens. Used in exactly two places: LoopGuard.after() hash and turn_stop.ts resultKey (the failure key in afterTool). The text the model sees is untouched; only comparison uses it. New in turn_stop.ts afterTool: when the guard steered a page tool (details.steer on the result, tool in PAGE_TOOLS) and the same result comes STEER_REPEAT_LIMIT (3) more times in a row, the turn ends with the plain repeat line saying 'six times'. Never in an exploring turn or during an approval wait. Ruled out: running sameResultText on the whole text with loose regexes (a page that says 'Step 1 of 3' or 'at 10:15:11' would look unchanged); the patterns are anchored to line starts of the real headers. Also ruled out: using the squashed normalizeToolError text for the key (whitespace collapse breaks the line anchors; normalizeToolError stays for the message the owner reads, so it never shows step # tokens). Watch out: the FIRST look at a pane is a full 'page view' and later looks say 'no change', so a failing act after a fresh pane counts one failure less (tests seed a look first). Not covered: a dropdown whose lines change every look (K25).
