---
title: "D86 R110 D89: replay stops on a missing label, explore keeps a feature list, side panel waits for the approval"
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_bd5198ce
cost: { minutes: 8, tokens: 145998 }
id: l-767f116c
scope: repo
status: active
src: agent
touches:
  - aux/packages/browser-ext/src/sidepanel_api.ts
  - aux/packages/browser-ext/src/sidepanel_api_flow.test.ts
  - aux/packages/mission/src/learn/explore.test.ts
  - aux/packages/mission/src/learn/explore.ts
  - aux/packages/mission/src/learn/index.ts
  - skills/starter/explore-an-app/SKILL.md
  - aux/packages/mission/src/learn/learn.test.ts
  - aux/packages/mission/src/learn/replay.ts
  - aux/packages/mission/src/assist/explore_chat.ts
  - aux/packages/browser-ext/src/sidepanel_api.test.ts
---

DECIDED: (a) replay.ts findTarget returns via 'none' when a target HAD a name and no element matches; replaySkill looks 3 times (settle sleep between) then stops with 'Step N: <label> not found ...' and sends no action. Old coordinates are used only for a target that never had a name. Before, it clicked the old spot and reported done (effibit01 A11). (b) explore.ts: EXPLORE_DEFAULT_MS 15 min, EXPLORE_MAX_MS 30 min; new FeatureList (safe, named, distinct clickable features per screen, filtered through exploreCheck) and sweepFeatures (one skill per feature until list done or time up; sweepMessage names every skipped feature and why). SKILL.md v3 tells the agent to keep that list. (c) sidepanel_api.ts: learnJson turns network errors and bodiless/HTML errors into plain sentences (plainLearnFailure); fetchLearnStatus waits up to 5 s for the approval card while a startWatchLearn for that tab is pending (startsWaiting map); stopWatchLearn says so when no steps were recorded. RULED OUT: I could not reproduce a hard server-side break: the node routes (browserext/http.ts learn/*, wire_learn.ts startRec/startApi) join ONE approval correctly in the fake-node flow test (sidepanel_api_flow.test.ts). The likeliest live cause is timing: sidepanel.ts looks at status once, 150 ms after the click, and keeps polling only if that look saw an approval or session; on a slow node the watch/start request has not arrived yet, so no card ever shows and the button stays disabled. WATCH OUT: not in owns and NOT changed: assist/explore_chat.ts still clamps chat minutes to 10 default / 15 max (matchExplore), aux-node/src/wire_learn.ts does not yet call FeatureList/sweepFeatures (the agent follows SKILL.md instead), and sidepanel.ts should poll status itself while a start is pending (the fetchLearnStatus wait is a bridge). The fix is unproven against effibit01 (no live access this card).
