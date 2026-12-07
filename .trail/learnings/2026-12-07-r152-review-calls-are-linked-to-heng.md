---
title: "R152 review: calls are linked to their step from the whole timeline; a name is looked up before it is allowed without a card"
author: Heng
date: 2026-12-07
branch: v1012-r152
id: l-3b3224b2
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/learn/apilearn.ts
  - aux/packages/aux-node/src/explore_hosts.ts
  - aux/packages/aux-node/src/wire_learn.ts
---

Decided: ApiLearnService (mission/src/learn/apilearn.ts) linked a call to a step at onCall time using only the steps ALREADY recorded. The explore step is recorded after its act returns (+150 ms download wait + a snapshot) with at = the act's START, and the page sends its request DURING the click, so a call arrived before its own step existed and got no link or the previous click's, and firstLinkByEndpoint then cached that wrong link for every later poll. Until R152b a cross-site feed was held by the per-host card, which hid it; same-origin calls always had it. Now linkCall (shared) gives the first guess in onCall, and relink() rebuilds links and firstLinkByEndpoint from the whole timeline (calls in time order, step = last one started at or before the call) in snapshot() and in endLive before the capture and the ops are made. Ruled out: deferring onCall linking until the act lands (needs an in-flight-act signal from wire_learn into the learn service). Test fakes must send the request inside the click (wire_learn_readops.test.ts), never after the step is recorded: that hides this race. Also: explore_hosts.ts isPublicHost treats home.arpa / in-addr.arpa / ip6.arpa as private, and createHostApprover now takes resolve (lookupAddresses = dns.lookup all addresses): a public-looking name is allowed without a card only when every address is public; a private/loopback/link-local address or a failed lookup asks a card (grafana.corp.example.com, 192.168.1.10.nip.io). A remembered host is not looked up again. Watch out: tests must call setHostResolver (explore_hosts.ts) or they depend on real DNS; the lookup is a name check at approval time, not a pin, so DNS rebinding after it is not covered (the kept op's egress guard still is not an RFC1918 guard).
