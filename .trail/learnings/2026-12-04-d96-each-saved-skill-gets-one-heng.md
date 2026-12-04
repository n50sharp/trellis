---
title: D96 each saved skill gets one test run; working only when the goal was met
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_c205178c
cost: { minutes: 11, tokens: 227373 }
id: l-8977beb5
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/learn/recorder.ts
  - aux/packages/mission/src/learn/recorder_delayed.test.ts
  - aux/packages/mission/src/learn/skilltest.ts
  - aux/packages/aux-node/src/wire_learn_skilltest.test.ts
  - aux/packages/mission/src/learn/explore.ts
  - aux/packages/mission/src/learn/service.ts
  - aux/packages/mission/src/learn/types.ts
  - aux/packages/mission/src/learn/skillfile.ts
  - aux/packages/mission/src/assist/explore_chat.ts
  - aux/packages/aux-node/src/wire_learn.ts
---

DECIDED: LearnService.verify (mission/src/learn/service.ts) is the one test run of a saved skill: navigate to the skill's start_url first (fresh start, even if the pane is on that page), then replaySkill as 'agent', then skilltest.ts outcomeOfReplay marks it: working only when status is done AND (no end state, or the end state was confirmed); done but end state never seen = not working yet; failed/needs_agent = not working yet with the plain reason (the hand-over tail 'Goal: ...' is cut off so the owner reads which step and what the page showed). unsafeReason (skilltest.ts) refuses to run a skill whose name, goal or step target names say save/send/submit/buy/pay/delete/remove/upload (and a few close words) or that types into a secret/password field: status untested 'may change data'. The result lives in LearnedSkillData.test and on a 'Test run:' line of SKILL.md (skillfile.ts testPatches patches both), and shows as info.test_words in the list API. Who runs it: the owner's Watch/Learn stop (learn/http.ts stop route, wire_learn.ts stopExtRec, endWatch for a non-exploring agent session) runs it right after the save; an EXPLORING session is tested by the chat AFTER sweep and finish (explorePort.verify in wire_learn.ts, ExploreSessionPort.verify in assist/explore_chat.ts) so the session's guarded+recording act is already restored and the test steps are never recorded as new steps. The sweep gets TEST_RESERVE_SHARE (80%) of the time left so the tests are not starved; skills not reached stay untested ('the time was up'). The agent's run_skill (LearnService.replay as agent) appends a Note for a not-working or untested skill so the agent tells the owner. RULED OUT: testing inside the sweep per feature (the page the test leaves behind would change the next feature's start_url and the recorder would see the test's navigation); a pixel or screenshot check (page structure only); marking a skill working just because all steps ran when it has an end state. WATCH OUT: a skill with no end state (no switch) is 'working' only in the weak sense that every step ran; the reason says so. The learn list UI (mission/static/learn.mjs line ~201) is NOT owned by this card: it still prints only the step count, the API already gives test_words. D95 review fix: Recorder.checkPending now keeps looking up to DIRECT_LOOK_WINDOW_MS (1.5 s after the click, every 300 ms, max 6 looks) with an injectable sleep.
