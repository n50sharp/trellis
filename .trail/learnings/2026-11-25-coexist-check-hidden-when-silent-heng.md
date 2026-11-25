---
title: coexist check hidden when silent
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_0cc4d2a9
cost: { minutes: 7, tokens: 55488 }
id: l-d05a1d66
scope: repo
status: active
src: agent
---

checkCoexist(coreConfig) keeps the stub signature in doctor_coexist.go; it is shown in doctor JSON only when coexist.json exists or something fails, because doctor_checks_test/doctor_test pin exactly 3 checks. Identifier audit compares the last path element of constants (accounts.OSUserPrefix, fleetd.Hostname, dirs, tags). Unit state is faked via the coexistUnitActive var; Windows uses sc query.
