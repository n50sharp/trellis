---
title: "A shared skill is the same skill by app and objective, and its hash ignores everything a machine changes on its own"
author: Heng
date: 2026-12-06
branch: sf/trellis-harness/t_57bb277c
cost: { minutes: 1, tokens: 3433 }
id: l-ebd92bc2
scope: repo
status: active
src: agent
---

## Decided
- R134 SHARE-1 lives in mission/src/learn/share_pack.ts (packSkill, unpackSkill, validatePackage, readSkillFolder, appKey, skillUid). It writes nothing; the caller installs what unpackSkill returns.
- Taken from Hermes Agent tools/ (owner rule: use Hermes and pi first): skills_guard.py _content_digest and skills_hub_install.py bundle_content_hash (sha256 over path, NUL, content, ordered by plain path string); skills_hub_models.py _normalize_bundle_path with skills_hub_install.py quarantine_bundle (all paths checked before anything is handed out; ours is an allow list); install_from_quarantine and skills_guard.py _check_structure (no symlinks, file-count cap); skills_sync.py _matches_origin_hash (a copy that no longer matches the hash it arrived with was changed here, which moves made_on).
- content_sha covers the skill's data only, not the SKILL.md text: the skill store bumps the frontmatter version on every patch, and a test run patches the file, so hashing the text would bounce a skill back forever.
- A learned SKILL.md is rebuilt from the checked data on arrival, never copied, so no extra words travel. buildSkillText takes an id because a renamed skill keeps its old folder name.
- uid uses the objective; tool names are used only when there is no objective (the design's wording would otherwise merge 'last day' and 'last week' of one command).
- Not shared: cli and uia ops (they run a program or drive a window on the other machine), and any start page or navigate step on another origin.

## Tried and ruled out
- Hermes skills_guard.py pattern scanner: skills/src/scan.ts scanText already runs in the skill store and already refuses hidden unicode.
- Hermes skill_lock.py locks skills against agent writes; it is not a version lock. skill_provenance.py is only a write-origin variable (made_by covers it).
- pi: the vendored packages are agent-core, ai, schema, telemetry; no skill code seen in agent-core's file list.

## Watch out
- Pass madeOn on every pack. A skill without data.uid gets a uid worked out from its words, so renaming one that has no goal.objective gives a different uid unless sharePatches stamped it first (stamp uid, content_sha, made_on, made_by together).
- Match installed skills by uid, not folder name, and never overwrite a folder whose uid differs.
- An app-driver folder is named from the host without the port, so two apps on one host share it: installing must merge, not overwrite. Extra approved origins of a driver are dropped.
- The app key comes from the app's name (plus LearnedApp.mcp_server when the data carries it). An app named after its address therefore gets a different key per machine. For a driver, pass options.appName: its description is the only other place a name can come from.
- Files under references/ travel but are not part of content_sha.
