---
title: "v1.1.0 C3b: skill writers write the Agent Skills form by default; top-level-key readers go through the C3 reader"
author: Heng
date: 2026-12-09
branch: sf/trellis-harness/t_31ca6295
cost: { minutes: 17, tokens: 195431 }
id: l-0d07a99e
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/learn/share_pack.test.ts
  - aux/packages/mission/src/learn/skillfile.format.test.ts
  - aux/packages/mission/src/learn/skillfile.ts
  - aux/packages/skills/src/skills.ts
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/aux-node/src/wire_learn_spec_c3b.test.ts
  - aux/packages/mission/src/learn/ops_review.ts
  - aux/packages/mission/src/learn/ops_review_spec.test.ts
  - aux/packages/mission/src/learn/share_pack.ts
  - aux/packages/mission/src/learn/share_pack_spec.test.ts
---

Decided: SkillsOptions.specForm now defaults to true (skills.ts SkillStore.create runs toSpecForm unless specForm === false) and mission learn/skillfile.ts buildSkillText defaults to the Agent Skills form (form 'legacy' writes the old top-level lines). Before the flip every reader that matched a top-level front-matter line was switched to the C3 reader (spec.ts liftMetadata / loader.ts parseSkillText, metadata wins): tools/src/run_skill.ts hasLearnedSkills (new isLearnedText: splitFrontmatter + parseYaml + liftMetadata, imported by relative path ../../skills/src/spec.ts and yaml.ts because @trellis/skills depends on @trellis/tools, so tools cannot depend on skills; spec.ts and yaml.ts import nothing from tools; it now reads the whole front matter, not the first 2000 chars, and a skill with unreadable YAML no longer counts, as the loader skips it too), mission share_pack.ts versionOf (parseFrontmatter; a YAML number version becomes String(n), as SkillStore.create does, so 'version: 1.0' reads '1'), ops_review.ts save (version, description, app_origins from parseSkillText; a file that does not parse keeps nothing and starts at 0.1.0), aux-node wire_learn.ts forgetCoveredBy (app_name of the explore skill via @trellis/skills parseSkillText). Tests with skills in the new form: tools run_skill_spec.test.ts, mission share_pack_spec.test.ts and ops_review_spec.test.ts, aux-node wire_learn_spec_c3b.test.ts; skillfile.format.test.ts pins the default. Ruled out: a new regex that also accepts indented lines (the card forbids a second reader, and an indented 'version:' under metadata.hermes would match wrongly); importing loader.ts into tools (loader pulls more of skills, cycle risk). Not changed on purpose: share_pack driverText/driverSha and ops_review's .replace(/^version:/, /^read_ops:/, /^app_origins:/) still edit top-level lines, but only in proposeDriverChange's own output (skills/src/driver.ts always writes the old form), not an installed skill; if driver.ts ever writes the new form, those replaces silently do nothing. Watch out: tests that pinned top-level lines on written skills had to accept the indented form: mission learn.test.ts and params.test.ts (outside this card's owns, changed by one assertion each and listed in the result notes) and aux-node wire_learn_d108j.test.ts (explore_method). The skills package tests needed no change (they pass specForm or read through the loader). Reuse: Hermes tools/skills_tool.py reads metadata.hermes.* first, then top level; same order as liftMetadata, reused, no copy. pi has no SKILL.md front-matter reader.
Decided: aux/packages/aux-node/src/wire_learn.ts learnStorePort.create runs store.manage create inside withWriteOrigin('learn') from aux/packages/skills/src/provenance.ts (imported by relative path like agent-runtime/src/review.ts, because the skills index does not re-export it). Why: provenance.ts createOrigin decides learn vs agent from contentFrontmatter, a plain parseYaml without liftMetadata; buildSkillText writes the Agent Skills form, where learned: true and explore_method: true sit under metadata, so every Watch/Learn, explore and source skill would otherwise be stamped created_by agent in the usage sidecar, which the curator life cycle reads. Everything created through learnStorePort is a learned or exploring skill, so the explicit origin is exact and needs no second front-matter rule. Ruled out: editing provenance.ts contentFrontmatter to call liftMetadata, because it is the right one-line fix but was outside the C3b card's owns; checking the lifted front matter in the port, because that is a second copy of isLearnedFrontmatter. Watch out: a create of a learned skill that bypasses learnStorePort needs withWriteOrigin('learn') or the provenance.ts fix. Test: aux-node wire_learn_spec_c3b.test.ts reads created_by from usageFile of the skills folder.
