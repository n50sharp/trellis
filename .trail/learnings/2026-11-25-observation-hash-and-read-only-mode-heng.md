---
title: Observation hash and read-only mode stamp
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_27fda639
cost: { minutes: 2, tokens: 42738 }
id: l-2d046144
scope: repo
status: active
src: agent
---

act.ts: screenshot pane_observed.frame_hash is now sha256 of res.screenshot.data (the bytes the agent saw), not before_hash. wait/screenshot append their first pane_action before the driver gate runs, so we probe driver.modeProbe to stamp mode/mode_rule first. Watch out: probe is a fake ActInfo (read-only).
