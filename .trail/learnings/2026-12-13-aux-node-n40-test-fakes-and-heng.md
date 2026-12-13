---
title: aux-node N40 test fakes and source-text replacement
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_b913acd0
id: l-5c718561
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/testutil.ts
---

Decided: consolidated FakeCore / socket fake, FakeMissionsCore, fakeExt, and spawnMain into aux/packages/aux-node/src/testutil.ts so 19 test files import shared doubles instead of keeping local copies. Replaced the 6 source-text assertions (panes, wire_trust_minion, missions_watch_pictures, kheira_names, tail_wiring, fast_act) with live runtime/RPC/wiring behaviour checks. Ruled out: driving stamped mission panes through pane.sock pane.open (panes.ts startPaneSocket strips p.stamp; only MissionRunner via task.assign opens a stamped mission pane whose modeGate stamps pane_action with mode_advisor). Watch out: startFakeCore HTTP POST /live.publish handler matches live.publish; SerialPublisher.publish requires body_type in LivePublishHeader; assist /mission/api/assist requires to='machine:<node>' prefix; ryzen-test.sh tests committed HEAD only.
