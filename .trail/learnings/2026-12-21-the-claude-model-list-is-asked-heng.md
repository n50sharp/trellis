---
title: "The Claude model list is asked from Claude Code every time, and has no stand-in"
author: Heng
date: 2026-12-21
branch: sf/trellis-harness/t_ebdc3cdb
cost: { minutes: 1, tokens: 33942 }
id: l-a0868912
scope: repo
status: active
src: agent
touches:
  - core/internal/claudebridge/models.go
  - core/internal/egress/bridge.go
  - docs/v1.4.0/cu17b/step1-compare.log
---

## Decided
GET /v1/models on the claude bridge (core/internal/claudebridge/models.go Models, core/internal/egress/bridge.go listModels) sends Claude Code a control_request initialize and returns the resolvedModel ids. models_catalog.ts listClaude asks each time: no cache file row, no builtin, a failure is source none with an empty list and a reason. The owner's rule is that the list comes from the provider, and a pinned or old list is a fallback.
egress.go serve gives the aux list request a bridge profile when [profile.claude] is missing: only saving a model writes that profile, and Welcome needs the list to choose the first model.
providers.ts and welcome.mjs name no Claude model, the anthropic preset included. What the deleted entries carried now comes from lookupModelLimits (window) and supports_effort in the live list (effort choice); welcome.ts save keeps the price a section of the same provider already has.
A saved model that is not listed stays selected (welcome.mjs renderListNote); matchStaleModel is not used for claude.

## Tried and ruled out
Dropping the quiet settings to get a longer list. With CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC or DISABLE_TELEMETRY set (claudebridge.go fixedEnv), Claude Code 2.1.351 lists 4 models; with neither it lists 12 for the same sign-in (seen as the Windows user, docs/v1.4.0/cu17b/step1-compare.log). Turning on its usage reports is the owner's choice, so fixedEnv is unchanged.

## Watch out
A short Claude list is not a sign-in problem: check fixedEnv first. Not done: no live run on the Windows service, and 12 models as SYSTEM was not tried. A newly typed Anthropic API-key model is saved with price 0, so its spending is not counted. No live id ends in [1m].
