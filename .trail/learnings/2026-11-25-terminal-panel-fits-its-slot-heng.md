---
title: terminal panel fits its slot
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_f18a4974
id: l-8dc72be2
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/terminal.css
---

aux/packages/mission/static/terminal.css: .term-root and .term-log had min-heights (260px/160px) taller than the Operation page terminal slot (~232px at 1440x900), so the command form was pushed below the panel edge and clipped. Now root height:100%/min-height:0, log min-height:0 (scrolls), form flex:none - the input stays visible. Seen in the owner preview.
