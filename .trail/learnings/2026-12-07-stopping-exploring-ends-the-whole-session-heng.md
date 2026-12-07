---
title: "Stopping exploring ends the whole session, and the cut-off waits for the agent turn"
author: Heng
date: 2026-12-07
branch: sf/trellis-harness/t_13f3b8df
cost: { minutes: 10, tokens: 113926 }
id: l-85c77ab3
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/aux-node/src/wire_learn_arrival.test.ts
  - aux/packages/mission/src/assist/explore_chat.ts
  - aux/packages/mission/src/assist/explore_rx_review_b.test.ts
  - aux/packages/mission/src/learn/explore_stop.ts
---

Decided: one sticky stop per exploring session (aux/packages/mission/src/learn/explore_stop.ts onExploreStop/stopExploring, keyed by chat session id, exploring session id and pane id). createExploreChat (assist/explore_chat.ts) races every phase (turn, sweep, verify) against it; a stop calls session.finish(id,{save:false}) and answers one stoppedLine. A turn that ends with stop_reason 'cancelled' or throws E_CANCELLED/AbortError is the owner's /stop and stops the whole session. wire_learn.ts endWatchNow calls stopExploring when the owner's Watch/Learn Stop ends a Kheira explore watch (reason 'owner'); Kheira's own finish uses reason 'kheira' so it never trips it. Half-time cut-off: cancel the turn, then wait up to settleMs (30 s) for it to end; if it does not, no sweep and no test runs (two hands on one pane clicked over each other). Reuse: Hermes agent/estop.py (engage/is_engaged/one plain reply) design, in memory per session. Ruled out: an AbortSignal only from the caller, because Watch/Learn Stop and chat /stop have no handle on it. Watch out: the explore turn port has no cancel on wire_ui_overlord/minion, so the settle wait is what protects the pane there.
Decided: wire_learn.ts endWatchNow does not save the steps left over when a Kheira exploring session ends by her finish or the time limit (goalless = w.kheira && w.explore && reason !== 'owner'); they became skills named only after the app ('God's Eye View: God's Eye View') that tested working while clicks changed nothing. The agent's own named saves and the feature pass's skills (w.kept) and kept read ops are untouched (save stays true so keptOps still run). skilltest.ts outcomeOfReplay: a skill with no goal at all (no text, end or check) and nothing confirmed is 'untested', never 'working'; a goal in words with no end state still tests working as before. openTestPane (R142 hidden pane) asks core for a pane on an agent already holding a pane, else 'overlord' (as explore open()), and keeps 'kheira-skill-test' only in stamp.opened_by: core's validatePane->findAgent refuses unknown agents with E_NOT_FOUND. The arrival test's fake ctl.open now refuses unknown agents too. Ruled out: marking goal-text-only skills untested (breaks every recorded skill without an end state); a page-change check in replay (ReplayResult has no page-change signal). Watch out: on a minion with no pane open the fallback 'overlord' must exist as an agent there, same assumption as explore open(). Reuse: none - Hermes skills_guard/skill_manager have no replay scoring; pi has no pane agents.
