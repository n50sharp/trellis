---
title: "Learned skills are shared by pull through the overlord, with an origin hash per copy"
author: Heng
date: 2026-12-06
branch: sf/trellis-harness/t_0eff6b07
cost: { minutes: 36, tokens: 401631 }
id: l-703258cc
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/plan/skills_sync.ts
  - core/internal/gate/defaults/lint.json
  - schema/v1/events.json
  - docs/design/2026-12-06-r134-use-source-code.md
  - aux/packages/mission/src/learn/share_pack.ts
  - aux/packages/mission/src/plan/skills_remote.ts
  - aux/packages/skills/src/adopt.ts
  - aux/packages/aux-node/src/wire_changes_minion.ts
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/aux-node/src/wire_ui_skills_share.test.ts
---

Decided (R134 SHARE-2): mission/src/plan/skills_sync.ts. createSkillShare is one machine's side, createSkillSync the overlord's; both ride skills_op list/get/install/remove (plan/skills_remote.ts), no new fleet kind. Ported from Hermes tools/skills_sync.py (origin hash: a copy still equal to local_hash reports the hash it arrived with, so a pack/unpack difference can never bounce a skill back), skills_hub.py HubLockFile record fields + append_audit_log shape, skills_hub_install.py hub_install_lock. Install goes only through skills/src/adopt.ts createSkillAdopter (replace, mirror ops) + runT1Gate; helpers in aux-node/src/wire_changes_minion.ts createNodeSkillShare. Ruled out: pi (no skill sync or install lock in @earendil-works dist); chunking (SHARE_MAX_BYTES 256 KB, one NATS message allows 1 MiB and core/internal/natsx sets no other limit); treating every folder that disappears as remove-everywhere (a merge also archives), so a plain delete only hides it on that machine and nodeSkillShare().forget(folder, 'all') is what writes the realm tombstone. Watch out: SHARE-3's Delete route must call forget(skill,'all'); the 'keep my working copy until the new one passes here' rule (design 1.4) is not done, an unchanged or already-shared copy is replaced. The core gate limit is 64 KB (core/internal/gate/defaults/lint.json), so references/ are left out of the gate candidate. Ledger kinds skill_share_sent/installed/refused/removed are not in schema/v1/events.json (core not owned): ledger.append takes them, an export filtered by kind would not know them. A skill in an app this machine never opened waits in <state>/skills-share.json.
fleet.ts startMinion calls wireUiMinion without stateDir or configDir (fleet.ts was outside this card). So createNodeSkillShare (aux-node/src/wire_changes_minion.ts) keeps skills-share.json beside the exported skills folder (SHARED_SKILLS_ENV), and a minion reads [skills] share from resolveAuxConfigDir (TRELLIS_AUX_CONFIG or the default). Watch out: a minion started with --aux-config only will not see its own switch; passing ctx.configDir in fleet.ts fixes it. The overlord's switch is read from its real config folder and stops polling and installs for the whole realm.
Reuse: hermes tools/skills_sync.py sync_skills, _install_new_skill, _update_existing_skill, _read_suppressed_names -> mission/src/plan/skills_sync.ts; _replace_skill_dir and _recover_orphan_backup -> skills/src/adopt.ts writeSkill and recoverBackup; tools/skills_hub.py HubLockFile.record_install and append_audit_log -> skills_sync.ts records and ledger events; tools/skills_hub_install.py hub_install_lock -> oneAtATime in both files; tests/tools/test_skills_sync.py and test_skills_hub_lock_file.py case lists -> skills_sync.test.ts, adopt_share.test.ts. Reuse: kheira createSkillAdopter, runT1Gate, share_pack.ts, SkillStore archive (no second install path). Reuse: none from pi (no skill sync or install lock in its dist). Checked: the core gate is set on every node role (core/cmd/trellisd/serve_gate.go), so installs can run on overlord and minion; not yet run live between two machines.
