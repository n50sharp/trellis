---
title: "R87 Start bar: blocked mission Continue and Stop"
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_106accb9
id: l-3b879165
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/operate.html
  - aux/packages/mission/static/operate.mjs
  - aux/packages/mission/static/operate.test.mjs
  - aux/packages/mission/static/start-bar.css
---

Decided: in aux/packages/mission/static/operate.mjs startAvailability and renderStartBar, approval or missing block keeps the Agent Chat approval text and hides Continue/Stop; cap/error blocks show block.text, hide Start mission, and show Continue (primary, title with machine and step) + Stop mission (secondary). Stop mission asks once via #stop-mission-dialog-backdrop in operate.html instead of inline confirm or window.confirm so #start-bar stays 44px on desktop and testable in FakeDocument. Ruled out: keeping Start mission visible beside Continue (two primary buttons side by side) or keeping #start-bar fixed 44px with overflow-x:auto on mobile (truncates the cap line to ~50px); @media (max-width: 899px) in start-bar.css wraps #start-bar cleanly. Watch out: applySelectedMissionData must compare mission.block as well as state/archived so live polling updates the Start bar if block changes; headless chrome tests of operate.html must serve theme/ember.css from aux/packages/canvas/static and wait for .startup-overlay to clear.
