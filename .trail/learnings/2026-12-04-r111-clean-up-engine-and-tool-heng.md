---
title: "R111 clean-up: engine and tool built, wiring left to the node"
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_2c0b126b
cost: { minutes: 2, tokens: 7052 }
id: l-a7860b18
scope: repo
status: active
src: agent
---

Decided: leftovers live in mission/src/cleanup (findLeftovers, createLocalLeftovers, createLeftoversService, startLeftoversSweeper) over injected sources/clearers, so the node supplies its own stores. Dead references (card pane, canvas slot, minion pane row, stuck explore/watch session, ended approval, chat working with no turn) are cleared by sweep() as 'kheira' on start and every 10 min, recorded once; live mission apps are never closed by sweep (R68) and clean() needs approved=true for them, plus the id in named for apps the owner opened or tabs he attached. clean() re-lists before clearing so a stale id cannot hit something live. Routes GET /mission/api/leftovers and POST /mission/api/leftovers/clean read service.cleanup (late-bound like selection). Agent tool 'cleanup' (tools/src/cleanup.ts) is registered in createDefaultRegistry in its own 'cleanup' toolset, not in builtinTools(), with available: () => true like trellis_restart; it answers E_UNAVAILABLE when core has no cleanupList/cleanupClean. Ruled out: making available() return a reason string, because web.test.ts (not ours) asserts the default registry hides exactly one tool (web_fetch). Ruled out: any page button or dialog (owner 4 Dec: agents do the work); a static test guards that nothing under mission/static calls the leftovers routes. Watch out: kanban/project.ts has no event that clears a card's pane_id, so the card_pane clearer needs a new ledger event handled there; the node must bind service.cleanup, core.cleanupList/cleanupClean and the sweeper, and add the 'cleanup' toolset to DEFAULT_AGENT_TOOLSETS (aux-node/src/skills_home.ts). None of those files were in this card's owns.
