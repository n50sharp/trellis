---
title: "v1.5.0 ax6: the agent side finds version, state, settings and settings file under the new names or the old"
author: Heng
date: 2026-12-24
branch: sf/trellis-harness/t_8d0e8b59
cost: { minutes: 45 }
id: l-8911b5b0
scope: repo
status: active
src: agent
touches:
  - auxiliary/packages/mission/src/web/version.ts
  - auxiliary/packages/aux-node/src/memory.ts
  - auxiliary/packages/aux-node/src/config.ts
  - auxiliary/packages/memory/src/model-files.ts
  - auxiliary/packages/agent-runtime/src/default_rules.ts
  - auxiliary/packages/mission/src/voice/assets.ts
  - auxiliary/packages/mission/src/plan/skills_sync.ts
  - auxiliary/packages/canvas/src/server/config.ts
---

## Decided
- With no argument and no variable, six functions pick a folder by one rule: the new one when it holds a file, else the old one when it exists, else the new one. They are `resolveAuxStateDir` (aux-node/src/memory.ts), `resolveAuxConfigDir` (aux-node/src/config.ts and canvas/src/server/config.ts), `resolvePlatformStateDir` (memory/src/model-files.ts), `resolveRulesStateDir` (agent-runtime/src/default_rules.ts) and `auxStateDir` behind `resolveVoiceDir` (mission/src/voice/assets.ts).
- "Holds a file" means at any depth (`holdsFile`): a settings folder may hold only `agents/<agent>.toml`, and a folder with only empty folders in it must not hide the real one.
- On Windows the new defaults are `auxstate` and `auxconf`, the folders the starter passes. The old defaults were `Trellis\aux\state` and `Trellis\config\aux`.
- `readAuxToml` (aux-node/src/config.ts) reads auxiliary.toml, else aux.toml, and gives back the name it read, so `configError` names the real file. The two files are never mixed: with both there, nothing of aux.toml counts.
- `readReleaseStateVersion` (mission/src/web/version.ts) takes the first state.json that exists: auxiliary/, aux/, then right beside the state folder. The last one is the Linux case, where the state folder is inside the slots folder.
- `load` in `createSkillShare` (mission/src/plan/skills_sync.ts) compares the stored skills folder and the present one with every folder called aux read as auxiliary (`newName`). Equal means moved: the install record stays and the new path is stored.

## Tried and ruled out
- One shared function for the six: the card said not to merge the copies. aux-node's two files share `holdsFile` and `DefaultDirOptions` from config.ts; the other four files have their own.
- Trying the next state.json when the first one cannot be parsed: it would show the version of the slots that are no longer in use.

## Watch out
- agent-runtime/src/kheira_names.test.ts looks for the text `"Trellis", "aux", "state"` in default_rules.ts. The old folder is written out in full there for that reason; the card that drops the old names must change that test too.
- The six functions look at the disk on every call that has no argument and no variable, so an answer can change while the agent part runs: a first file in the new folder makes it win over the old one. The Linux starter passes the state folder as an argument and sets no variable, so on such a machine `resolveVoiceDir` and the model search in `loadAuxToml` (`findExistingModelDir` without a folder) do run on this rule; the Windows agent script also sets TRELLIS_AUX_STATE.
- The new-named settings folder and a missing or unreadable one look the same to `holdsFile`: unreadable counts as empty.
- A test for the Windows defaults can use a real temp folder as ProgramData on Linux, because the code joins with the host's `path.join`. The Linux defaults are fixed paths, so their tests give `exists` and `holdsFile`.
- Going from `Trellis\aux\state` to `Trellis\auxstate` is not "the same folder" for `newName`: the record of installed skills starts empty then, as before.
- NOT done here: the socket defaults under /run/trellis/aux (card ax16), renaming a file on disk (ax17), and comments and two message texts in aux-node files that still say aux.toml (`readConfiguredPageUrl` in tailnet.ts names it as the source of a page address).
