---
title: harness node RPC must drain stdout before exit
author: Heng
date: 2026-11-25
branch: main
id: l-26e06268
scope: repo
status: active
src: agent
touches:
  - core/e2e/e2e008/harness_test.go
  - core/e2e/e2e009/harness_test.go
---

Watch out: the e2e008/e2e009 callBoxRPC node script used process.stdout.write(big) then process.exit(0). On a pipe large writes are async, so pages over ~64 KiB were cut and ledger.read failed with 'unexpected end of JSON input' once the ledger grew (S05 expiry step). Write with a callback and exit inside it.
