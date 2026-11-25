---
title: T206 operate.mjs Alerts /chat array and terminal remount
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_c05e36b8
id: l-89b30545
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/operate.mjs
  - aux/packages/mission/static/operate.test.mjs
---

GET /mission/api/<id>/chat returns a bare array of messages (not {messages:[]}), so operate.mjs Alerts drawer tab must accept Array.isArray(data) with fallback to data?.messages. mountDynamicSlots() must close and remount terminalHandle on mission switch just like stageHandle and assistHandle so the terminal stays bound to the selected mission.
