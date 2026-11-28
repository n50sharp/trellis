---
title: "D16: open net.request for vision_analyze and keep vision in overlord-assist"
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_e1738725
id: l-4dc1dfad
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/agent_profiles.test.ts
  - aux/packages/aux-node/src/agent_profiles.ts
  - aux/packages/tools/src/vision.test.ts
  - core/internal/egress/egress.go
  - core/internal/egress/open_test.go
  - core/internal/policy/exec_ask.go
  - core/internal/policy/exec_ask_test.go
---

vision_analyze on an https URL was held at two points: (1) policy.decide via netPolicy hit default.cedar's Ask for unlisted hosts, so policy.ExecAsk in core/internal/policy/exec_ask.go now turns net.request Ask into Permit (prototype-net-open) while leaving Forbid, Hardline, and exec.run Ask (exec-owner-ok) untouched; (2) core/internal/egress/egress.go now permits X-Trellis-Purpose: tool (toolFetchAllowed) when not Forbidden, recording prototype_open in the ledger. On the aux side, aux/packages/aux-node/src/agent_profiles.ts adds 'vision' to ASSIST_TOOLSETS and ensureOverlordAgentProfiles' migrate() calls withToolset(next, 'vision') before restrictAssistToolsets so existing locked overlord-assist profiles on upgraded machines get vision back.
