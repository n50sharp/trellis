---
title: D17 R197 Apprentice step edit box and Operator start ask in chat-cards
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_e135c712
id: l-717cb97a
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/chat-cards.mjs
---

Decided: In aux/packages/mission/static/chat-cards.mjs, detect Apprentice step asks via isStepAsk(a) (kind === 'step', choices containing 'change'/'edit', or mode === 'advisor' with step/step_text) and extract initial box text via stepTextOf(a) (step_text first, else stripping 'Step N of M: ' from summary so current runApprovalMessage works unchanged). Render an always-visible <textarea class='assist-step-input'> with Approve, Change (posts decision 'change' + note), Skip ('skip'), and Stop ('deny'). Preserve unsaved drafts and focus/cursor selection across 1.5s poll redraws via stepDrafts/stepInputs + queueMicrotask. Detect Operator start asks via isOperatorStartAsk(a) (mode === 'operator' or kind === 'start' not advisor) to show one line 'Start this run on <machine>?' with Approve / Stop. In assist-panel.css, add flex-wrap: wrap on .assist-approval-actions for 390px phone width and :focus-visible on approval buttons and .assist-step-input. Ruled out: Sending decision 'edit' on the wire, because assist/approvals.ts handleChatApprovalHttp rejects 'edit' (400) and expects 'change' with note, translating it to runApprovals 'edit'. Watch out: chat-cards.mjs must stay free of innerHTML/localStorage/ryzen/Trellis literals (r198_split.test.mjs source guard); plain kind='run' asks without mode or choices must keep Approve/Deny for approvals-in-chat.test.mjs (R113b); and assist/approvals.ts runApprovalMessage (outside D17 owns:) does not yet forward RunApproval.mode/minion/step_text/steps onto ChatApproval.
