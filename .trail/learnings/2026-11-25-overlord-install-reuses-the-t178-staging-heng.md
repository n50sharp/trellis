---
title: Overlord install reuses the T178 staging block
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_31ffcae8
cost: { minutes: 1, tokens: 40025 }
id: l-d00029e7
scope: repo
status: active
replaces: l-aef86e52
src: agent
---

Decided: install.ps1 -Overlord does NOT stage aux itself. It goes through the shared T178 block (aux-windows-amd64.tar + .sig.json + owner-keys.json checked against SHA256SUMS, ctl stage <tar> <sig> --activate --state-dir --owner-keys) which runs BEFORE Start-Service, because ctl stage needs the ledger lock. Ruled out: a second staging loop after Start-Service (fails while serve holds the ledger; no --activate). Supersedes the older --bundle/--sig note and the ctl-stage-call-shape note. Watch out: test_install_overlord.py asserts one 'Invoke-Trellisd ctl stage' site before Start-Service.
