---
title: R200 F2 chat lookups side by side with limits and short caches
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_b71e9c52
cost: { minutes: 27, tokens: 253541 }
id: l-ed74f57d
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/loop.ts
  - aux/packages/skills/src/skills.ts
  - aux/packages/aux-node/src/wire_turns.ts
  - aux/packages/mission/src/assist/assist.ts
  - aux/packages/agent-runtime/src/turn_timing_r200.test.ts
  - aux/packages/aux-node/src/wire_turns_r200.test.ts
  - aux/packages/mission/src/assist/assist_parallel_r200.test.ts
  - aux/packages/skills/src/list_cache_r200.test.ts
  - aux/packages/aux-node/src/wire_ui_overlord.ts
  - aux/packages/agent-runtime/src/carry_on_r125.test.ts
---

Decided: assist.ts answer() runs context, missionMachine, mainNode, browserTabs, missionBrief, machines, machinesBlockFor and browserStatus with one Promise.all, each through lookup() = runner/step_check.ts withinCap with LOOKUP_MS 500; a slow one gets its fallback and is left out of the prompt. loadUsage and load() (chat history) run in the same Promise.all but are never cut short: a missing usage map would reset u.run and send the turn to a fresh agent session, and saveUsage would overwrite every chat's sizes. A missionMachine that is late becomes MACHINE_NOT_KNOWN (node ''), so onMachine() is false for every pane: no tab read, no pane act, the 'cannot see' line (D14/R194 never another machine's tab); a failed missionMachine stays null as before. Outside a mission chat the main canvas readPane starts beside the lookups. machines and browserStatus for the prompt go through shortCache (10 s, lookupCacheMs) built in createAssist, because both are wired in aux-node wire_ui_overlord.ts; handOff/answerTo/inCodeMachine still call deps.machines fresh. wire_turns.ts overlordRunTurn reuses shortCache for agent.list (10 s, forget() on a 'does not exist' turn). loop.ts: ownerAppSkillsNote raced against OWNER_SKILLS_NOTE_MS 300. skills.ts SkillStore.list() keeps its answer under a folder stamp (folderStamp/pathKey, ported from Hermes utils/files.py file_signature + racy_content_digest): entry names, folder-level files, per skill folder and SKILL.md mtime/size/ino/ctime, plus a byte digest while inside the 2 s racy window; commit() drops it. Ryzen stub numbers: 8x400 ms lookups 2856 -> 436 ms before the model call; one 2 s lookup 2083 -> 512 ms; agent pre_ms with a 2 s pane list 2005 -> 307 ms. Ruled out: limiting loadUsage (above); caching machines inside wire_ui_overlord.ts (not owned); a new within() helper (withinCap already existed). Watch out: a file added deeper than a skill's own folder (references/x.md) is not in the stamp, so s.files shows it only after a SKILL.md or store write; racyWindowMs 0 only in tests; a slow missionBrief now drops the mission brief for that turn (accepted in the R200 design).
