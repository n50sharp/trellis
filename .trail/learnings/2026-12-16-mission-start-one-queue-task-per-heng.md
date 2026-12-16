---
title: "Mission start: one queue task per mission card, steps for an old minion"
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_d991a61f
cost: { minutes: 32, tokens: 174088 }
id: l-7217bec2
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/plan/fanout_cards.test.ts
  - aux/packages/mission/src/plan/fanout.ts
  - aux/packages/mission/src/plan/parse.ts
  - aux/packages/aux-node/src/plan_self.ts
  - aux/packages/mission/src/runner/card_loop.ts
  - aux/packages/mission/src/card/validate.ts
---

## Decided
- missionStart (aux/packages/mission/src/plan/fanout.ts) takes the cards path when the mission's plan_style is cards AND every plan row carries `card`. One A9 task per card, key <mission_id>/c<n> (rerun <mission_id>/r<run>/c<n>), parents = the after cards' tasks plus the previous card with the same assignee.
- A clean-up row is a clean-up task (no card) whose parents are that machine's last card plus the last card of every capability: assignee, because a capability card may have landed there.
- The version gate (cardsRefusal) reads fleet.status health[].info.aux_version, which comes from the heartbeat. The fleet hello a minion's core sends names only the core version. This machine has no heartbeat to itself, so status.node_id and a role overlord row (plan_self.ts) pass without a version. No version, or fleet.status failing, means steps.
- The steps fallback records its rows WITHOUT card and after. That is what keeps a second start on the steps path (same keys, no second chat line). The gate runs only while the mission is planned, so a minion downgraded after a cards start does not flip it either.
- In the fallback a step's instruction is the card's objective with its {blanks} filled, not the short title.
- A card with several apps also sends body.apps: the minion's cardFor (runner/card_loop.ts) validates the card against task.app plus body.apps and would otherwise drop it.

## Tried and ruled out
- Persisting the fallback as mission_updated {plan_style: steps}: the projection moves a planned mission back to draft on any changed field (store/projection.ts, toDraft), so the start would fail.

## Watch out
- After a fallback the mission record still says plan_style cards; whether a mission is RUNNING as cards is whether its rows have `card`.
- The fallback has no parents, like any steps mission: a card's after is not enforced across machines.
- Not done here: nothing moves a card task from review to done yet (mc7), so until that lands a child card and a clean-up stay in todo. A card that ends blocked or failed also leaves its children and its clean-up in todo.
- cards on different capability: assignees are not chained with each other or with minion: cards, since fan-out does not know which machine they land on.
