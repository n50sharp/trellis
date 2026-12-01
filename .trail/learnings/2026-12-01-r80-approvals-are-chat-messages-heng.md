---
title: R80 approvals are chat messages
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_9bee8e11
cost: { minutes: 14, tokens: 220788 }
id: l-6d65202f
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/r80_chat_approvals.test.ts
  - aux/packages/mission/src/minionui/r80.test.ts
  - aux/packages/mission/src/minionui/ui.ts
  - aux/packages/mission/static/assist-panel.css
  - aux/packages/mission/static/assist-panel.mjs
  - aux/packages/mission/static/assist-panel.test.mjs
  - aux/packages/mission/static/minion-operate.html
  - aux/packages/mission/static/minion-operate.mjs
  - aux/packages/mission/static/minion-operate.test.mjs
  - aux/packages/mission/src/assist/approvals.ts
---

Decided: one ChatApprovals (assist/approvals.ts) lists the node's run approvals too (runApprovalMessage; kind run or learn_api from the task id prefix learn-api:/learn-rec:; ids run:<n>) and decides them in decide(); it defaults to the node singleton from trust/run_approvals.ts so agent_control.ts and assist/api.ts (not our files) needed no change. The minion page GET /mission/api/assist (minionui/ui.ts) merges run approvals itself, deduped by msg_id, and has its own POST /mission/api/assist/approval for pages without agent control (decided_by = login). minion_pages.ts answers that route first through ChatApprovals when agent control exists. Panel (assist-panel.mjs): run:<n> skips /canvas/approvals (not a core approval), a note line under the message shows 'Approved by X at HH:MM' or 'ran out of time' (expires_at), late/expired wording stays in the same message. Ruled out: keeping the #run-approvals panel or a Timed out row; changing terminal.mjs rows (terminal approvals already reach chat via exec_approval.notice kind terminal; the row buttons stay as a list). Watch out: handleAssist (assist/api.ts) does not pass the owner login to handleChatApprovalHttp, so decided_by is empty there and the panel says 'you'; ChatApproval.kind for pane steps stays the raw step kind (click, type), only run/learn_api/terminal are named.
