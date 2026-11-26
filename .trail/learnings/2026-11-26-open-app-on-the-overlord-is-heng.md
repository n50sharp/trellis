---
title: Open app on the overlord is a stop-gap 400; the picker still lists it
author: Heng
date: 2026-11-26
branch: main
id: l-3bce8d90
scope: repo
status: active
replaces: l-dcfd566f
src: agent
touches:
  - aux/packages/mission/src/openapp/service.ts
---

decided: the service answers 400 E_BAD_REQUEST (Opening apps on the main machine is coming soon; pick the Linux minion for now) for the node flagged overlord by wire_ui_overlord.ts machine() (fleet.status top-level node_id, else core.hello); the picker (static/open-app.mjs) keeps listing the overlord because a later card makes the main machine open canvas apps, so the stop-gap lives only in the service. ruled out: filtering role overlord out of the picker (owner wants it kept). watch out: fleet.status nodes[] never lists the overlord, so without the flag the service answered 404 not in this fleet.
