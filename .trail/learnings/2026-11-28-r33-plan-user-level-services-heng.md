---
title: "R33 plan: user-level services"
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_d097e3a2
cost: { minutes: 2, tokens: 49817 }
id: l-d07b33d4
scope: repo
status: active
src: agent
---

Decided: recommend hybrid (user-level core+aux default, optional admin helper for agent accounts). Found: admin is only needed for account creation, launch-as-other-user (supervisor/launch_linux.go Credential, launch_windows.go Job Object) and SYSTEM ACL / DPAPI machine scope (vault_windows.go). Linux sandbox (bwrap/seccomp/Landlock) is not root-bound; Windows has none (sandbox_other.go). Watch out: docs/00-index.md is not tracked in the repo, the live index is in the mission docs dir; I added a minimal repo one and a mission line + copy 62-r33-user-level-services.md. Unverified: user namespaces disabled hosts, running core as non-admin.
