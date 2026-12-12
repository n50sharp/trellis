---
title: "agent-runtime keeps 8 sessions in memory, evicts the oldest idle one"
author: Heng
date: 2026-12-12
branch: sf/trellis-harness/t_cebd3c56
cost: { minutes: 13, tokens: 101865 }
id: l-fb10c409
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/loop.ts
  - aux/packages/agent-runtime/src/main.ts
  - aux/packages/agent-runtime/src/session_lru.test.ts
  - aux/packages/agent-runtime/src/session_warm_r200.test.ts
---

Decided: AgentRuntime.sessions (loop.ts) is an LRU by Map insertion order (getOrCreateSession deletes+re-sets on use), limit MAX_SESSIONS_IN_MEMORY=8 (option maxSessionsInMemory). createSession ends with evictOverflow(keep): the oldest evictable session leaves sessions/provenanceTables/checkpointers at once (sync), then stopSession (the same body as close(): idle timer, capsule cancel, agent.abort, notes.endSession, registry.endSession) runs off the reply path. A turn for an id still being ended awaits AgentRuntime.evicting first, so the old registry.endSession cannot end the new session. Saved first is free: every message is a ledger append as it happens, and rebuildSessionFromLedger is the restart path. Evictable = no activeTurn, empty steerQueue, empty followUps, no idleCapsule: followUps are kept only in memory (turn.steer on an idle session; the ledger follow_up event is not replayed), so evicting them would lose the owner's text. Mem line: logMem()/startMemLog() in loop.ts, msg 'mem', proc agent-runtime, rss_mb heap_mb sys_mb cpu_pct agent sessions_in_memory evictions; main.ts calls startMemLog() once at start, interval 5 min, unref'd, stopped in close(). Ruled out: awaiting the eviction inside createSession (slows a reply, R200). Watch out: registry.endSession kills background processes of the evicted session, so a dev server started by an idle session dies when it falls out of the 8; per-session in-memory state (lastAsk, lastUserText, pageViews, retrievalGuardEmitted) is lost like after a restart. close() is now idempotent. A narrow window remains between createSession returning and runTurn setting activeTurn (microtasks only): another session finishing creation in that same drain could evict it.
