---
title: "D102 skill check-up: refile, test, then merge; add-on tabs repaired through wrapExtAct"
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_1ede1e87
cost: { minutes: 14, tokens: 274377 }
id: l-9508e476
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/aux-node/src/wire_learn_repair_ext.test.ts
  - aux/packages/aux-node/src/wire_learn_checkup.test.ts
  - aux/packages/mission/src/learn/service.ts
  - aux/packages/tools/src/app_learn.ts
  - aux/packages/tools/src/app_learn_d102.test.ts
  - aux/packages/mission/src/learn/checkup.test.ts
  - aux/packages/mission/src/learn/checkup.ts
  - aux/packages/mission/src/learn/index.ts
  - aux/packages/mission/src/learn/skillfile.ts
---

DECIDED: checkupSkills (mission/src/learn/checkup.ts) runs refile -> test -> merge, in that order (the card listed merge before test, but the copy that WORKS must be the one kept, so the test run comes first). Refile (LearnService.refile, skillfile.ts refilePatches) only changes the app name the owner sees (app_name line, title, description, JSON); the skill id stays, like rename. The name comes from other skills of the same origin, else an open pane (CheckupPane.name); a bare address nobody can name stays and is listed ('could not be filed'). Test = service.verify (D96 rules unchanged); unsafe skills are only marked 'untested: may change data'; a skill that worked in the last 24 h is not run again (retest after that); an app with no open pane is named in needOpen (the agent asks the owner to open it) and never marked. Merge (LearnService.merge) archives the copy (store.archive: restorable, same call as the owner's Delete) and keeps its name in LearnedSkillData.aliases ('Also called:' line); find() matches aliases. Duplicates = same origin and (same meaningful words in the name after dropping a/the/to/for/and/it... OR near-same steps: equal for 2 steps or fewer, 80% shared for more); two skills ending in opposite states of the same switch are never merged (oppositeEnds). Keeper rank: working > untested > not working, then has an end state, then more repairs, then the one that needed no refiling. The agent reaches it as app_learn action 'checkup' (tools/src/app_learn.ts): it rides start with the wl1 hint {checkup, app, merge:false} and pane_id '*', because panes.ts only lets start/stop/status through and pane-host.ts is not ours; wire_learn.ts runCheckup answers {summary,...} and refuses while the agent explores/watches or when a pane is being recorded (test steps would be recorded). Whole pass budget 150 s (CHECKUP_TOTAL_MS, under the tool's 180 s); skills not reached are listed ('ran out of time') and a second ask carries on. D97 review fix: hookRepair (wire_learn.ts) now has hookExtRepair for x-* add-on tabs: wrapExtAct on the tab, same Recorder/repairAct rules; it does NOT hook a tab that already has a wrap (an exploring session's guard must stay). Tested through the real createBrowserExt http+WebSocket add-on (wire_learn_repair_ext.test.ts).
RULED OUT: deleting merged copies (nothing is deleted without the owner's yes; archive keeps them and the summary says so); a new page button (Kheira rule: the agent does maintenance when asked); a new tool name (a new tool needs pane-host.ts/index.ts, outside this card's files); one wrap per tab composed with an older one (too fragile; skip instead).
WATCH OUT: the starter skill text is CHECKUP_SKILL_TEXT in tools/src/skill_checkup.ts; skills/starter/check-my-skills/SKILL.md (not in this card's owns) must be a copy of it. wrapExtAct is single-slot per tab: any new wrapper must check extActWrapFor first. Names merged as aliases are not checked by nameTaken in wire_learn.ts, so a new save under an alias name can create a second skill the next check-up merges again.
