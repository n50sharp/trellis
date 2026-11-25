---
title: "e2e009 F1-F6 live-rig fixes: what the tests got wrong, not the product"
author: Heng
date: 2026-11-25
branch: land-s14
id: l-fffd8619
scope: repo
status: active
src: agent
touches:
  - core/e2e/e2e009/fleet_tail_test.go
  - core/e2e/e2e009/rig_test.go
---

decided: F1 proves the denial from the E_POLICY_FORBID the tool returned (policy.decide is not ledgered as a deny row); the Rules draft is built on top of the current rules plus the minions' permits, or the push would lock the fleet out; F2 sends rollback_of alone; F5 puts the owner keys on every node, uses a tiny foreign-signed artifact (a real bundle does not fit one lxc exec argument) and a failed subtest does not wait out the 15 minute rollout POST; S2 waits 30 s. ruled out: waiting out the 10 minute probation for the foreign-key case (fixed in release.Stage instead). watch out: the rig takes the installer exit 8 (quarantined join) as success and reads the node id from the Team page when the UI flow is on.
