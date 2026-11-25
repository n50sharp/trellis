---
title: trellisd serve must set policy.PackagedDir from --policy
author: Heng
date: 2026-11-25
branch: main
id: l-6c005777
scope: repo
status: active
src: agent
touches:
  - core/cmd/trellisd/main.go
  - core/cmd/trellisd/main_test.go
---

Decided: serve sets policy.PackagedDir = --policy dir (core/cmd/trellisd/main.go). Found by e2e009 F1_Rules: GET /mission/api/rules answered 500 'open policy/schema.cedarschema' because policy.Versions/OpenStore read version 0 from the default relative 'policy' dir (the comment on PackagedDir said trellisd sets it, nothing did). Unit tests passed because they set PackagedDir by hand. Test: TestServeSetsPackagedPolicyDir. Watch out: other CLI subcommands (policy check, restore) still use the default PackagedDir.
