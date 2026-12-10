---
title: "Nightly sleep pass runs per agent, merges only by supersede, and undoes as one pass"
author: Heng
date: 2026-12-10
branch: sf/trellis-harness/t_ac46f629
cost: { minutes: 29, tokens: 354272 }
id: l-86c86160
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/memory.ts
  - aux/packages/aux-node/src/memory_m9.test.ts
  - aux/packages/agent-runtime/src/background/jobs.ts
  - aux/packages/agent-runtime/src/background/jobs/sleep.ts
  - aux/packages/agent-runtime/src/sleep_job.test.ts
  - aux/packages/aux-node/src/agents.ts
  - aux/packages/aux-node/src/background.ts
  - aux/packages/aux-node/src/sessions.ts
  - aux/packages/memory/src/projection.ts
  - aux/packages/memory/src/sleep_jobs.test.ts
---

Decided: v1.1.1 D3 sleep is a daily job queued once per agent that spoke in the 24 h before the run (memory/src/projection.ts DAILY_KINDS + DAILY_AGENT_KINDS, same activeAgents window as the handover), job_id sleep:<run>:<agent>, handed out after every other kind (BG_KIND_LAST, an extra CASE slot after the ELSE value; adding it to BG_KIND_ORDER would have put it BEFORE handover/curator). agent-runtime background/jobs/sleep.ts reads the turns through bus memory.sleep_input (aux-node memory.ts: owner user_msgs since the agent's last done sleep job, at most 7 days, with the last non-progress reply; stale = open items not in outcomes.recall_ids and not written for 30 days, last write found by joining memory_items.event_ids to ledger_events.ts) and skips silent scheduled runs by replyIsUndelivered(reply) because no cron marker is stored on user_msg or turn_outcome. Each proposed item is remembered then passed to D2 saveCheck through a wrapping SaveCheckIO that records every memory.forget (undo ops) and turns a 'taken back by' forget into memory.flag_conflict (decision 4: never close except a merge). Change lines end 'from <event id> "<owner words>"' within bg.done's 200-char cap; aux-node #changeRows resolves each id to up to 200 chars of the owner's words (row.from). Undo: 'undo sleep:...' routed in jobs.ts runOwnerChangeJob -> undoSleep: close added items first, then restore merged ones, then importance back (that order avoids D1 auto-supersede fighting the restore). Ruled out: one machine-wide sleep job (would change memory bg_jobs.test.ts' for_agent-null kind list and needs memory.agents); reporting sleep stale from first sight (aux-node background.test.ts pins 4 stale kinds; and a quiet machine has nothing to consolidate) -> BUSY_DAY_KINDS heartbeat starts at bgFirstQueued. Watch out: memory.manage restore called by the background agent used to re-remember the text as the background agent's own item (agent not passed on); fixed in aux-node memory.ts manage restore, which failure_notes undo also uses. A bg.stop during a save's check takes that save back (forget with reason 'stopped before its check'), so a stopped pass leaves only finished saves, all in the undo file <home>/background/undo/sleep_<run>_<agent>.json.
