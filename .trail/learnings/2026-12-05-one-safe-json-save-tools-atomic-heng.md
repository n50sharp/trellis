---
title: One safe JSON save (tools/atomic_file.ts); flow-nav and scheduler uuid left for lack of ownership
author: Heng
date: 2026-12-05
branch: sf/trellis-harness/t_9f1a75e5
cost: { minutes: 17, tokens: 164039 }
id: l-03cf44cd
scope: repo
status: active
src: agent
touches:
  - aux/packages/fleet/src/minion/intake.ts
  - aux/packages/fleet/src/minion/update.test.ts
  - aux/packages/fleet/src/minion/update.ts
  - aux/packages/mission/src/browserext/pairing_store.ts
  - aux/packages/mission/src/canvasstate/state.ts
  - aux/packages/mission/src/chat/work.ts
  - aux/packages/mission/src/learn/seed.ts
  - aux/packages/mission/src/learn/vocab.ts
  - aux/packages/mission/src/minionui/ui.ts
---

Decided: one shared save lives in aux/packages/tools/src/atomic_file.ts (atomicWriteFile/Sync, atomicWriteJson/Sync): random temp name in the same folder, fsync, rename; keeps the old file's mode unless mode is given. No package is reachable from all five packages without a new dependency (tools/fleet/skills only depend on aux-sdk), so mission/fleet/skills import it by relative path, which this repo already does (mission -> agent-runtime, aux-node). Converted: tools files.ts, skills common.ts, mission team.json, canvas state, learn seed/vocab, rules draft, pairing store, open-app permits (was written in place), chat-work.json (was in place), minionui/welcome/isolation files, fleet update.ts offer file (was in place). Old sync copies named the temp file file.tmp-<pid>-<Date.now()> or file.tmp, so two saves in the same millisecond/process shared one temp file; random names fix that. chat-work.json (F9): ChatWork.#save chains on #saving so two saves never overlap. fleet minion/uuidv7.ts deleted, intake.ts uses generateUuidV7 from @trellis/aux-sdk (fleet/queue/api.ts already did). F10: wire_learn.ts setCapped (LRU, EXT_TITLES_CAP 200, ENDED_CAP 100) on extPageTitles/ended/endedPane, forgetClosedTitles drops titles of closed add-on tabs. Ruled out / not done: handover.ts:274 (HandoverTimer was already deleted by rmserver, nothing left to write); aux-node/skills_home.ts:232 and aux-node/cron.ts:386 and scheduler/src/uuidv7.ts are outside owns:, so left; flow-nav not merged because aux-node/src/minion_pages.ts (MINION_UI_FILES) serves mission/src/minionui/flow-nav.mjs under the shared URL, deleting it would 404 on minions; src/ui/flow_nav_parity.test.ts keeps the two in step meanwhile. Watch out: when minion_pages.ts drops flow-nav.mjs from MINION_UI_FILES, delete the minionui copy, give MINION_STEPS the label Operation and keep the bar visible on the minion page.
