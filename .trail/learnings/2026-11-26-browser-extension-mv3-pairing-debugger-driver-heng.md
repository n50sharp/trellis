---
title: "Browser extension MV3 pairing, debugger driver, and frozen-lockfile build"
author: Heng
date: 2026-11-26
branch: sf/trellis-harness/t_f855a8c5
id: l-8d9ff6e7
scope: repo
status: active
src: agent
touches:
  - scripts/release.sh
---

Built @trellis/browser-ext with zero npm dependencies so pnpm install --frozen-lockfile succeeds without modifying aux/pnpm-lock.yaml. Chrome MV3 manifest uses optional_host_permissions (no broad host_permissions, no cookies/history) and requests host access only for the paired node origin. DebuggerTabDriver (src/debugger_driver.ts) checks the 2fps screencast throttle before awaiting Page.screencastFrameAck so back-to-back frames cannot race past the throttle. scripts/build.mjs strips TypeScript types via Node 26 stripTypeScriptTypes and packages dist/trellis-browser-ext/ and dist/trellis-browser-ext.zip; scripts/release.sh copies the zip to get/trellis-browser-ext.zip.
