---
title: "Talk's browser voice files ship inside the add-on zip, listed from the voice pins"
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_29d87e16
cost: { minutes: 8, tokens: 135748 }
id: l-4f28ecab
scope: repo
status: active
src: agent
touches:
  - aux/packages/browser-ext/scripts/build.mjs
  - aux/packages/browser-ext/static/manifest.json
  - scripts/fetch-voice.sh
  - aux/packages/aux-node/src/minion_pages.ts
  - aux/packages/aux-node/src/minion_pages.test.ts
  - aux/packages/browser-ext/src/build_voice.test.ts
  - scripts/fetch-voice.test.sh
  - scripts/test_release.py
  - aux/packages/mission/src/browserext/service.ts
  - aux/packages/mission/src/browserext/http.ts
---

Decided: the add-on may reach exactly /mission/api/voice and /mission/api/voice/status (minion_pages.ts isBrowserExtAllowedPath), behind the same v13e origin gate as its other paths. /mission/api/voice/assets/* stays closed to it: MV3 loads scripts only from the add-on's own files, so build.mjs copies the pins' web group from TRELLIS_VOICE_DIR into voice/ (file list read from mission/src/voice/assets.ts manifest, all files or no voice/ folder) and release.sh fetches them with TRELLIS_VOICE_GROUPS=web and dies if the zip has no voice/.
Ruled out: retyping the six file names in build.mjs (a pin bump would silently ship a stale list); importing assets.ts from browser-ext (cross-package relative import is refused by the accept gate), so build.mjs runs its manifest command like fetch-voice.sh does.
Watch out: a build without TRELLIS_VOICE_DIR succeeds on purpose, only release.sh requires voice/. release.sh without --no-aux now downloads the web pins into TRELLIS_RELEASE_CACHE/voice on a cold cache, including from scripts/test_release.py. BrowserExtService.isExtensionOriginAllowed allows ANY chrome-extension id while no pairing has a recorded ext_id, and the voice paths inherit that (the minion voice socket has no token).
Not done here: the side panel does not use any of this yet (no Talk UI, no mic permission; card v13s). talk-control.mjs comes from v13q; build.mjs copies it only when it exists. Loading the VAD/ONNX files in a real extension page under the new CSP has not been tried.
