---
title: R200 F5b 250ms partial reply polling in assist-panel
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_a3492704
id: l-18c2eb6d
scope: repo
status: active
src: agent
---

Decided: poll GET /mission/api/assist/partial every 250 ms (PARTIAL_POLL_MS) via a dedicated setTimeout loop in assist-panel.mjs whenever waiting || remoteWorking and talking to an assist target; render the growing say text in .assist-msg-partial directly after .assist-thinking in draw(), styled with dashed ember border in assist-panel.css. Ruled out: subscribing partial polling to opts.feed (live-feed.mjs ticks at 1000 ms, too slow for 250 ms streaming) and editing chat-cards.mjs (not owned by this card). Watch out: track partialEpoch and partialInFlightEpoch so /stop, newChat(), openChat(), setScreen(), and queued-turn settle() ignore stale in-flight partial responses without blocking the next epoch, and default partialPollMs to 0 when pollMs === 0 so existing pollMs: 0 unit tests do not leak timers.
