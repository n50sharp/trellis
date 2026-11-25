---
title: e2e harness aux package list must track aux-node imports
author: Heng
date: 2026-11-25
branch: main
id: l-9a105d87
scope: repo
status: active
src: agent
touches:
  - core/e2e/e2e008/harness_test.go
  - core/e2e/e2e008/unit_test.go
  - core/e2e/e2e009/harness_test.go
---

Watch out: core/e2e/e2e008 and e2e009 harness_test.go stage aux into the LXD nodes from a fixed package list (plus a node_modules/@trellis link list). When aux-node starts importing a new workspace package (sprint 12 wave 0 added skills, memory, context via wire_*.ts), add it to both lists or aux dies at start with ERR_MODULE_NOT_FOUND and every scenario fails as 'aux.v1 socket ready' timeout.
