---
title: "R1 release bundle strip: onnxruntime, types, maps, unused src"
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_1dd663fd
id: l-2c6c05bb
scope: repo
status: active
src: agent
touches:
  - scripts/release.sh
  - scripts/test_release.py
---

Decided: added strip_aux_node_modules in scripts/release.sh (also exposed via --strip-aux-bundle for unit testing in scripts/test_release.py). Strips other-OS onnxruntime-node/bin/napi-v6/<other>, *.d.ts/*.d.mts/*.d.cts/*.map, and node_modules/*/src or */*/src where package.json main/exports point outside src (e.g. openai), while preserving LICENSE/THIRD_PARTY_NOTICES and node_modules/@trellis. Watch out: find -delete implies -depth which disables -prune, so use -exec rm -f {} + instead.
