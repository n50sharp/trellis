---
title: e2e009 wire shapes
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_d6b9a978
cost: { minutes: 1, tokens: 37290 }
id: l-2ad885b9
scope: repo
status: active
src: agent
---

Policy version is a JSON string on the wire (rules api, publish answer, rollback_of): fleet_tail_test.go decodes it with verNum and sends rollback_of as a string. Trace span names carry a suffix ('chat <model>', 'execute_tool <tool>'), so countSpans matches name or name+' '. Rollout done is asserted on aux_version == target, not on_target (core version never changes in the staged release; overlord aux restart drops the in-memory target).
