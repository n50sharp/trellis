---
title: D87 minion rejoins by itself; core starts local side when not joined; aux says hello again
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_13686d9e
cost: { minutes: 22, tokens: 160810 }
id: l-39584fba
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/main.ts
  - aux/packages/aux-node/src/node.ts
  - aux/packages/aux-node/src/node_reconnect.test.ts
---

Decided: (1) tailnet.TSNetNode keeps the auth key it logged in with as <state>/tailnet/rejoin.key (0600, never logged; LogRing redacts) and NewTSNet falls back to it when the pending authkey file is gone, so an ephemeral node the tailnet dropped logs in again (tsnet only uses the key when it must log in). (2) fleetd minion tailnet node sits behind swapNode (rejoin.go); Runtime.Start no longer fails when the tailnet start times out (TailnetWait, 15 s): state becomes not-connected (Status.NotConnected + Degraded 'overlord'), minionLoop keeps rejoining, and removeAuthKey runs only after a successful join (otherwise the only copy of the key would be deleted). (3) minionLoop redials with doubling waits (redialWait, cap RetryEvery*8 / 30 s) and rebuilds the tailnet node after RejoinAfter failed sessions in a row, at most every RejoinEvery (close old node first: two nodes must not share one state dir). (4) aux-node node.ts: helloDone reset on any failure so a restarted core gets core.hello again; every call has a hard deadline (withDeadline); main.ts onFatal force-exits after 1.5 s if closeAuxApi hangs on the dead pipe. Ruled out: making the overlord role also degrade (it blocks in Start as before; tests of that hang, so no test); a single-use authkey cannot be reused - the kept key only helps when the key is reusable, otherwise the core reports not-connected and the owner must issue a new key. Watch out: reNode.Close sets the fake node offline, so tests must close the old node before starting the new one; overlord role path in Runtime.Start is unchanged; trellisd (cmd/) was not touched, so READY now comes without the tailnet.
