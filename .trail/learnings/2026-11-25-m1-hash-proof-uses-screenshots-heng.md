---
title: M1 hash proof uses screenshots
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_40cae049
cost: { minutes: 1, tokens: 38257 }
id: l-441dce0d
scope: repo
status: active
src: agent
---

pane_snapshot observations carry no frame_hash (pane.ts observed('snapshot', undefined)); only a screenshot pane_act does (act.ts). M1 script in trust_modes_test.go trustScript.reply now screenshots before and after the drafted click and compares the two frame_hash values. An act under a human lease is refused before any pane_action is written, so M3 relies on lease_change, not an act count.
