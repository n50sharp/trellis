---
title: team.mjs render() must not rebuild Fast decisions card
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_7cca53af
id: l-843805c0
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/team.mjs
  - aux/packages/mission/static/team.test.mjs
---

Decided: removed renderFastCard() from render() in aux/packages/mission/static/team.mjs and call renderFastCard() once at mount alongside loadFastSettings()/saveFastSettings(). Ruled out: guarding only #fast-cap inside renderFastCard() while still calling it from loadTeam() polls, because loadTeam() only fetches team members and never updates state.fast. Watch out: calling renderFastCard() inside render() destroys #fast-cap, #fast-readings, and .fast-mode-btn element identity, focus, and half-typed values on every 3s TEAM_POLL_INTERVAL_MS poll.
