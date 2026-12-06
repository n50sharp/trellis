---
title: "use source code chat flow is wired: node host, shared review routes, minion collects"
author: Heng
date: 2026-12-06
branch: sf/trellis-harness/t_fd57ad55
cost: { minutes: 16, tokens: 126897 }
id: l-a9fc2157
scope: repo
status: active
replaces: l-54ffc09b
src: agent
touches:
  - scripts/v104_cards.py
  - CHANGELOG.md
  - aux/packages/mission/src/assist/explore_chat.ts
  - aux/packages/mission/src/assist/index.ts
  - aux/packages/mission/src/assist/source_chat.test.ts
  - aux/packages/mission/src/assist/source_chat.ts
  - aux/packages/mission/src/learn/params.ts
  - aux/packages/mission/src/learn/params_source.test.ts
---

DECIDED (R134 SRC-3 wiring): the chat flow of assist/source_chat.ts is reached through aux-node/src/wire_source_chat.ts (createNodeSourceChat), built once per node. OVERLORD (wire_ui_overlord.ts): machineTurn is wrapped; a turn that matchSource accepts for THIS machine is answered by Kheira in code (never reaches the agent); createChatAgentTurns.remote gives such a turn the long explore wait. MINION (wire_ui_minion.ts): exploringTurn (the overlord's remote turn) and askInner (the minion's own page chat) both ask minionSourceChat() first. Why machineTurn and not assist.ts exploreChat: assist.ts only calls exploreChat when matchExplore(text) is true, and matchExplore now deliberately returns null for source words; assist.ts is not ours. The live-app side comes from wire_learn.ts nodeSourceHost() (SourceHost: panes, ONE approval card through the node's run approvals like exploring, target = pane + app name + address + collectSeed seed + toolClientFor + learnStorePort/vocab/panes). The review card rides the Learn API card's routes: wire_learn's learn http handler asks setSourceHttp first (it is mounted BEFORE the ops handler in wire_services ext.handle): GET /learn-reviews is wrapped so source messages join the ops list; POST /learn-review is taken when its review_id is a source card, else its body is put back for the ops handler. Share: overlord = skillSync.tick() then count of machines that share; minion = {later:true} (the overlord's 60 s pull collects it; words say so); sharing off = {off:true}. RULED OUT: editing missions.ts or wire_services.ts to mount a second card route (not ours); a new page route (learn.mjs only fetches /assist/learn-reviews). WATCH OUT: (1) the card appears on the page of the machine that ran the flow; a chat started on the overlord about a minion shows its card on the minion's Kheira page. (2) No progress lines yet (SourceChatDeps.say not wired; it needs the chat post path) and no read-route ops (target gives no LearnOpsService, so E4/E5 routes are skipped): commands and address ways work. (3) The canvas pane hint is not sent for source requests (assist.ts adds it only for explore): with several open apps the owner is asked which one. (4) wire_learn.ts sourceHost/setSourceHttp are shared module state: tests stand in with setNodeSourceHost. (5) REUSE: wire_ui_overlord.test.ts r50Rig (rig for wire_source_chat.test.ts), assist/learn_review.ts handleLearnReviewHttp, wire_learn.ts watchApprovalsAgent / toolClientFor / readShippedApp / startAddress (the explore pieces), skills_sync.tick; Hermes and pi have nothing for this.
