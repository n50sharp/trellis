---
title: "use source code chat flow: matcher, approval, one review card, share on Save"
author: Heng
date: 2026-12-06
branch: sf/trellis-harness/t_fd57ad55
cost: { minutes: 9, tokens: 200121 }
id: l-54ffc09b
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/assist/source_chat.test.ts
  - aux/packages/mission/src/assist/source_chat.ts
  - docs/design/2026-12-06-r134-use-source-code.md
  - aux/packages/mission/src/assist/explore_chat.ts
  - aux/packages/mission/src/assist/index.ts
  - aux/packages/mission/src/learn/source/make.ts
  - aux/packages/mission/src/learn/ops_review.ts
  - aux/packages/mission/src/assist/learn_review.ts
  - aux/packages/mission/src/learn/params.ts
---

DECIDED (R134 SRC-3, assist/source_chat.ts): matchSource sits beside matchExplore and is pure words; explore_chat.ts now exports SOURCE_ASK and matchExplore returns null for it, so 'use source code X to explore' never starts exploring. The folder is measured with intakeRepo BEFORE the one approval card (the card needs real file and MB numbers), nothing is run and the live app is not touched until the owner says yes (deps.target is called only after approve). The review card is NOT a new card: createSourceReviews returns the same LearnReview / LearnReviewMessage shape as LearnOpsService, so assist/learn_review.ts handleLearnReviewHttp (type LearnReviews) and the page's Keep/Drop/Rename/Save draw and drive it. Rows: works -> works, change command ('asks') -> unchecked and pre-ticked, failed and needs_key -> failed, cannot be kept. Data reads (draft.review.ops) ride on the same card with ids 'op:<id>'. Save = saveSourceSkills (this machine) then deps.share() (skills sync tick); the closing words only claim what share answered (told N machines / only machine / sharing off / could not tell yet). plannerSkillCard (learn/params.ts) now lists command skills (data.tool) first and ends their goal with ' (command)'. REUSE: Hermes skills_guard.py format_scan_report -> the 'Left out (N): name - why' rows (header, one compact line per finding); explore_chat.ts splitCanvasHint/chooseExplorePane/ExplorePaneRow (one matcher pattern, one pane choice); learn/ops_review.ts card shape, Keep/Drop/Rename rules and wording; learn/source/* (SRC-1/2) for the reading and the skills. Hermes has no chat flow to copy; pi has none either. RULED OUT: a second card type for the page (would need a new route and page code); counting files without intakeRepo (a second copy of the skip list). WATCH OUT: (1) plannerSkillCard sorts the array it is given IN PLACE because LearnService.plannerAbilities (learn/service.ts ~372) pairs card[i] with all[i] for status; if that is ever changed to read status from the card, drop the in-place sort. The mark goes in goal, never in name (the planner looks skills up by name). (2) NOT WIRED YET: nothing outside assist/ calls createSourceChat. aux-node/src/wire_ui_overlord.ts and wire_ui_minion.ts (not owned by this card) must call matchSource BEFORE matchExplore, build SourceChatDeps (approve = the D73 approval card, target = pane + collectSeed + toolClient + store/vocab/ops, share = skillSync.tick), add reviews.messages() next to learn-reviews messages, and route /learn-review to the source reviews when the id is not an ops review. (3) A Windows folder path with spaces must be in quotes in the owner's words. (4) tests need aux pnpm install (no node_modules in a fresh worktree).
