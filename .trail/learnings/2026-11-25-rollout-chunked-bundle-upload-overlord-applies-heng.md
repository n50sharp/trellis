---
title: "rollout: chunked bundle upload, overlord applies its own update locally"
author: Heng
date: 2026-11-25
branch: land-s14
id: l-44739114
scope: repo
status: active
src: agent
touches:
  - "aux/packages/mission/src/updates/rollout.ts#rollout"
---

decided: rollout (aux/packages/mission/src/updates/rollout.ts) uploads each bundle with blob.put in 2 MiB chunks (upload_id + final) because one blob.put takes 4 MiB at most; the overlord's own update is applied locally and last (it holds no work scope on itself, so no update.offer over the fleet bus), and still records update_offered / update_result like a minion. Found by e2e009 F5. ruled out: sending the overlord an offer; raising caps. watch out: fleet.send_object is capped at 64 MiB (fleetd MaxObjectBytes), and a real aux bundle with the pinned Node runtime is larger than that.
