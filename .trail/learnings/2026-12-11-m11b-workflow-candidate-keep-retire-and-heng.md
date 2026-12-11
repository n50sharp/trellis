---
title: M11b workflow candidate keep/retire and (new) index visibility
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_de7c5c81
id: l-d23863e1
scope: repo
status: active
src: agent
touches:
  - aux/packages/skills/src/health_review.ts
  - aux/packages/skills/src/usage.ts
  - aux/packages/skills/src/loader.ts
---

Decided: (1) pure decision rule decideWorkflowCandidate in aux/packages/skills/src/health_review.ts (only state candidate is evaluated; 2 ok runs -> keep, 2 failed runs first -> retire when not in_use else wait, unjudged runs ignored, kept/active skills return none so they are never retired by this rule); (2) atomic keepCandidate / isCandidate in aux/packages/skills/src/usage.ts; (3) aux/packages/skills/src/loader.ts loadSkills reads usageFile(dir) sidecar (authoritative when present) and falls back to metadata.candidate: true in SKILL.md so agent sandboxes (shared-skills mirrors without .usage.json) and SkillStore.list() folderStamp caching both see candidate state; skillIndex renders ' (new)' for candidates while offeredToAgents keeps them offered and index bytes stay identical when unchanged; (4) agent-runtime/src/background/jobs/workflow.ts evaluates existing candidates on every run (even when job.input.runs is empty) via skill.health status, keeps with keepCandidate + clearCandidateFlag patch on SKILL.md, and retires via skill.in_use + memory.owner_change ('skill:<name> retire') + setState archived, returning failed with waiting count to retry when in use. Ruled out: putting candidate state only in skills.usage.json (aux-node syncSharedSkills does not copy .usage.json to agent home shared-skills mirrors, and SkillStore.list folderStamp only watches SKILL.md). Watch out: workflow.ts counts aggregate good_runs/bad_runs from skill.health (aux-node has no skill.runs bus method yet), so if 2 good and 2 bad runs happen in the same day before workflow runs, broken_after_working/working health_state keeps rather than retires.
