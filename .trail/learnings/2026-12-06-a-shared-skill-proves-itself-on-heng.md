---
title: A shared skill proves itself on each machine before it replaces a working one
author: Heng
date: 2026-12-06
branch: sf/trellis-harness/t_aa8ee525
cost: { minutes: 26, tokens: 312852 }
id: l-fcbe844b
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/aux-node/src/wire_learn_arrival.test.ts
  - aux/packages/mission/src/learn/http.ts
  - aux/packages/mission/src/learn/http_share.test.ts
  - aux/packages/mission/static/learn.css
  - aux/packages/mission/static/learn.mjs
  - aux/packages/mission/static/learn_share.test.mjs
  - aux/packages/skills/src/scan.ts
  - aux/packages/skills/src/scan_package.test.ts
---

## Decided
- R134 SHARE-3: aux-node/src/wire_learn.ts createSkillArrival WRAPS this node's share object (nodeSkillShare: install, list, remove on the same object, so the overlord's self.install and a minion's skills_op get it too). skills_sync.ts and wire_changes_minion.ts were outside the card, so there is no proper hook parameter; a 2 s timer hooks the object once it exists.
- A newer version of a skill that is 'working' here is answered 'kept', held in <state>/skills-arrival.json and tried while staged in memory (stagedSkillStore + LearnService.verify), never inside the install call: the overlord waits only 30 s for an op and a test run can take longer. It installs only if it works.
- Arrived = test untested with no 'at' and a reason starting 'it arrived from another machine' or 'untested here' (awaitsArrivalTest). skillCard must not upgrade those to 'working' from the origin machine's answer fields.
- DELETE ?scope: mission/src/learn/http.ts removeSkill lists, removes, THEN calls forget(folder, scope). A version this machine did not take (held, failed, pinned) is remembered in the notes and added to list().deleted shas, otherwise the overlord's tombstone check (gone.shas has the current hash) fails and 'every machine' removes nothing elsewhere.
- skills/src/scan.ts scanPackage ports Hermes skills_guard (INSTALL_POLICY: a realm machine is 'trusted'); injection and exfiltration stay scanText's.
- Reuse: hermes tools/skills_hub_install.py install_from_quarantine, skill_lock.py is_locked_skill, skills_sync_bundled_ops.py diff_bundled_skill, skill_usage.py record_installed (kheira usage.ts recordUse), tests test_skill_lock.py and test_skills_hub_install_isolation.py. pi: nothing installs or tests skills.
- This ends the 'keep my working copy is not done' and 'SHARE-3 must call forget' notes of the SHARE-2 learning.

## Tried and ruled out
- forget() before the folder is removed: a pinned skill's delete fails, but the other machines still removed it.
- Restoring a backup after a failed test: the overlord would install the new one again on the next pass (loop).

## Watch out
- Test runs use Trellis panes only (never a browser add-on tab) and skip watched or explored panes, but nothing stops one from navigating a pane a mission step is using.
- App-driver skills get the safety check but no arrival test and no keep-the-working-copy rule (they have no test status).
- The overlord's works_on keeps the status word of the current version only: not the reason, and nothing for a machine that kept its own copy (needs skills_sync.ts).
- In the code: aux-node/src/wire_learn.ts, mission/src/learn/http.ts, mission/static/learn.mjs (Delete question), skills/src/scan.ts.
