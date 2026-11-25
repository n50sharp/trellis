---
title: T200 terminal service shape
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_29d1d0ad
cost: { minutes: 3, tokens: 59496 }
id: l-5521a047
scope: repo
status: active
src: agent
---

createTerminal({append,sendRun,localRun,selfNode,isKnownNode,emit,now,ttlMs}) in mission/src/terminal/service.ts; createTerminalService kept as alias so terminal/index.ts still compiles. handleTerminal now takes (deps, req, res) per card (stub had req,res,deps); T211 must call it that way. Expiry is lazy (decide/list/sweep) plus an unref'd timer; decide flips state before awaiting append so a double click is E_CONFLICT. Core appends terminal_result, aux only appends requested/decided.
