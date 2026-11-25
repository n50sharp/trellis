---
title: "chunked blob.put, lazy release manager, core.hello aux_version"
author: Heng
date: 2026-11-25
branch: land-s14
id: l-2074bd9b
scope: repo
status: active
src: agent
touches:
  - core/internal/api/blob.go
  - "core/cmd/trellisd/ctl_stage.go#serveReleaseManager"
  - core/internal/api/tail.go
  - "core/internal/release/apply.go#Apply"
---

decided: blob.put (core/internal/api/blob.go) takes at most 4 MiB a call, so a bigger blob goes up as upload_id + final chunks and core stores the whole on the final one; schema/v1/core-api.json carries the two new fields. serve builds the release manager lazily from the system owner keys (serveReleaseManager in core/cmd/trellisd/ctl_stage.go), and release.Apply with no manager returns E_UNAVAILABLE instead of a nil panic. core.hello reports aux_version so the Machines page can see which aux a node runs. Found by e2e009 F5 (a real bundle cannot go through one 4 MiB blob.put; an overlord started without a manager could not apply). ruled out: raising the 4 MiB blob.put cap or the 64 MiB fleet.send_object cap. watch out: a bundle over the fleet.send_object cap still needs its own splitting, see the large-object learning if present.
