---
title: T205 rework assist-panel hidden and applied state
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_a87d5f6d
id: l-0749d2b6
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/assist-panel.css
  - aux/packages/mission/static/assist-panel.mjs
  - aux/packages/mission/static/assist-panel.test.mjs
---

Added [hidden]{display:none!important} to assist-panel.css so .sample-tag (display:inline-flex) hides when sampleTag.hidden=true even on host pages without welcome.css/setup.css. Moved Apply suggestion applied state from a per-render closure in renderMessage to mountAssist-scoped appliedIds/appliedMsgs sets so draw() re-renders on send/refresh keep the button Applied and disabled.
