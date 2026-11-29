---
title: R57 Agent Chat picker uses friendly names
author: Heng
date: 2026-11-29
branch: sf/trellis-harness/t_be1932fa
cost: { minutes: 12, tokens: 140681 }
id: l-0ed1a716
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/assist-panel.mjs
  - aux/packages/mission/src/assist/assist.ts
  - aux/packages/aux-node/src/wire_ui_overlord.ts
  - aux/packages/mission/src/team/team.ts
  - aux/packages/mission/static/assist-panel.css
---

Decided: the picker, thread, and @mentions never show a raw n_ node id. assist.ts friendlyMachineName() picks Team member name, else a hostname-style node key, else 'Machine (unnamed)'; wire_ui_overlord talkMachines() maps node_id to the Team member name via team.list(). talkTargets() stays online-only (agent_chat_route.test, not owned, asserts that), so offline machines come from a new offlineTargets() and GET assist/talk now answers {targets, offline}; the panel keeps a machine that drops offline selected and shows the at-banner with 'Switch to helper' (pickTalk(null)). Mentions use handleOf(label) (lowercase, dashes) and machineByHandle() in assist-panel.mjs submitPrompt resolves them. Minion page (no mission, no targets) renders one 'Chat helper ✓' pill. Send is disabled by updateSend() (empty or sending). Ruled out: renaming TalkTarget.name (kept '<name> agent' for old tests, added label). Watch out: mention hint sits after the form, so the form is no longer the last child of the panel; history replies without agentName get their from-line name by matching the 'Name:' text prefix, else 'Chat helper'; the test fake DOM has no createTextNode and does not reflect .title, use setAttribute.
