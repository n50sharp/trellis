---
title: ui16 setup page plan style switch
author: dev2
date: 2026-12-18
branch: main
id: l-ec523887
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/mission-setup.mjs
  - aux/packages/mission/static/mission-setup.html
  - aux/packages/mission/static/mission-setup.css
---

Decided: the switch is two radios (plan-style-steps, plan-style-cards) in their own section after Objective in mission-setup.html, not inside More details, so the owner sees it; labels Plan as steps / Plan as task cards; steps checked by default. mission-setup.mjs buildCreatePayload (~L535) and buildUpdatePayload (~L581) send fields.plan_style only when both radios exist in the page, the same way machines is handled, because the older D29 test deepEquals patch.body.fields and a page without the switch must keep the mission's style. prefillFromMission (~L623) reads mission.plan_style (top level, store.ts L236 gives it only for cards) so a mission with none shows steps. Ruled out: a select (looks like a form field, not a two-way switch); sending plan_style only when cards (an update back to steps would then never reach the route, which keeps the old cards). Watch out: the update always sends the shown value, so saving a stored cards mission without touching the switch must keep cards - tested.
