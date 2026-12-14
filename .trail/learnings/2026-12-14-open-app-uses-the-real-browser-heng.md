---
title: Open app uses the real browser unless asked not to
author: Heng
date: 2026-12-14
branch: sf/trellis-harness/t_13771965
cost: { minutes: 12, tokens: 206507 }
id: l-ac3a5e14
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_open_app_default.test.ts
  - aux/packages/mission/src/assist/chat_actions.test.ts
  - aux/packages/mission/src/assist/prompts.test.ts
  - aux/packages/mission/src/openapp/auto.test.ts
  - aux/packages/mission/src/openapp/minion.test.ts
  - aux/packages/mission/src/openapp/service.test.ts
  - aux/packages/mission/static/open-app.test.mjs
---

## Decided
- Owner decision (Cheng, 14 Dec, card K7): Open app with nothing said opens in the owner's real browser when the add-on is paired and answers, else Kheira's own browser with notSetUpNote / noAnswerNote. This reverses the R103 default. It is the same rule as the agent's pane_open, except pane_open errors instead of falling back when a paired add-on fails.
- mission/src/openapp/auto.ts browserMode is three-way (true = real or error, false = own, absent = auto). The one copy of the auto rule is addOnPaired + tryRealTab there; service.ts (overlord path), minion.ts and aux-node minion_pages.ts all call it. The overlord sends a minion NO real_browser field for auto, so the minion decides with its own pairing.
- Chat words '<address> in the canvas' / 'in Kheira': chat_actions.ts pageActionOf puts those words into the open_app app string, and static/open-app.mjs strips them and posts real_browser false. The string is the carrier because chat-cards.mjs open_app only fills the App field and clicks Open. Change one of the two IN_CANVAS regexes and change the other.
- The form's 'Open in my real browser' box now starts ticked; ticked sends no field (auto), unticked sends false. 'Try again' posts false: a failed pane only exists in Kheira's own browser.

## Tried and ruled out
- Passing a flag in the page action args: chat-cards.mjs drops everything but app and machine.
- Treating any dotted word as a site before 'in the canvas': 'report.pdf' would become https://report.pdf, so bare hosts need a known ending (BARE_HOST); everything else goes to the model, which prompts.ts tells to pass real_browser false.

## Watch out
- A new caller of open-app or open_app that omits real_browser gets the real browser on a paired machine. Pass false for anything that must stay in Kheira's own.
- prompts.ts carries the 'in the canvas' rule for the model; the pane_open tool description (tools/src/pane.ts) does not mention those words.
