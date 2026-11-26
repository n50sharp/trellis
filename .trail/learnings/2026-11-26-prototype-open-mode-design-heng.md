---
title: Prototype open mode design
author: Heng
date: 2026-11-26
branch: sf/trellis-harness/t_281b2e99
cost: { minutes: 7, tokens: 139286 }
id: l-bd641fba
scope: repo
status: active
src: agent
---

Decided: core.toml [prototype] open=true and [egress] upstream_proxy (parsed in core/cmd/trellisd/prototype.go, not egress.toml, since egress.toml is profile tables). egress.Prototype is carried by Handler.Proto and copied into TunnelAudit.Proto, because browser panes go through egress.Tunnel, not Handler.serve. Open decisions are Permit with policy id prototype_open and are written via recordDecision (open.go) using Recorder.PolicyDecision directly, because RecordDecision samples permits and open mode must not hide any. Loopback/private dials are allowed only in open mode (refusedIP(addr, open), DefaultClientWith); cloud metadata (169.254.0.0/16, fd00:ec2::/32, 100.100.100.200, metadata hostnames), link-local, unspecified and multicast stay refused in every mode. Open app: OpenAppDeps.prototypeOpen (aux-node wire default env TRELLIS_PROTOTYPE_OPEN=1) skips the allow check and adds no permit; GET open-app answers {open:true} so open-app.mjs hides the allow box. Ruled out: a core/internal/config package (none exists; card owns the path but a mini-parser beside parsePaneConfig matches the repo). Watch out: with upstream_proxy set the tunnel does not resolve hostnames locally, so the resolved-address metadata check is skipped for names (the proxy resolves); literal metadata IPs are still refused. The proxy address bypasses the guard on purpose, but the handler client's guard still applies to it unless open. The orchestrator must set both core.toml open=true and the aux env flag. docs/prototype-open-mode.md describes it.
