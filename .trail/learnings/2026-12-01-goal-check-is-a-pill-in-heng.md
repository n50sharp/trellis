---
title: "Goal check is a pill in the bar, body is a drop-down"
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_4b8b75eb
cost: { minutes: 1, tokens: 1637 }
id: l-5039e4bc
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/goal-check.mjs
---

Decided: the goal check in the 64px top bar is only a one-line pill (goal-pill, 32px like the picker); the goals, Complete, note and Override live in .goal-body, position:absolute top:calc(100% + 6px), z-index 60, max-height 70vh, overflow:auto (aux/packages/mission/static/goal-check.mjs render, goal-check.css). Opened/closed by the pill, the Start bar 'Checking result' pill (mountGoalCheck toggle) and 'Open goal check' in Agent Chat (open); open by default while judging. Ruled out: rendering the whole panel inline in .topbar-controls - the fixed 64px align-items:center row in operate.css clipped it up and down (orchestrator real-browser check). Watch out: below 900px .goal-body becomes position:fixed top:72px so it hangs from the bar; below 600px the pill reads 'Goals' and operate.css hides the h1 so the bar does not overlap. goal-check.test.mjs asserts the CSS keeps the body absolute; screenshots in docs/ux/v0111.
