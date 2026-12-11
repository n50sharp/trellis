---
title: A network capture that failed to start never blocks the next exploring run on that tab
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_1b0e6ec5
cost: { minutes: 1, tokens: 1933 }
id: l-ee2f4777
scope: repo
status: active
src: agent
---

## Decided
Both ends fix it, because the add-on on a machine can be older than Kheira. Kheira side: openCapture's add-on branch (aux-node/src/wire_learn.ts) sends ext.stopNetCapture when ext.startNetCapture throws, not awaited, so the failure reply is not another 30 s late. This alone frees an old add-on. Add-on side: DebuggerTabDriver.startNetCapture (browser-ext/src/debugger_driver.ts) replaces a capture already on the tab instead of refusing: ApiLearn.start already refuses a second learn per pane (E_CONFLICT), so anything left there is an orphan. Watch me (startWatchMe) still refuses.
Cause: the start times out in browserext/service.ts request, so apilearn.ts gets no handle and its finally has nothing to stop, while the add-on finishes starting later.

## Tried and ruled out
Awaiting the stop in openCapture's catch: it can wait a whole second request time-out. Calling the normal stopNetCapture for the orphan inside the add-on: it sends Network.disable, which can land after the new capture's Network.enable; use stop(false).
Muting the old capture by checking netCaptures.get(tabId) === cap inside onCall: a normal stop removes the entry first and still has calls in flight to send, so replaced captures are marked in replacedCaptures instead.

## Watch out
The catch around cap.start() must delete only its own map entry, because an orphan's start can reject after it was replaced. A normal ExtNetCapture.stop (netcapture.ts) waits up to 2 s for bodies in flight before sending Network.disable, so any new path that stops without awaiting and starts again at once could switch the new capture's events off.
