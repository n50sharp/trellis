---
title: R112b learned skills get blanks from typed and address values; legacy skills persist on first load
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_0c0d3813
id: l-f550b2ff
scope: repo
status: active
replaces: l-3cec7565
src: agent
touches:
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/aux-node/src/wire_learn_params.test.ts
  - aux/packages/mission/src/learn/params.test.ts
  - aux/packages/mission/src/learn/service.ts
  - aux/packages/mission/src/learn/skillfile.ts
---

DECIDED: mission/src/learn/params.ts (applySkillBlanks, resolveSkillInputs, substituteText, substituteDirect, substituteUrl, plannerSkillCard) extracts plain-named inputs (place, callsign, query, etc.) from non-secret type steps and non-toggle address values (direct way or navigate query/hash params), puts [blank] into the skill name/title when the recorded value appears or the name ends with a preposition, and records LearnedSkillData.inputs + LearnedSkillInfo.inputs. Legacy skills without data.inputs get their blanks on load in skillfile.ts parseSkillText, and LearnService.all() (service.ts) persists them once on first load via legacyBlankPatches (skillfile.ts) so SKILL.md on disk matches loaded data for renamePatches, testPatches (D96), and repairedText (D97). replaySkill (replay.ts) resolves inputs by name and falls back to the recorded example with a plain notice in message. POST /mission/api/learn/run (http.ts), run_skill (tools/src/run_skill.ts), and wire_learn.ts runSkill accept inputs; wire_learn.ts also exposes wiring.abilities and nodeLearnAbilities for planner app cards. RULED OUT: adding inputs: [] to skills with no inputs; appending [input] to descriptive titles like 'Find an order by number'; turning switch-toggle address params (e.g. ?live=1) or passwords/secrets into inputs. WATCH OUT: wiring nodeLearnAbilities into missionPlan({ appAbilities }) in aux-node/src/fleet.ts and missions.ts is outside this card's owns and belongs to a follow-up fleet/plan card.
