---
title: explore picks the app the owner names even when a tab has only its app name
author: Heng
date: 2026-12-05
branch: main
id: l-d049b862
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/assist/explore_chat.ts
---

Decided: explore_chat.ts namedIn matches the owner's words against title, else app (add-on tabs from browser_ext list can carry only app). Found live on effibit01 v1.0.5: 'explore the God's Eye View app' answered 'Which app should I explore?' with GEV and Example Domain attached. Watch out: address-like names still never match (looksLikeAddress). Test: explore_chat_named.test.ts fails without it.
