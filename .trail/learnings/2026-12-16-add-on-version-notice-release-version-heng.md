---
title: "add-on version notice: release version only, older only, out of the model prompt"
author: Heng
date: 2026-12-16
branch: main
id: l-54283552
scope: repo
status: active
src: agent
touches:
  - "aux/packages/mission/src/browserext/service.ts#extUpdateMessage"
  - "aux/packages/mission/src/browserext/service.ts#versionOlder"
  - "aux/packages/mission/src/web/version.ts#resolveReleaseVersion"
  - aux/packages/mission/src/canvasstate/state.ts
  - aux/packages/aux-node/src/minion_pages.ts
  - aux/packages/aux-node/src/wire_ui_minion.ts
  - aux/packages/mission/src/assist/prompts.ts
  - aux/packages/mission/src/assist/assist.ts
  - aux/packages/mission/static/ext-update.mjs
---

Decided: the Kheira side of the add-on comparison is resolveReleaseVersion (aux/packages/mission/src/web/version.ts), the same function behind GET /mission/api/version, and extUpdateMessage (service.ts) now returns a line only when versionOlder(ext, cur) - equal and newer are silent. BrowserExtService reads the release version once at construction from the node's stateDir into private releaseVersion(); status().current_ext_version, the request() out-of-date error and extUpdateMessage callers all read that one value. canvasstate/state.ts awaits the same resolver for ext_current, aux-node/src/minion_pages.ts fills ext_current for /mission/api/minion/panes from it (cached), and aux-node/src/browser_ext.ts plus wire_ui_overlord.ts pass stateDir down so every reader sees the same release state. CURRENT_EXT_VERSION (service.ts L28) and its re-export in browserext/index.ts are deleted, not relocated. The notice is out of every model prompt: wire_ui_minion.ts ownerTurn run() passes withTaskContext(req.prompt, note) where note is only deps.taskContext(), and mission/src/assist/prompts.ts + assist.ts no longer carry PromptExtras.extUpdateNotice; the line still appears in chat/UI (ext-update.mjs page copy, side-panel status line, and the reply after a failed add-on step at wire_ui_minion.ts ~L883). Ruled out: a new constant or a new package export for the release version (@trellis/mission exports only '.', so service.ts and state.ts import ../web/version.ts relatively exactly as web/routes.ts does, and aux-node keeps ../../mission/src/web/version.ts because adding a @trellis/mission dependency would edit package.json); a fresh version-compare helper (Kheira already had versionOlder twice - service.ts and static/ext-update.mjs - and Hermes Agent/pi have no drop-in); keeping the notice in task context for the model (owner asked for UI only). Watch out: the two versionOlder copies must stay identical in behaviour (a missing/odd version is never 'older', so a session that never said hello shows no line); releaseVersion is '' until the first resolveReleaseVersion resolution finishes, so extUpdateMessage must keep returning null on an empty cur rather than compare against ''; the D63 constant-equals-manifest test is gone, so nothing now keeps browser-ext/static/manifest.json in step with the release version - the release stamp does; and wire_ui_minion.ts ownerWordsOf still strips an old 'Browser add-on update notice (' line from stored prompts for history compatibility, which is a reader to delete if the old sessions are ever dropped.
