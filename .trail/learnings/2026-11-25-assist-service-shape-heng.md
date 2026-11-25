---
title: assist service shape
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_b40fa6ea
cost: { minutes: 4, tokens: 64326 }
id: l-b9a3cdb3
scope: repo
status: active
src: agent
---

createAssist takes runTurn(prompt,{session_id,profile:'overlord-assist'}), optional store/stateDir (assist.json), context for operate snapshot; no model = runTurn absent -> E_UNAVAILABLE. handleAssist accepts both (req,res,deps) (the stub order T211 may use) and (deps,req,res). Node type-stripping rejects constructor parameter properties, so AssistError assigns code by hand. Never use bare git stash in the worktree.
