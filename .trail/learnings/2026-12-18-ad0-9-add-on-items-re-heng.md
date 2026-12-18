---
title: "ad0: 9 add-on items re-checked on main, 4 done 3 partly 2 open"
author: Heng
date: 2026-12-18
branch: sf/trellis-harness/t_0a996adb
cost: { minutes: 23, tokens: 145513 }
id: l-c2cc31bd
scope: repo
status: active
src: agent
touches:
  - docs/v1.3.2/ad0-addon-items.md
---

Decided: items 1,2,4,7 done in code (version notice 37e436e5 service.ts:67-90 chat_turn.ts:130; reconnecting browser_ext.ts:113-118,634-653; renderer chat-render.mjs shared by sidepanel.ts:478; close-opened-tab debugger_driver.ts:481-488). Partly: 5 looks (no condensed display face, page chat has no text size setting, no live look check), 8 origin pin (service.ts:499-513 returns true when allowed.size===0, so a session saved before v13e with no ext_id leaves every extension origin allowed; no backfill found), 9 Talk (built f0c62a5b, mic stream and VAD under CSP never run live). Open: 3 attach survives reload (no alarms permission, storage.local holds pairing only, background.ts:44,143; no card ever written) and 6 timeout wording (service.ts:940 unchanged, benefit is a guess). Ruled out: calling 1,2,7 fully done; the K52 live gates (ext_current check, Kheira is 1. FAIL, close-tab, fake origin) are absent from scripts/regress-page-chat, and item 1 repeated in 4 reports. Watch out: nothing was run live or on Ryzen, so the 8 gap is code reading only; read one pairing store for records without ext_id before building the fix. Cards proposed in docs/v1.3.2/ad0-addon-items.md.
