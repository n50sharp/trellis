---
title: Owner memory edits go through two chat tools over the agent bus; the Memory page API is GET only
author: Heng
date: 2026-12-09
branch: sf/trellis-harness/t_e17da765
cost: { minutes: 23, tokens: 336052 }
id: l-2c89bd91
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/memory_c9.test.ts
  - aux/packages/mission/src/memory/memory_http.test.ts
  - aux/packages/tools/src/memory_manage.test.ts
  - aux/packages/tools/src/skill_health_tool.test.ts
  - aux/packages/mission/src/memory/refs.ts
  - aux/packages/mission/src/memory/memory_http.ts
  - aux/packages/tools/src/memory_manage.ts
  - aux/packages/tools/src/skill_health_tool.ts
  - aux/packages/agent-runtime/src/background/jobs.ts
  - aux/packages/tools/src/index.ts
---

Decided (v1.1.0 C9): memory_manage {list|forget|edit|restore|undo, ref} and skill_health {status|try_again|rollback|repair|relearn|retire, skill} live in tools/src/memory_manage.ts and skill_health_tool.ts, toolset memory, registered in createDefaultRegistry (NOT builtinTools: index.test.ts pins that list). They make one bus request through the new optional ToolCore.busRequest (registry.ts) to aux-node memory.ts: memory.manage / skill.health. In the turn: item forget = closeItem, item edit = remember with supersedes (memory.forget / memory.edit, new item keeps the old source_event_ids), note forget/edit = one Notes op on the entry found by fingerprint, try_again = one skill_hold_lifted {reason owner_try_again}. Risky ones (skill restore/retire, rollback, repair, relearn, undo change:<job>) call nodeBackground().service.enqueueOwnerChange -> bg_job owner_change ref 'skill:<name> <action>' or 'undo <job_id>'; the background agent's jobs.ts runOwnerChangeJob asks aux-node memory.owner_change (background only), which re-checks gate.inUse('skill:<name>') right before the write and answers waiting/applied; the runner asks again every 1 s for 30 s, then fails softly (C14 pattern). rollback reuses C14 runHealthRollbackJob. jobs.ts JOB_RUNNERS now also spreads HEALTH_ROLLBACK_RUNNERS (C14 left it inert). Refs live in mission/src/memory/refs.ts: item:<id>, note:<agent>:<file>:<index>:<fp>, skill:<name>, change:<job_id>; fp = skills/src/notes.ts entryKey (C8's port of Hermes memory_fingerprint, one copy); locateNote = Hermes _resolve_fingerprint (index first if the text matches, else by fingerprint, else stale). Page API: mission/src/memory/memory_http.ts handleMemoryHttp, GET /mission/api/memory/{items,notes,skills,changes}, every other method 405 with the words to say in chat; rows masked with aux-sdk redact.ts redactSensitiveText in maskRow. MemoryService.open registers its readView with setNodeMemoryView; missions.ts (after handlePlannerHttp) and minion_pages.ts (after nodeLearnHttp) mount nodeMemoryHttp(). recall.ts listItems include_source adds agent_id, close_reason and the head of the first source event (chunks source=event, ledger_events). Ruled out: listing the C9 bus methods in agents.ts BUS_EXTENSION_METHODS: AgentManager registers that list AFTER registerMemoryBusHandlers, so a second entry shadows the memory handler with E_UNAVAILABLE; they are in memory.ts MEMORY_BUS_METHODS instead. Ruled out: going through ledgerAppend only (list needs reads). Hermes memory_manager_tools.py / tools/skill_usage.py: no owner-facing action to port; pi has no memory code. Watch out: agent-runtime loop.ts (not owned by C9) must set toolCtx.core.busRequest = (m, p) => busCall(this.bus, m, p, 20_000); until then both tools are hidden in a real chat turn (available() says so). Notes of file user (the C8 owner profile) are refused by memory.manage: edit them with the notes tool, file user, because the owner profile mirror would overwrite a home copy edit.
