---
title: "R119 explore opens item cards from the app's lists"
author: Heng
date: 2026-12-05
branch: sf/trellis-harness/t_b3ace4cf
cost: { minutes: 6, tokens: 148304 }
id: l-107834c8
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/learn/objective_items.test.ts
  - aux/packages/mission/src/learn/items.ts
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/mission/src/learn/skillfile.ts
  - aux/packages/mission/src/learn/objective.ts
  - aux/packages/mission/src/learn/service.ts
  - aux/packages/mission/src/learn/types.ts
  - aux/packages/pane/src/driver/snapshot.ts
---

Decided: exploreObjectives (learn/objective.ts) got a third pass, exploreItemCards: FeatureList.add now records item lists (learn/items.ts findItemLists: a ref group under a heading like 'Items in view' / 'Search results' / 'Nearby', 2+ names, link/option/treeitem/gridcell/clickable/listitem/row roles, never plain buttons) and leaves their entries out of the feature list (so no 'Use Alpha' skill per list entry). The pass opens an item by name, takes cardButtons (new, safe, named buttons that the pick added), presses each from a fresh load of the list page and saves 'Follow [item]' (itemSkillName). The blank is a SkillInput with source 'item' carried in ObjectiveGoal.inputs, merged in service.saveSteps/updateObjective by params.withObjectiveInputs, and replay.ts substituteTarget swaps the name of the click step that picked the item (point dropped, so a missing item is reported not clicked at its old spot). deriveCheck got an 'item' argument: an address value or text that holds the item's own name/id is not kept in the check, so it holds for any item. One item's card is enough (cards repeat their buttons); the next item is tried only when a card shows nothing new (MAX_TRIES 3). Ruled out: the point probe as code (ExploreView has no way to ask a canvas what is under a point, and a click at a point records a step with no name, so no [item] blank can be filled at run time); it is guidance in explore_chat BUILT_IN_SKILL instead (use an app tool/page function to get the name, then pick it by name). Also ruled out treating buttons under a list heading as items (a 'Sort'/'Filter' button under 'Results' would vanish from features). Watch out: needs ref.heading from the pane snapshot (the add-on text view has no headings, so no item lists there); lists are deduped by heading+url so a list whose entries change keeps its first names; the explore-an-app SKILL.md lives at repo-root skills/starter/ (not under aux/packages/skills, which owns: names but does not exist) and was not edited.
