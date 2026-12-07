---
title: "R152b: the one explore card covers the app's own public data; hosts remembered per app"
author: Heng
date: 2026-12-07
branch: v1012-r152
id: l-64da9d9d
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/explore_hosts.ts
  - aux/packages/aux-node/src/wire_learn.ts
---

Decided: the per-host 'Allow reading public data from <host> while exploring' card (old approveHostFor in aux-node/src/wire_learn.ts) is gone for public reads. Only the page's own fetch/xhr GET/HEAD JSON to another site ever reaches the approver (pane/src/driver/netcapture.ts approveHost; Kheira's own calls never), so exploreApprovalText now says the explore card also covers 'the public data the app itself loads from other sites', and createHostApprover (aux-node/src/explore_hosts.ts) allows such a read with no card, remembers the host per app origin (<state>/learn-hosts/<sha256(origin)>.json via addHostMemory) and still feeds the run's allowed-origins list (approvedOriginsByPane -> onApprovedOrigin -> synthesizeOps approvedOrigins), so capture masking, the egress allow-list and the learn_api_capture ledger counts are unchanged. A card is still asked for a host that is not a public address (isPublicHost: loopback, private/CGNAT/link-local ranges, IPv6 local, single-word and .local/.internal names; the owner's yes is remembered) and for any non-GET/HEAD method (never remembered, never an allowed read origin). Ruled out: new ledger kinds for the allowed hosts (core/internal/events knows only learn_api_started/capture/stopped); asking one card for the whole list up front (the hosts are not known before the page loads them). Watch out: NetCapture drops cross-site non-GET calls before the approver, so the write branch is defence in depth; if netcapture ever lets a cross-site write through, it must still go through createHostApprover. isPublicHost is a name/address check only, it does not resolve DNS: a public name that resolves to a private address is not caught here.
