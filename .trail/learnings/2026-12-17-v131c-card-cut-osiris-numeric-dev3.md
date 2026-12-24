---
title: "v131c card cut: the OSIRIS inner-pane test opens 127.0.0.1:3000, not localhost"
author: dev3
date: 2026-12-17
branch: main
id: l-131c0000
scope: repo
status: active
src: agent
touches:
  - scripts/regress-page-chat/inner_pane.py
  - scripts/regress-page-chat/run.sh
  - scripts/regress-page-chat/README.md
  - scripts/regress-page-chat/test_inner.sh
---

Card t_6c3e4755 (key v131c, lane t3-claude, tier simple, NOT the 1.3.1 batch). Cut by dev3 from Cheng's 17 Dec line: 'I am able to open app in the inner browser which you are able to. Is there something wrong with your test script'.

Decided (live evidence on effibit01, 1.3.1): scripts/regress-page-chat/inner_pane.py:23 had OSIRIS_URL = http://localhost:3000/. POST /mission/api/minion/open-app (inner_pane.py:96) answers 502 E_UNREACHABLE, 'missioner could not reach localhost:3000 (the name does not resolve on that machine)', twice; run.sh --inner then exits 2 and sends nothing. The same call with http://127.0.0.1:3000/ opens a pane whose title is the real OSIRIS page, and the node gets HTTP 200 on both names. A scratch copy with 127.0.0.1 (osiris-127) ran the 12 requests in the inner pane. So the card switches the inner-pane address to 127.0.0.1:3000 in inner_pane.py (OSIRIS_URL and every send/compare/log site), run.sh messages, README.md and test_inner.sh.

Watch out: on_osiris (inner_pane.py:66-69) accepts hostname 'localhost' OR '127.0.0.1' on port 3000, so it must stay that way - an existing owner browser_ext tab on localhost:3000 must still be treated as OSIRIS, and the run.sh preflight owner/RELOAD/stop rules (run.sh:33-49) stay untouched. The regression's owner-tab cases in test_inner.sh must stay green after the switch.

Ruled out: guessing WHY localhost does not resolve in Kheira's inner browser (no diagnosis, no aux-node change in this card); the card only changes the address and adds one README line that the inner pane must use the numeric address until that is diagnosed; adding this to merge131.list or the 1.3.1 release gate - it is test tooling.

Card source: kanban_create tool (board trellis-harness), body file in the cut task's workspace. Registered in ~/trellis-demo/.deploy/1.2.0/cards.txt as 't_6c3e4755 v131c'; subscribed to telegram <telegram group> thread 27249, notify+wake. Nothing was run on effibit01.
