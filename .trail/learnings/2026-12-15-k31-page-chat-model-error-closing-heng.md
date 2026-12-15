---
title: "K31 page chat: model error closing line, tab freed, add-on acts counted"
author: Heng
date: 2026-12-15
branch: sf/trellis-harness/t_f3e4ba7c
cost: { minutes: 6, tokens: 113149 }
id: l-812cce21
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/browser_ext.test.ts
  - aux/packages/aux-node/src/browser_ext.ts
  - aux/packages/aux-node/src/panes.ts
  - aux/packages/aux-node/src/wire_ui_minion.test.ts
  - aux/packages/aux-node/src/wire_ui_minion.ts
---

Decided: wire_ui_minion.ts askInner treats a thrown owner turn (E_PROVIDER 'terminated: read EPIPE') and a stop_reason 'error' result the same: ONE closing line 'The model connection broke (<message clipped to 160 chars>), so your message was not finished. Send it again.' is pushed (only when asked === generation) and returned, instead of the request failing with HTTP 500. The same branch calls nodeHolds()?.releaseSession({kind:'chat', id: chatSessionKey(agent, sessionOfTheTurn)}) so the tab is free at once (before it stayed held for HOLD_STALE_MS, 10 min, and the next 'type e469' was refused). reset() (New chat) releases the left session's holds too, using lastAgent (the agent the chat last spoke to; reset is sync so it cannot ask deps.agent()). Add-on acts: createBrowserExt takes ownerTurns (Pick<OwnerTurns,'report'>), panes.ts passes ctx.agentControl.ownerTurns, and the wiring's act() reports one ActionReport per step (a batch: one per steps[] entry) to OwnerTurns.report(agentId, ...); report() already ignores agents with no running turn, so no active() check. The act body moved into actOnTab. Ruled out: a 'cancelled' turn (owner stop) and 'No agent is running' are unchanged; reports carry no url/title (act.ts adds url, the add-on act has it only in the post-read snapshot). Watch out: only the chat's own session (agent#sid) is released; the exploring session ('<chat>~explore') is not. The overlord page chat (mission/src/assist/assist.ts) was NOT changed and has no releaseSession or error closing line, so it probably has the same holes. A turn that ends normally keeps its holds until New chat or the 10 min rule.
