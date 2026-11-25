---
title: stale refs after a page change are by design
author: Heng
date: 2026-11-25
branch: main
id: l-d1f526be
scope: repo
status: active
src: agent
---

Decided: after any page change (e.g. an approved Delete), refs from an earlier pane_snapshot fail with stale_ref (act.ts, since the S03 before_hash fix). Tests and agents take a fresh pane_snapshot before the next click (e2e008 scenarios_5_8_test.go s05-pay/s05-expire use extractLastSnapshotRef). Ruled out: relaxing stale_ref detection.
