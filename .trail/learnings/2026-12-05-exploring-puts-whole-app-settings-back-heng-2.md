---
title: Exploring puts whole-app settings back and the bench resets saved settings
author: Heng
date: 2026-12-05
branch: sf/trellis-harness/t_39f21a7e
cost: { minutes: 8, tokens: 23594 }
id: l-670f3949
scope: repo
status: active
replaces: l-e1cba8c3
src: agent
touches:
  - aux/packages/mission/src/learn/appwide.ts
  - aux/packages/mission/src/learn/objective.ts
  - aux/packages/mission/src/learn/objective_appwide.test.ts
---

Decided: a press that changes how the whole app looks or reads (language, layout/docking, theme, units, panel size) is classified by appWideKind() in learn/appwide.ts (by name, or by the heading of the list it sits in) and handled by pressAppWide() in objective.ts: at most once per kind, only when planPutBack() knows the way back BEFORE pressing (a switch pressed again, or the sibling choice the page shows as in use: pressed/checked/selected state); the way back is pressed and checked on a fresh look. No skill is kept for such a press (a test run would change the app again). A choice with no known way back is not pressed and is told once per kind. If the put-back fails exploring stops (stopped flag in over()). At the end exploreObjectives reloads the start page and names start-view controls that are gone (startViewMissing). Bench: run-explore.mjs copies the app's site storage (readSiteStorage), clears it before the explore pass, and resets to the copy plus the start address before every test run (resetSiteStorage); storageChanges() reports changed keys by name only as a finding. Ruled out: pressing the first language and trusting a reload (a language is a saved setting); pressing every language (30 presses, each needing a put-back); guessing the original choice without a state (could press a second wrong language); classifying bare nouns ('Theme', 'Units', 'Layout', 'Language') as whole-app: they open a list, and wire_learn_sweep.test.ts expects Theme and Units to be pressed. Watch out: the closing message (assist/explore_chat.ts exploreClosing) is rebuilt from saved/skipped/coverage and ignores ObjectiveResult.message, so every finding (tried-and-put-back, could not put back, start view changed) must also be a skipped entry or the owner never sees it; appWide/appChanged/startViewMissing fields are there for a later change to explore_chat.ts (not owned by this card). Apps whose language/layout buttons show no pressed/selected state are never pressed, by design. Do not call features.add(after) in pressAppWide: it would list translated names as new features.
