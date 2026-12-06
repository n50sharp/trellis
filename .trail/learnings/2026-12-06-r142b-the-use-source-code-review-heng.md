---
title: "R142b: the use-source-code review card starts failed and untried commands as Drop"
author: Heng
date: 2026-12-06
branch: v1012-learn
id: l-23af4f53
scope: repo
status: active
src: agent
touches:
  - "aux/packages/mission/src/assist/source_chat.ts#createSourceReviews"
  - aux/packages/mission/src/assist/source_chat.test.ts
---

Decided: mission/src/assist/source_chat.ts createSourceReviews.begin sets choice 'keep' only when the row's outcome is 'works' (and row.keep); everything else (failed, needs_key, asks = a change command never run, unchecked) starts 'drop', and data-read ops start 'drop' unless verify.state is 'works'. Why: make.ts SRC-5 sets keep:true on EVERY command row (so failed commands can be saved marked not working), and begin copied row.keep into choice, so the card showed Keep on failed rows too (the old test's hand-made rows had keep false for failed ones and hid it). The owner may still press Keep: decide() now refuses keep only for a failed data read (OP_PREFIX; ops_review.ts decide refuses to save those), not for a failed command (it is saved marked not working and R141 keeps it from agents). Ruled out: changing make.ts row.keep (saveSourceSkills without a card choice still saves every command, SRC-5) and the learn.mjs card (it already shows choice 'drop' as Drop). Watch out: choice null shows neither Keep nor Drop active in learn.mjs fromLearnReview; always give an explicit choice.
