---
title: Team page reuses setup.mjs fetch helpers and dynamically imports assist-panel.mjs
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_36b798ee
id: l-7c2ca63f
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/setup.mjs
---

Exported readJsonSafe, fetchSetupInfo, postAuthKey, postInstallLine, postApproveNode, and copyText from aux/packages/mission/static/setup.mjs so team.mjs reuses them without duplicating /ops/setup/* calls. team.mjs dynamically imports ./assist-panel.mjs (with opts.mountAssist override) so wave-15.1 parallel static tests pass before T205 merges.
