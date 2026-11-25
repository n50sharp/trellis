---
title: systems URLs reduce to origin
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_0ca6205a
cost: { minutes: 2, tokens: 32478 }
id: l-f1972675
scope: repo
status: active
src: agent
---

systemsToApps (store/ui_fields.ts) maps an http(s) string to new URL(s).origin because projection appProblem accepts only a bare origin; a pasted URL with a path would otherwise reject the whole mission.create. MissionRecord (plan/parse.ts) now declares sub_objectives and roles for strict tsc.
