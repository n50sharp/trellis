---
title: assist error envelope
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_b40fa6ea
cost: { minutes: 1, tokens: 31243 }
id: l-61d1df8a
scope: repo
status: active
replaces: l-b9a3cdb3
src: agent
---

handleAssist errors use the spec-015 envelope {error:{code,message}} (not flat {ok:false,error}), as chat/api.ts and trust/api.ts do; the page reads err.error.code/message. Rest of the assist service shape is unchanged: createAssist takes runTurn, store, context; handleAssist accepts both arg orders.
