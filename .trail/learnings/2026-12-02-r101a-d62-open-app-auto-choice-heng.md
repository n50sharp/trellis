---
title: "R101a D62 Open app auto choice: real browser when the add-on is paired; no screen-copy picture"
author: Heng
date: 2026-12-02
branch: sf/trellis-harness/t_c5c8c67b
cost: { minutes: 12, tokens: 205789 }
id: l-5fab9da9
scope: repo
status: active
src: agent
touches:
  - aux/packages/pane/src/desktop/helper.test.ts
  - aux/packages/pane/src/desktop/helper/uia-helper.ps1
  - aux/packages/aux-node/src/browser_ext.test.ts
  - aux/packages/aux-node/src/browser_ext.ts
  - aux/packages/mission/src/openapp/minion.test.ts
  - aux/packages/mission/src/openapp/minion.ts
  - aux/packages/mission/src/openapp/service.test.ts
  - aux/packages/mission/src/openapp/service.ts
  - aux/packages/mission/src/browserext/browserext.test.ts
  - aux/packages/mission/src/browserext/service.ts
---

Decided: real_browser is three-way (openapp/auto.ts browserMode): true = real browser (no fallback, errors as in R99), false = Trellis's own browser, absent = auto. Auto reads BrowserExtService.isPaired() (new, mission/browserext/service.ts): true while any pairing session has not expired, connected or not. The pairing is held only in memory, so a node restart or the 12 h limit (SESSION_TTL_MS) makes auto say 'not set up' again; there is no other store. Overlord (openapp/service.ts open()): paired -> openLocalTab/nodeBrowserExt().openTab; never paired -> Trellis browser at once with note 'The Trellis browser add-on is not set up on <machine>, so this opened in Trellis's own browser.'; paired but openTab throws (not E_BAD_REQUEST) -> same fallback with '...did not answer on <machine>...'. Minion (openapp/minion.ts) does the same itself and answers opened_in plus note in open_app_result; the overlord passes them through and sends no real_browser for auto (false when unticked). pane_opened events carry opened_in. Browser command lines: auto.ts browserLineUrl takes msedge/chrome/brave/firefox by file name (any path, quoted or not) with exactly one http(s) address (--app=URL or bare); that is then a web address (the owner typing the line counts as the allow, no host allow step, no permit added); no address, two addresses, file:// or .html, other programs start as programs as before. Agent side: there is no separate agent open-app tool; the agent's pane_open goes through browserExt.panes(base).open (aux-node/browser_ext.ts), which now follows the same auto rule for http(s) addresses (paired -> real tab, first snapshot via the add-on, canvas slot set; else base.open with the note put in front of the snapshot text); no new argument. D62: uia-helper.ps1 Shot no longer has CopyFromScreen; when PrintWindow fails it throws uia_failed 'this window cannot be pictured'; helper.test.ts asserts the whole script has no screen-copy call. NOT run on real Windows: only the fake helper stand-in and the pwsh parse check ran here. Ruled out: a blank-page detector for Edge (the card only drops the fallback; real fix is Windows Graphics Capture, later); a new agent tool argument. Watch out: a machine with no browser extension service at all (nodeBrowserExt() null, only a node without [pane]) answers exactly as before (no opened_in, no note), because aux-node wire_ui_*.test.ts deepEqual the old answer and are not ours to edit; an older minion that sends no opened_in is read from its source (browser_ext -> real_browser) else left out. The minion's own local page route (aux-node/minion_pages.ts /mission/api/minion/open-app) still only knows real_browser true; it was not in this card's files, so auto is not applied there (card R101b / follow-up). Fleet timeout: wire_ui_overlord openAppTimeoutMs is 30 s but openTab waits up to 45 s for a cold browser, so a paired-but-closed browser on a minion can time out at the overlord before the minion's fallback answer arrives.
