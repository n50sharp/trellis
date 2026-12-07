---
title: "R173: a find/select step never uses a data command; stale command answers hand the step to the agent on screen"
author: Heng
date: 2026-12-07
branch: v1016-r173
id: l-662f00b2
scope: repo
status: active
src: agent
---

decided: owner_style.ts fixHint drops a read-only data command from find/pick/select/show steps (CHOSEN regex keeps reads about an already chosen aircraft); the orphan rule then drops later @id commands, so the agent selects and tracks on screen. command_step.ts direct() returns needs_agent + stale (age words) when the pick is still old after the R166 second look, remembers nothing and posts no callsign; run.ts hands the agent 'pick from the live map on screen' (staleTold). Command watch: first read with 'no earlier answer gave it' or an agent alt read after old data sets viaScreen, the rest of the watch is read by the agent from the app's own panel. ruled out: rewording the step with 'show it selected' (R171) - the data still decides the pick. watch out: tests that planned 'Find ...' with a command hint now use 'List ...'; command_view test needs a fixed now.
