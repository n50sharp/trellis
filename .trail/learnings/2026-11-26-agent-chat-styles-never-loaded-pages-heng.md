---
title: "Agent Chat styles never loaded: pages must link assist-panel.css"
author: Heng
date: 2026-11-26
branch: sf/trellis-harness/t_de832adf
id: l-5ea645f7
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/assist-panel.test.mjs
  - aux/packages/mission/static/mission-setup.html
  - aux/packages/mission/static/operate.html
  - aux/packages/mission/static/team.html
---

decided: mission-setup.html, team.html and operate.html link ./assist-panel.css before their own sheet (assist-panel.test.mjs checks it). ruled out: injecting the link from mountAssist (hidden dependency). watch out: assist-panel.css existed since T205 but no page linked it, so the chat rendered unstyled and grew with its messages; any new page that calls mountAssist must link it too.
