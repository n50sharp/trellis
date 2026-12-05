---
title: "D108i pane reads send page changes, not pages"
author: Heng
date: 2026-12-05
branch: sf/trellis-harness/t_c4bc2f29
cost: { minutes: 18, tokens: 234746 }
id: l-8b8ec493
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/ctx_budget.test.ts
  - aux/packages/agent-runtime/src/delegate.ts
  - aux/packages/agent-runtime/src/long_task_caps_d108i.test.ts
  - aux/packages/agent-runtime/src/loop.ts
  - aux/packages/agent-runtime/src/page_history.ts
  - aux/packages/agent-runtime/src/page_view_d108i.test.ts
  - aux/packages/agent-runtime/src/runtime.test.ts
  - aux/packages/tools/src/index.ts
  - aux/packages/tools/src/page_view.test.ts
  - aux/packages/tools/src/page_view.ts
---

DECIDED: ctx.pageViews (tools/src/page_view.ts PageViews, one per conversation; delegate children get their own) turns pane_snapshot, pane_open, pane_act and run_skill answers into full view (12k cap) / changes / no change. paneAct in pane.ts settles the page by code (host.snapshot after 250/500/1000 ms until two looks agree AND differ from the last read) and says 'nothing happened'. page_history.ts (loop.ts convertToLlm, delegate.ts transformContext) puts views older than a pane's newest full view in one line, then keepOnly forgets a pane whose view left the history (compaction, lost result), so the next read is full. Without ctx.pageViews the tools answer as before. loop.ts limitsOf is the one place for the long-task rule: tool_calls, turns and input tokens all 3x for an owner chat turn. RULED OUT: diffing in packages/pane (not needed, the tools see every look); marking views in result details (context/view.ts drops details, so the header line right before the page fence is the marker); a multiset diff (a re-sorted table would read as no change). A full:true look is compared later with a second normal-sized look, else the bigger view reads as lines removed. WATCH OUT: change the view header words and HEADER in page_view.ts together. Changes pile up between full views (a page that churns under half its lines every read is not re-based; the owner asked for full only on full:true or mostly changed). Each settle look is a pane.snapshot, so it writes pane_observed and can add up to 1.75 s to an action that changes nothing. context tool_result_blob_tokens (8000) still cuts a very large full:true view. The loop guard still refuses a 3rd identical pane_snapshot call in a row.
