---
title: mission router reads welcome deps late-bound from the service
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_915fb4ff
cost: { minutes: 2, tokens: 42852 }
id: l-58fc287c
scope: repo
status: active
src: agent
---

routes.ts handle() takes welcome deps from options.welcome or service.welcome (late-bound), so missions.ts need not pass them: wire_ui_overlord (T211) receives router=missions.web and must set web.welcome = {welcome, flow, owner}. /mission/ and /mission/static/setup.html 302 to the flow step unless step is operate. Ruled out: editing missions.ts (not owned).
