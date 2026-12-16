---
title: "Cards plan: plan_style switch, parse through validateCard, card and after in spec_json"
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_1cbcf803
cost: { minutes: 21, tokens: 243575 }
id: l-27a18aa9
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/plan/cards_prompt.ts
  - aux/packages/mission/src/plan/turn.ts
  - aux/packages/mission/src/store/api.ts
  - aux/packages/mission/src/store/projection.ts
  - aux/packages/mission/src/store/store.ts
  - aux/packages/mission/src/plan/cards_prompt.test.ts
  - schema/v1/aux-api.json
  - aux/packages/mission/src/card/validate.ts
  - aux/packages/mission/src/card/types.ts
  - aux/packages/mission/src/plan/parse.ts
---

Decided: the overlord planner writes mission cards only when the mission's plan_style is cards (fields.plan_style on mission.create / mission.update; projection.ts planStyle refuses anything but steps|cards). store.ts keeps it in a missions column, steps stored as NULL and Mission.plan_style shown only for cards, so a steps mission's record and rows read back exactly as before. turn.ts planMission reads plan_style from missions.get and branches to planCards (cardsPlanningPrompt + parseCardsReply + the same ONE repair turn via cardsRepairPrompt, then applyNamedMachine); the steps path is untouched and planningPrompt is now built from missionBlockLines, shared with the cards prompt, so the steps prompt stays byte-identical (cards_prompt.test.ts checks equality). cards_prompt.ts parseCardsReply: one row per card (step_no = card_no, instruction = title), every card through mc1 validateCard; the parser fills card_id <mission_id>/c<n>, mission_id, card_no, cards, mode (mission mode, else operator), plan_approved false (approval is 8.4's job), from_cards {} (filled at send time, 8.3); card apps are rebuilt from the mission's own app record (planner only says app_origin + where); skills_hint names not listed in app_abilities for that app on the assignee's machine are DROPPED, not refused. store setPlan/toMissionTask keep card and after in spec_json. Ruled out: a new table or event kind (8.3 says rows + spec_json; events.json mission_* payloads are open, as machines/way_hint show); a second JSON extractor (turn.ts extractJson became exported planJson(text, key)). Watch out: cards_prompt.ts and turn.ts import each other (planJson, desktopRefusal one way; cardsPromptLines, parseCardsReply the other); fine because neither uses the other at module top level, keep it that way. NOT done here (later cards): fan-out of cards to A9 tasks and the same-machine chain (mc5), the plan card text (mc6), the 'Sub objectives (each needs at least one step...)' line still says step in the cards prompt, plan/index.ts does not re-export cards_prompt.ts (not owned), schema/v1/aux-api.json mission.create text does not list plan_style yet.
