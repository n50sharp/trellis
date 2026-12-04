---
title: R112b learned skills get blanks from typed and address values; runs fill them
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_0c0d3813
id: l-3cec7565
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/mission/src/learn/http.ts
  - aux/packages/mission/src/learn/index.ts
  - aux/packages/mission/src/learn/replay.ts
  - aux/packages/mission/src/learn/service.ts
  - aux/packages/mission/src/learn/skillfile.ts
  - aux/packages/mission/src/learn/types.ts
  - aux/packages/tools/src/run_skill.test.ts
  - aux/packages/tools/src/run_skill.ts
---

DECIDED: mission/src/learn/params.ts (applySkillBlanks, resolveSkillInputs, substituteText, substituteDirect, substituteUrl, plannerSkillCard) extracts plain-named inputs (place, callsign, query, etc.) from non-secret type steps and non-toggle address values (direct way or navigate query/hash params), puts [blank] into the skill name/title when the recorded value appears or the name ends with a preposition, and records LearnedSkillData.inputs + LearnedSkillInfo.inputs. Legacy skills without data.inputs get their blanks on load in skillfile.ts parseSkillText without re-recording. replaySkill (replay.ts) resolves inputs by name and falls back to the recorded example with a plain notice in message. POST /mission/api/learn/run (http.ts), run_skill (tools/src/run_skill.ts), and wire_learn.ts runSkill accept inputs; run_skill encodes inputs onto name with \u001f so pane/src/controller/act.ts (outside card owns) forwards them intact. RULED OUT: adding inputs: [] to skills with no inputs (broke D96/D97 testPatches and repairedText because JSON.stringify(data) no longer matched the stored JSON on disk); appending [input] to descriptive titles like 'Find an order by number' that already name the noun; turning switch-toggle address params (e.g. ?live=1) or passwords/secrets into inputs. WATCH OUT: if a legacy skill with inputs is later repaired by D97 without first being rewritten with inputs, repairedText matches JSON.stringify(was) against disk; new skills always persist data.inputs at save time.
