---
title: R61 Agent Chat Arial font and form-control inheritance
author: Heng
date: 2026-11-29
branch: sf/trellis-harness/t_04d816aa
id: l-551e68d6
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/assist-panel.css
  - aux/packages/mission/static/assist-panel.test.mjs
---

Set font-family: Arial, "Helvetica Neue", Helvetica, sans-serif on .assist-panel and font-family: inherit on .assist-panel input, .assist-panel textarea, .assist-panel select, .assist-panel button, .assist-panel option, .assist-panel optgroup in aux/packages/mission/static/assist-panel.css, keeping .assist-mention-hint code as ui-monospace, monospace. Each control selector must be prefixed with .assist-panel so page-level form controls outside Agent Chat are unaffected. Verified with node --test in aux/packages/mission/static/assist-panel.test.mjs and getComputedStyle(...).fontFamily in headless Chrome.
