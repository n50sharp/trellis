---
title: "Overlord stop spares mission approvals; the helper's approval is not the mission's"
author: Heng
date: 2026-12-10
branch: sf/trellis-harness/t_99c4168e
cost: { minutes: 15, tokens: 20653 }
id: l-9c112798
scope: repo
status: active
replaces: l-c0df4093
src: agent
touches:
  - aux/packages/aux-node/src/wire_ui_overlord.ts
  - aux/packages/mission/src/assist/api.ts
---

## Decided (v1.1.1 D14b, R194)
- assist/api.ts cancelForChat closes the pending approvals approvalsForChat shows for that chat. Overlord chat with no mission approval pending still calls cancelAll(): it also ends waits no chat lists, and commands_r123.test.ts pins it. typedIn() picks the chat a stop was typed in (Talk to a machine is not the selected mission's chat, except in the side panel).
- A pane notice names only pane and machine, so the helper's approvals are claimed at the source: assist.ts passes the asking chat to deps.paneAct, wire_ui_overlord runs the pane router inside createHelperAsks().during().
- The claim only matters while a mission run works on that machine (then the approval shows in the asking chat; OVERLORD_CHAT = '' is the Overlord chat). With no run there it shows everywhere as before.
- assist.ts codedAnswer skips when Talk to names a machine (chat/api.ts post() rule); to='mission' still answers the waiting step.
- r194_no_cross_talk.test.ts and approvals_limit.test.ts now pin this rule: Overlord stop closes none of a mission's approvals.

## Tried and ruled out
- Always limiting a helper approval to the asking chat: agent_chat_approvals.test.ts asks in mission m1 and reads the Overlord chat.
- Agent id tagging: agent_control.ts onApprovalNotice drops it. AsyncLocalStorage around ask(): the R181 chat queue runs turns later.

## Watch out
- Only deps.paneAct is claimed. The helper's own pane tools, terminal asks and Talk-to machine agent turns carry no mark of who asked: while a run works on that machine they still go to the mission's chat.
