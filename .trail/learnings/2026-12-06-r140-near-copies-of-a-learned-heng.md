---
title: "R140: near-copies of a learned skill are one skill; a merged copy never comes back through sharing"
author: Heng
date: 2026-12-06
branch: v1011-canvas
id: l-ffc1a47f
scope: repo
status: active
src: agent
touches:
  - "aux/packages/mission/src/learn/near_copy.ts#nearCopy"
  - "aux/packages/mission/src/learn/checkup.ts#checkupSkills"
  - "aux/packages/mission/src/learn/service.ts#merge"
  - "aux/packages/mission/src/plan/skills_sync.ts#place"
---

Decided: near_copy.ts nearCopy() is the one rule for 'the same objective in other words' (same app origin, never opposite ends/verbs): sameObjective, nameKey (the check-up's), meaningWords (synonyms adjust=change, turn on=enable, globe=map, browse=open, plurals), all of the shorter name's >=3 meaning words inside the other's, or >=3/4 shared words AND the same last step, or stepsSimilar; the loose rules never join different done-checks or app commands. checkup.ts uses nearCopyGroups/better from it (moved, not copied). LearnService.merge keeps the copy's steps/test in the kept skill's references/merged-<id>.json (local, not a SHARED_PATHS file), archives the copy, then calls share.merged(drop, keep): skills_sync.ts hide(scope all) + ShareState.merged[uid], and place() answers 'hidden' for ANY version of a merged uid (a plain hidden entry lets newer content back in; the realm revives a tombstoned uid when another machine saves after deleted_at). Ruled out: forget(all) alone (test 'R140: a copy merged away...' fails without the place() guard). Tried and dropped: a slow background test-everything loop (superseded by R141). Watch out: Flights/Vessels-style names (4 of 5 words shared) are only kept apart by their different last step or end state; checkup and the auto-merge share rank(): working > untested > not working. Reuse: Hermes agent/curator.py (archive never delete, absorbed_into record) and the existing Hermes skills_sync port (hidden/tombstones).
