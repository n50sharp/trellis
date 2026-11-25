---
title: Team page falls back to built-in sample fixture when API unavailable
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_36b798ee
id: l-4872b2b9
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/team.css
  - aux/packages/mission/static/team.html
  - aux/packages/mission/static/team.mjs
  - aux/packages/mission/static/team.test.mjs
---

In aux/packages/mission/static/team.mjs, loadTeam falls back to SAMPLE_TEAM_FIXTURE on initial load failure (HTTP error or fetch rejection) and shows #sample-tag ('Sample data' in team.html), clearing state.sampleData when a subsequent poll or saveTeam succeeds.
