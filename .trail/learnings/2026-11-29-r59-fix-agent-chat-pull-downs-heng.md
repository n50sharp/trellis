---
title: "R59 fix: Agent Chat pull-downs must be themed and not rebuilt by polls"
author: Heng
date: 2026-11-29
branch: main
id: l-f4ec9c50
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/assist-panel.css
  - aux/packages/mission/static/assist-panel.mjs
  - aux/packages/mission/static/assist-panel.test.mjs
---

decided: .at-select uses var(--card-2)/var(--text)/var(--border) + color-scheme: dark and themes option/optgroup, because a transparent select with inherited light text shows an unreadable white native list on Windows. drawTalk in assist-panel.mjs keeps a signature in talkRow.dataset.sig and skips replaceChildren when nothing changed: loadAgents/poll redraw every few seconds and rebuilding the selects snapped an open list shut (machine could not be picked). Machine pull-down is always enabled; picking a machine switches Agent to Machine agent. watch out: fake-DOM tests cannot see either bug; check UI cards in a real browser (open the list, wait past one poll).
