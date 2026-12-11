---
title: "Fleet sharing: helper checks, aux-node writes; skills travel as R134 workflow packages"
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_5b182584
cost: { minutes: 1, tokens: 3119 }
id: l-b52973a6
scope: repo
status: active
src: agent
---

## Decided
- The daily share job (agent-runtime background/jobs/share.ts) runs the privacy check, but the fleet write for lessons happens in aux-node background.ts #shareLessons when the share job reports done. The background agent has no fleet link, and agent-runtime runtime.ts only forwards status/changes in bg.done, so aux-node re-runs the same memory/src/propose.ts shareCheck right before each memory.propose.
- A lesson is shared as itself (proposeFleetMemory with item_id, from_node, revision): no copy is made. The projection (memory_proposed with a revision) marks fleet_share 'shared' and sets scope fleet. revision = json_array_length(event_ids), the number of writes to the item, so an edited lesson is offered again.
- fleet_share is created in projection.ts ensureFleetShare (CREATE TABLE IF NOT EXISTS) because db.ts DERIVED_SQL was outside the card's files. A rebuild keeps the table, and the replay upserts the same rows.
- Minion adoption (wire_changes_minion.ts lesson handler) appends a memory_write add (by fleet, fleet_version) through the ledger, not memory/src/pull.ts nodeDbFleetStore (a direct node.db insert would be lost on rebuild). applyMemoryWrite skips a fleet_version it already has, so a fleet version is adopted only once.
- Kept workflow skills travel through the R134 share as a package of kind 'workflow' (skills_sync.ts packWorkflowSkill/checkWorkflowPackage/checkPackage). The share job writes 'fleet_share: <hash>' under metadata. shareHash ignores the mark and version lines, because SkillStore.patch bumps the version on every write.
- The share job is only ready when no workflow job waits or runs (bgReadyJobs SHARE_AFTER_WORKFLOW_SQL), because a skill the day's workflow pass keeps should be shared the same day; hand-out order alone would let share jump ahead of a workflow retry.
## Ruled out
- A new bus method (bg.share / memory.propose): it needs agents.ts BUS_EXTENSION_METHODS. Sending decisions in bg.done: runtime.ts drops unknown fields.
- A workflow kind in share_pack.ts: wire_learn.ts install falls back to createSkillShare.install when validatePackage refuses, so checkPackage in skills_sync.ts covers the arriving path without it.
## Watch out
- fleet/src/fleetmem/store.ts rowItem does not serve source_node, so a minion sees from_node only if the overlord store sends it. fleetLessonEvent then falls back to empty from_node and revision = the fleet version.
- wireChangesMinion is not called on the overlord process (fleet.ts), so fleetProposer() is null there: the overlord's own lessons wait ('no link'), and n-local has no lesson handler. Closing this needs fleet.ts.
- 'Keep this lesson on this machine' is propose.ts keepHereEvent plus projection kept_here. A chat tool (tools/src/memory_manage.ts) still has to emit it.
- privateTerms is deliberately broad (every capitalised word of a node-scope fact), so it errs toward keeping lessons on this machine.
