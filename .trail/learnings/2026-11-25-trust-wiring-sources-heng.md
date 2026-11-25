---
title: Trust wiring sources
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_bc46d1ca
cost: { minutes: 2, tokens: 58650 }
id: l-2b215912
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_trust_overlord.ts
---

missions.ts now passes skillsDirs (configDir/skills), memory (changes.memory) and a correlator runTurn adapter into wireTrustOverlord (reviewer: no SOP source/correlator on real path). wire_trust_overlord tick runs always so mode counts (open recs, pending approvals, sop acts 5m) are fed from the ledger even without a correlator. Watch out: skills dir guess is configDir/skills; runTurn uses mission_id 'trust'.
