---
title: release.sh aux bundle must be stageable and runnable
author: Heng
date: 2026-11-26
branch: demo-build
id: l-62c428c0
scope: repo
status: active
src: agent
touches:
  - scripts/release.sh
---

decided: scripts/release.sh builds the aux bundle with pnpm install --prod --config.node-linker=hoisted (no .pnpm symlink farm), turns the remaining @trellis workspace links into copies, runs scripts/release-strip-workspace.cjs on every node_modules/@trellis/* copy (strip TS types to .js, as core/e2e/e2e009 stripSDKTypes does), deletes empty dirs, and tars with --hard-dereference. Found staging the real signed bundle on ryzen: trellisd ctl stage (verifyBundleTree / untarBundle) refuses symlinks and skips hard links (pnpm store hardlinks become empty dirs: 'unexpected empty directory'), and Node 26 refuses to strip types for .ts under node_modules (ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING). watch out: the manifest is built after these steps; any new step that adds links, empty dirs or .ts under node_modules breaks ctl stage or aux start. The demo ryzen slot a was hand-staged with version 9.0.0, which blocks any real release version (E_STALE_EPOCH not greater).
