---
title: "Overlord stop spares mission approvals; the helper's approvals stay where asked"
author: Heng
date: 2026-12-10
branch: sf/trellis-harness/t_99c4168e
cost: { minutes: 11, tokens: 143032 }
id: l-66645062
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/assist/approvals_limit.test.ts
  - aux/packages/mission/src/assist/r194b_leftovers.test.ts
  - aux/packages/aux-node/src/wire_ui_overlord.ts
---

Decided (v1.1.1 D14b, R194, replaces D14's note that Overlord-chat stop calls cancelAll): assist/api.ts cancelForChat closes exactly the pending approvals approvalsForChat shows for that chat, so the Overlord chat's stop closes none of any mission's; typedIn() picks the chat a stop was typed in (page's mission_id, or the side panel's selected mission; Talk to a machine on another page is NOT the selected mission's chat). A pane notice names only pane and machine, so the helper's own approvals are claimed at the source: assist.ts passes {mission_id} of the asking chat to deps.paneAct, wire_ui_overlord wraps the pane router in createHelperAsks().during(), and an approval first announced while that action runs on that pane is the helper's (OVERLORD_CHAT = '' shows only in the Overlord chat). missionOfApproval = helperAsks.chatOf ?? missions.ts missionOnNode. assist.ts codedAnswer skips when Talk to names a machine (same rule as chat/api.ts post()); to='mission' still answers the waiting step. Ruled out: tagging by agent id (agent_control.ts onApprovalNotice drops it); AsyncLocalStorage around ask() (the R181 chat queue runs turns later; passing the chat to paneAct is explicit); calling cancelAll when nothing of a mission is open (it also runs stopAllApprovals, which can end a mission's waiting action the chat does not list). Watch out: only deps.paneAct is claimed. Approvals the helper raises through its own pane tools or a terminal command, and those of a Talk-to machine agent turn, carry no mark of who asked: while a mission run works on that machine they still go to the mission's chat. Minion pages share handleAssist, so their chat's stop without a mission_id also spares mission run approvals (POST /ops/stop still closes all).
