---
title: T203 mission-setup page
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_30e9412a
id: l-cffc2f3c
scope: repo
status: active
replaces: l-19ea878c
src: agent
touches:
  - aux/packages/mission/static/mission-setup.css
  - aux/packages/mission/static/mission-setup.html
  - aux/packages/mission/static/mission-setup.mjs
  - aux/packages/mission/static/mission-setup.test.mjs
---

mission-setup.mjs exports mountMissionSetup, MISSION_ID_STORAGE_KEY, and SAMPLE_MISSION_FIXTURE. Uses Array.from(querySelectorAll(...)) in readSubObjectives/readRoles/readSystems because real browser NodeList lacks .map (fakedom returns Array). Falls back to SAMPLE_MISSION_FIXTURE and shows #sample-data-tag when GET /mission/api/missions fails, and renders renderAssistFallback in #assist-slot when mountAssist / ./assist-panel.mjs (T205) is absent.
