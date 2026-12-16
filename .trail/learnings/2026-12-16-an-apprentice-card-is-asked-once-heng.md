---
title: "An Apprentice card is asked once: openRun leaves the ask to the card"
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_6a1e40a5
cost: { minutes: 1, tokens: 2985 }
id: l-def0b391
scope: repo
status: active
replaces: l-47831293
src: agent
touches:
  - "aux/packages/mission/src/runner/run_lifecycle.ts#openRun"
  - "aux/packages/mission/src/runner/card_loop.ts#cardFor"
  - aux/packages/mission/src/runner/card_loop.test.ts
---

## Decided
openRun (run_lifecycle.ts) calls cardFor (card_loop.ts) and skips the Apprentice Approve / Deny start ask when the task is a valid card, because runCard asks Approve / Change / Skip / Stop before the card's turn. Operator keeps openRun's once-per-run start ask; a task whose body.card does not validate keeps the start ask, since run.ts will not run it as a card. cardFor takes only app, mission_id, cleanup and watch of a Run, so openRun can call it before the Run exists and both places decide 'is this a card' with the same code.

## Tried and ruled out
A fix inside card_loop.ts alone: run.ts awaits openRun in the task hook before runCard is called, so the start ask is already out. Auto-approving it from the card would answer an owner approval in the owner's name.

## Watch out
The app pane opens before the owner answers the card ask, as it already does for planned steps. If runCard ever stops asking in Apprentice, a card would start with no ask at all: the test 'Apprentice asks once before a card' in card_loop.test.ts pins both halves.
