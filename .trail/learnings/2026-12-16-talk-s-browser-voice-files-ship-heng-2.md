---
title: "Talk's browser voice files ship inside the add-on zip; the Talk modules are copied only when present"
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_29d87e16
cost: { minutes: 3, tokens: 5967 }
id: l-18894493
scope: repo
status: active
replaces: l-4f28ecab
src: agent
touches:
  - scripts/test_release.py
---

## Decided
The add-on may reach exactly /mission/api/voice and /mission/api/voice/status (minion_pages.ts isBrowserExtAllowedPath), behind the same v13e origin gate as its other paths. /mission/api/voice/assets/* stays closed to it: MV3 loads scripts only from the add-on's own files, so build.mjs copies the pins' web group from TRELLIS_VOICE_DIR into voice/ (file list read from the manifest command of mission/src/voice/assets.ts; all files or no voice/ folder). release.sh fetches them with TRELLIS_VOICE_GROUPS=web and dies if the zip has no voice/.
## Tried and ruled out
Retyping the six file names in build.mjs (a pin bump would ship a stale list). Importing assets.ts from browser-ext (the accept gate refuses cross-package relative imports). Copying voice*.mjs unconditionally: sidepanel.test.ts, sidepanel_review.test.ts and sidepanel_status.test.ts build from a temp mission/static with a hardcoded file list and failed with ENOENT, so build.mjs copies voice.mjs, voice-player.mjs, voice-echo.mjs and talk-control.mjs only when present; build_voice.test.ts checks a real build has them.
## Watch out
A build without TRELLIS_VOICE_DIR succeeds on purpose; only release.sh requires voice/. release.sh without --no-aux downloads the web pins into TRELLIS_RELEASE_CACHE/voice on a cold cache, including from scripts/test_release.py. BrowserExtService.isExtensionOriginAllowed allows ANY chrome-extension id while no pairing has a recorded ext_id, and the voice paths inherit that (the minion voice socket has no token).
Not done here: the side panel does not use any of this yet (no Talk UI, no mic permission; card v13s). talk-control.mjs comes from v13q. Loading the VAD/ONNX files in a real extension page under the new CSP has not been tried.
