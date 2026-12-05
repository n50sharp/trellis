---
title: Exploring score connects to a real browser on Ryzen
author: Heng
date: 2026-12-05
branch: sf/trellis-harness/t_16757f04
cost: { minutes: 3, tokens: 77554 }
id: l-2e67194a
scope: repo
status: active
src: agent
touches:
  - bench/explore-score/test/connect.test.mjs
  - bench/explore-score/run-explore.mjs
  - bench/explore-score/explore-lib.mjs
  - bench/explore-score/run-on-ryzen.sh
  - bench/explore-score/remote-run.sh
  - bench/explore-score/test/explore-lib.test.mjs
  - aux/packages/pane/src/driver/cdp.ts
---

Decided: run-explore.mjs gets --connect http://HOST:PORT (explore-lib.mjs resolveBrowserWs, wsCdpStream, untilAnswers). The product's own CdpClient is NUL-framed over a pipe, so wsCdpStream wraps a WebSocket as a Duplex that adds/strips the NUL; no product code or dependency changed. resolveBrowserWs keeps the host:port we reached the browser at, not the name /json/version gives (WSL reaches Windows Chrome under another address). With --connect only our own tab is closed (Target.closeTarget), never the browser. A wrong address fails first, before aux loads. remote-run.sh starts a separate Windows Chrome (own temp profile, port 9339), tries 127.0.0.1 then the WSL gateway, falls back to the WSL headless browser, and stops only the Chrome whose command line holds explore-score-<sha>. The first page read now retries via untilAnswers (6 x 5 s). Ruled out: WSL GPU (/dev/dxg) and shrinking the window, since the Windows Chrome is the cheaper first try. Watch out: the Windows-Chrome path in remote-run.sh and a real baseline result were NOT run in this card (the card said no ryzen connection), so results/*.json does not exist yet and the card accept (ls results/*.json) fails until run-on-ryzen.sh --minutes 15 --save is run. Chrome may refuse a gateway-address connection (it binds 127.0.0.1 only); if so use mirrored networking or a portproxy.
