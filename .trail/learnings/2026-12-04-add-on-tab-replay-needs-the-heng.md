---
title: "Add-on tab replay needs the page's elements, asked for only by a replay"
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_c205178c
cost: { minutes: 17, tokens: 139382 }
id: l-bfe31f26
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_learn_skilltest_ext.test.ts
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/mission/src/learn/service.ts
  - aux/packages/mission/src/learn/replay.ts
  - aux/packages/mission/src/browserext/service.ts
  - aux/packages/browser-ext/src/snapshot.ts
  - aux/packages/mission/src/learn/types.ts
  - aux/packages/aux-node/src/wire_learn.test.ts
  - aux/packages/aux-node/src/wire_learn_skilltest.test.ts
  - aux/packages/mission/src/learn/recorder.ts
---

Decided: the ext-aware LearnPanePort.view (aux-node/src/wire_learn.ts) now reads the add-on's snapshot text into named elements (extPaneRefs: '[e1] button "Name" (checked)' lines under 'Interactive elements:') so replaySkill and the D96 test run find their targets on an x-* tab. A replay asks with view(paneId, { refs: true }) (mission/src/learn/replay.ts, types.ts LearnPanePort.view got the optional second argument); recording and service.start do not, so they do not wait on a page read. Ruled out: always reading the snapshot in view: BrowserExtService.snapshot sends a request over the add-on socket and waits, so r79_ext_learn.test.ts (fake socket that never answers) hung in startRec. Ruled out: a separate port only for verify: the owner's HTTP replay (learn/http.ts -> service.replay) hits the same empty-list bug. Watch out: before this, every skill saved on an add-on tab (Watch/Learn or exploring) was written 'not working yet: Step 1 ... not found' although it worked; wire_learn_skilltest_ext.test.ts covers it. A new LearnPanePort that gets elements only on request must honour refs:true.
Decided: static/learn.mjs renderList adds a .learn-test span per skill with the server's test_words (working / not working yet: reason / untested: may change data), falling back to 'untested' when an older server sends none; the row keeps .learn-meta (step count) unchanged. Test in static/learn.test.mjs (bridged by src/ui/r84.static.test.ts). Also added in wire_learn_skilltest_ext.test.ts: a test through the real BrowserExtService with a socket that answers snapshot/act/learn_rec requests, so the add-on tab path (extPaneRefs via view(paneId,{refs:true})) is covered end to end. Watch out: the agent's pane_snapshot fences page text (fenceUntrustedPageText) but the learn view reads the raw service.snapshot text, which is what extPaneRefs expects; do not feed it the fenced text.
