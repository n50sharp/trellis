---
title: "R113f: removed aux/spikes, core/spikes, and m1-embed fallback"
author: Heng
date: 2026-12-05
branch: sf/trellis-harness/t_0540bfc3
id: l-bc735a0f
scope: repo
status: active
src: agent
touches:
  - aux/packages/memory/src/model-files.test.ts
  - aux/pnpm-workspace.yaml
  - aux/pnpm-lock.yaml
  - aux/packages/memory/src/model-files.ts
---

Decided: removed aux/spikes (m1-embed, x1-pi-socket, x2-sqlite), core/spikes (w1-winfence, w2-selfreplace), spikes/x1-pi-socket from aux/pnpm-workspace.yaml and aux/pnpm-lock.yaml (via pnpm install --lockfile-only), and the m1-embed spikeDir fallback in findExistingModelDir (aux/packages/memory/src/model-files.ts), adding a unit test in aux/packages/memory/src/model-files.test.ts. Ruled out: left spikes/l1-footprint and spikes/r75-uia untouched because spikes/** is not in the card owns: list. Watch out: core Unix-socket tests fail with bind: invalid argument if TMPDIR exceeds the 108-byte sun_path limit (set TMPDIR=/tmp); kheira-accept tests committed HEAD.
