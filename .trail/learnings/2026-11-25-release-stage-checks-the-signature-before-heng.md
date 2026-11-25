---
title: release.Stage checks the signature before the probation conflict
author: Heng
date: 2026-11-25
branch: land-s14
id: l-e028da19
scope: repo
status: active
src: agent
touches:
  - "core/internal/release/release.go#Stage"
---

decided: Manager.Stage (core/internal/release/release.go) verifies the artifact signature and manifest first and only then refuses with E_CONFLICT 'cannot stage while probation is active'. Found in e2e009 F5: after a rollout the slot is in probation for 10 minutes, so an offer signed by a foreign key was told 'probation' instead of the signature error. ruled out: waiting out the 10 minute probation in the test, or a shorter probation just for the rig. watch out: keep the cheap trust checks ahead of any state-dependent refusal; release_test.go covers the order.
