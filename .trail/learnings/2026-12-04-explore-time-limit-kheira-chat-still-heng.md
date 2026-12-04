---
title: "Explore time limit: Kheira chat still clamps 10/15, skill says go by the message"
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_bd5198ce
cost: { minutes: 2, tokens: 44304 }
id: l-e7a70716
scope: repo
status: active
src: agent
touches:
  - skills/starter/explore-an-app/SKILL.md
  - aux/packages/mission/src/learn/explore.ts
---

Decided: SKILL.md explore-an-app no longer states a number; it tells the agent to use the limit in its instructions / 'N minutes left' messages. Why: learn/explore.ts exploreLimitMs is 15 default / 30 max, but assist/explore_chat.ts (EXPLORE_CHAT_DEFAULT_MINUTES=10, MAX=15) always passes minutes, so the 15/30 never applies on the Agent Chat path. Also: FeatureList, sweepFeatures, sweepMessage in learn/explore.ts have no runtime caller; the per-feature rule is prompt-only (SKILL.md steps 5-8). Watch out: to enforce it, wire wire_learn.ts (build list from snapshots, print sweepMessage on stop) and explore_chat.ts exploreClosing, and raise its clamp; both were outside this card's owns.
