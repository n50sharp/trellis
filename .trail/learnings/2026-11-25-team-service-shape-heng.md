---
title: team service shape
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_98c571cf
cost: { minutes: 2, tokens: 51019 }
id: l-ea6022cc
scope: repo
status: active
src: agent
---

createTeam list/save in mission/src/team/team.ts; handleTeam(deps, req, res) takes deps FIRST (card order, differs from the old stub which had req,res,deps): T211 must call it that way. State is derived only from fleet.invites labelled with member_id (newest created_at wins) plus fleet.status node state; team.json keeps next_no so agent numbers are never reused. Removing pending/joined throws E_CONFLICT.
