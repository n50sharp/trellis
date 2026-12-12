---
title: "live and fleet subscribers are bounded: 64 streams, 5 s write deadline, small queues"
author: Heng
date: 2026-12-12
branch: sf/trellis-harness/t_12553c86
cost: { minutes: 6, tokens: 98657 }
id: l-a0030084
scope: repo
status: active
src: agent
touches:
  - core/internal/api/fleet.go
  - core/internal/api/live.go
  - core/internal/fleetd/ops.go
  - core/internal/live/service.go
  - core/internal/fleetd/ops_mem_test.go
  - core/internal/live/service_mem_test.go
---

Decided (v1.2.0 M3, R206): live.Service subscribers use a bounded queue plus a pump goroutine (subscriber.offer/pump in core/internal/live/service.go): live.frame keeps 8 and drops the OLDEST, every other kind keeps 64 and drops the NEWEST (a lease/input must not be lost to a later one); live.overlay/live.withheld are small state notices so they are NOT treated as frames. Subscribe refuses the 65th stream with E_UNAVAILABLE (MaxSubscribers=64, live and fleetd each). api/live.go encodeWithDeadline closes the takeover conn if one write blocks 5 s (StreamWriteDeadline); fleet.go reuses it. fleetd.Runtime.SubscribeCapped returns the cap error; Subscribe keeps its old signature (returns a closed channel when capped) because api.Fleet fakes in tests implement it, and api/fleet.go type-asserts SubscribeCapped. fleet out channel is 64, hand-off channel 16. Ruled out: SetWriteDeadline (takeoverConn in api/takeover.go wraps the Conn and hides it, and it is not ours to change); one shared-body copy per message is kept (Message.Body is shared by all subscribers, so 8 stalled subscribers pin ~9 frames, not 8x). Watch out: the three delivery sites in live/service.go (publishLocal, onNATSMsg, requestLocal) must all call sub.offer, requestLocal's 'delivered' relies on its result; unsub/Close now close the out channel asynchronously via the pump. Measure: mem line live_subs / fleet_subs and heap_inuse_mb.
