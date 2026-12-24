---
title: "v1.5.0 ax14: a new skill, op or shared pack cannot take a name Windows keeps (con, nul, com1)"
author: Heng
date: 2026-12-24
branch: sf/trellis-harness/t_d325f094
cost: { minutes: 40 }
id: l-963ee24d
scope: repo
status: active
src: agent
touches:
  - auxiliary/packages/aux-sdk/src/winname.ts
  - auxiliary/packages/skills/src/skills.ts
  - auxiliary/packages/skills/src/ops.ts
  - auxiliary/packages/skills/src/spec.ts
  - auxiliary/packages/mission/src/learn/share_pack.ts
---

Decided: isWindowsReservedName and windowsReservedNameMessage (auxiliary/packages/aux-sdk/src/winname.ts, same list as isReservedDeviceSegment in core/internal/policy/policy.go) are called only where a new name is made: SkillStore.create (skills/src/skills.ts), serializeAppOp (skills/src/ops.ts), validateSkill (skills/src/spec.ts), and share_pack.ts refuseKeptName for the package's skill name and each op name. All systems refuse, Linux too.

Ruled out: putting the list into SKILL_NAME_RE, NAME_RE or validateAppOp. Reading goes through them, so a skill or op that already has such a name would vanish.

Watch out: (1) these still make a skill folder of such a name, NOT changed here: createSkillAdopter (skills/src/adopt.ts, change proposals; gate.ts lints the name by pattern only) and checkWorkflowPackage (mission/src/plan/skills_sync.ts, a shared workflow skill). (2) serializeAppOp also rewrites old ops: LearnOpsService.save (mission/src/learn/ops_review.ts) merging into a driver that holds an op called con fails with that line, and packSkill can no longer share such a driver. (3) validateSkill has no product caller today, so its check refuses nothing at run time. (4) Files inside a skill (skill_manage write_file, for example references/nul.md) are not checked.

Checked for design L11: egress profile and pool names, provider names and vault names stay inside egress.toml or vault.json; app and machine names reach a file name only behind a fixed first part (plan-, learned-, app-driver-, test-, trellis-m-, the address scheme in vocab.ts); Kheira sets no download folder and names no downloaded file; no owner upload handler was found by search. NOT TESTED on a normal Windows 11.
