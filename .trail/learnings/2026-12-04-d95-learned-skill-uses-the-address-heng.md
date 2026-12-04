---
title: "D95 learned skill uses the address setting first, clicks as fallback"
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_a1171558
cost: { minutes: 5, tokens: 120755 }
id: l-ee7a061b
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/learn/direct.ts
  - aux/packages/mission/src/learn/direct_way.test.ts
  - aux/packages/mission/src/learn/goal.ts
  - aux/packages/mission/src/learn/recorder.ts
  - aux/packages/mission/src/learn/replay.ts
  - aux/packages/mission/src/learn/service.ts
  - aux/packages/mission/src/learn/skillfile.ts
  - aux/packages/mission/src/learn/types.ts
---

DECIDED: direct.ts holds the direct way (DirectWay: in query|hash, key, value|null, hash prefix). Recorder (recorder.ts) remembers the address before a switch click (a fresh port.view; switchPlan target), and on the NEXT input (the pane has not yet received it, so the page is still as the switch left it) or in finish() (3 looks, 150 ms apart) checks showsEnd() and directChange(before, now); exactly one query/hash parameter appearing, changing or going away, same origin and path, becomes Recorder.direct[stepIndex]. LearnService.saveSteps stores it as LearnedSkillData.direct only for the goal step (goalStepIndex, the last switch) and only when goal.end exists, so owner Watch/Learn and exploring (both go through service.cut/stop) behave alike. replaySkill applies it before the steps: applyDirect(current address) keeps every other parameter, exec navigate in the same pane, then looks every 200 ms for up to 5 s (directWaitMs) for the end state in page structure; confirmed = done with no click; not confirmed = navigate back to the address it was on, then the D94 steps, then needs_agent. If the end state already shows, the direct way is skipped and the D94 look-first steps do the (click-free) work. RULED OUT: recorded read_ops/data calls (they may write; only address changes count); a wall-clock 5 s loop (tests would spin; it counts looks); hard-coding any app. directChange refuses secret-looking keys (token, session, key...), 10+ digit or 64+ char values (times, ids): not stable. WATCH OUT: a hash route like #/map is not a parameter set; applyDirect only adds '?params' to it when the recorded prefix had a '?'. If the switch sits in a panel that the address change closes, the end state is hidden, so the direct way never confirms and each run pays the 5 s wait before falling back; re-record or accept. Old skills have no direct and run as before. Unproven live (no access to effibit01).
