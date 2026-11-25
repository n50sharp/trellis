---
title: update rollout and drain
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_373c0d03
cost: { minutes: 1, tokens: 40755 }
id: l-3fa7097a
scope: repo
status: active
replaces: l-cec66c53
src: agent
---

rollout.feed(update_result) is how replicated results reach createRollout; T182 must call it for every update_result. Updater uses intake.cancelRunning after drain_s; core offers keep stateFile and resume() judges versions from core.hello core_version (a minion's fleet.status has no versions). rollout nodeList() adds the overlord itself from core.hello (node_id, core_version, process os/arch) at the END of the list, because an overlord's registry never contains itself; arch falls back to the only arch released for the os, then amd64. Tests must not inject self into fake fleet.status nodes.
