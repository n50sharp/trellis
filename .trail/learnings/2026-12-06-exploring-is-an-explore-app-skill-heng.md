---
title: "Exploring is an explore-<app> skill with a journal, a plan and a reviewed method (D110a)"
author: Heng
date: 2026-12-06
branch: sf/trellis-harness/t_4bf0fbb9
cost: { minutes: 30, tokens: 460663 }
id: l-a6b7e230
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/aux-node/src/wire_learn_d108j.test.ts
  - aux/packages/mission/src/learn/explore_skill.test.ts
  - aux/packages/mission/src/learn/explore_skill.ts
  - aux/packages/mission/src/learn/site_state.ts
  - aux/packages/mission/src/learn/site_state_retry.test.ts
  - aux/packages/mission/src/assist/explore_chat.ts
  - aux/packages/mission/src/assist/explore_chat_d110a.test.ts
  - aux/packages/agent-runtime/src/review.ts
  - aux/packages/agent-runtime/src/review_explore.test.ts
---

Decided: mission/src/learn/explore_skill.ts holds the whole loop. Skill explore-<app> (frontmatter explore_method: true, NOT learned: true, so the learned list and learnStorePort.list never show it) = SKILL.md method in plain steps plus a json fence trellis-explore-method, references/journal.json (per item: last outcome, ways tried with build id/text/time, runs, gave_up) and references/method-ledger.json (before/after per patch). ExplorePlan.decide is read by exploreObjectives (objective.ts, option plan): order not_reached, failed-by-a-new-way, new; covered, left-alone and gave-up items are skipped with no press; a failed way is blocked until the build id (appBuild of the seed) or item text changes or 7 days pass; every available way failed twice = gave up until the LAST attempt is stale. Journal keys are kind-prefixed (a:/f:) because a feature 'Traffic' and the ability 'Traffic' collide otherwise; an ability reached by tool/read marks its control done so the feature pass does not press it. reviewMethod (after wire_learn explorePort.review, after the test runs) raises/lowers ways by helped*2 - wasted/2, drops a never-helping way, adds skip rules for refused/given-up features, learns per-command timeouts (twice the explored time, 6..30 s, tool_way.ts timeoutFor/onTime). rollbackExplore restores the last ledger entry's before-state after appending a safety entry. startFresh clears the journal and skip rules only. Every explore start (chat or agent app_learn start) now takes the saved-settings copy in startWatchOnce; site_state keep() can be retried until the first act, then seal(). Ruled out: a second store or review loop (it patches through the same SkillStore/learnStorePort); a model-driven review (the inputs are counts, so reviewMethod is rules; reviewReason's trivial-run gate is shared as exploreReviewReason); journaling by seed coverage only (coverage.ts rows lack features). Watch out: mission/src/plan/skills_sync.ts SHARED_FOLDER only matches learned-|app-driver-, so explore-<app> is not shared until that regex gets explore- (not owned by this card). Timeout keys are step.tool names; toolLimits is loaded when an explore starts, a restart without exploring uses the 6 s default. The agent's own app_learn explore has no sweep/verify, so it is not reviewed. Reuse: hermes agent/background_review.py, tools/skill_manager_tool.py, tools/skill_usage.py (patch_count, agent_created -> skills/src/usage.ts recordPatch), tools/skill_ledger.py rollback_entry (before-state first, safety entry), agent/curator.py (explore_method skills never merged/stale in curator.ts). pi: nothing (dist only has provider code).
