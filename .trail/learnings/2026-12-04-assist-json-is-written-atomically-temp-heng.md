---
title: assist.json is written atomically (temp + rename)
author: Heng
date: 2026-12-04
branch: main
id: l-ebfd0822
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/assist/assist.ts
---

Decided: fileStore.write in mission/src/assist/assist.ts writes a temp file and renames it over assist.json. Watch out: read() maps any parse error to {}, so a read during a plain writeFile used to see half a file and the next write saved only the new message, wiping the chat history (seen as a flaky missions_abilities test, 'Unexpected end of JSON input'). Test: assist_store_atomic.test.ts fails without the rename.
