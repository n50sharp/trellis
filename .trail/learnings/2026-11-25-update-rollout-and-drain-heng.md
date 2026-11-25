---
title: update rollout and drain
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_373c0d03
cost: { minutes: 5, tokens: 85246 }
id: l-cec66c53
scope: repo
status: active
src: agent
---

rollout.feed(update_result) is how replicated results reach createRollout (no event subscription in its opts); T182 must call it for every update_result it sees. Updater uses intake.cancelRunning (added to TaskRunner) after drain_s; core offers keep stateFile and resume() judges versions from fleet.status health info. Node arch falls back to amd64 when the registry lacks it.
