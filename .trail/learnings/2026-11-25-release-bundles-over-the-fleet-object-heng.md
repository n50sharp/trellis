---
title: release bundles over the fleet object cap travel in parts
author: Heng
date: 2026-11-25
branch: e2e-large
id: l-cba0a3c4
scope: repo
status: active
src: agent
touches:
  - "core/internal/release/apply.go#readTarget"
  - "aux/packages/mission/src/updates/rollout.ts#rollout"
  - aux/packages/fleet/src/minion/update.ts
---

decided: fleet.send_object stays capped at 64 MiB (fleetd MaxObjectBytes). A target bigger than the part size (rollout partBytes, default 16 MiB) is uploaded to the overlord's blob store as parts, each part sent to the minion as its own object, and the update.offer target carries ref (hash of the whole, computed while reading the file) plus parts[]. The minion's update.ts passes parts to release.apply; release.readTarget joins them in order and refuses unless sha256 of the join equals ref, before anything is staged. The overlord's own apply keeps one whole blob (chunked blob.put). Rollout caches uploads per file for one rollout. ruled out: raising the cap, a new blob.assemble RPC (no schema or permission surface needed, readTarget already reads the whole artifact into memory). watch out: a real aux bundle carries the Node runtime and is far past 64 MiB, so this is the normal path for releases, not an edge case; the 16 MiB default must stay under any fleet max_object_mb an operator sets (1 to 1024).
