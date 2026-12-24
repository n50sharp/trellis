---
title: Private settings live outside the public repo
author: Heng
date: 2026-12-24
branch: privacy-24dec
id: l-d91a18a7
scope: repo
status: active
src: agent
touches:
  - CHANGELOG.md
  - aux/packages/aux-node/src/fleet_status.test.ts
  - aux/packages/aux-node/src/main.test.ts
  - aux/packages/aux-node/src/minion_pages.test.ts
  - aux/packages/aux-node/src/panes.test.ts
  - aux/packages/aux-node/src/tailnet.test.ts
  - aux/packages/aux-node/src/wire_learn.test.ts
  - aux/packages/mission/src/assist/assist.test.ts
  - aux/packages/mission/src/learn/app_name.test.ts
  - aux/packages/mission/src/team/team.test.ts
---

decided (Cheng 24 Dec 2026, repo stays public for a few days): scripts read RYZEN_USER, KHEIRA_TG_CHAT, KHEIRA_TG_USER and REGRESS_TG_CHAT from the environment; the values are in ~/.config/kheira/local.env, never in a tracked file. scripts/ryzen-test.sh and bench/*/run-on-ryzen.sh load that file themselves, the *_cards.py scripts need it exported and stop with a KeyError. Ruled out: a default value, it would post or subscribe to the wrong place without a word. Watch out: eight older learnings still hold the Telegram group id or the Windows user name, because a saved learning is never edited; older commits show all the old values.
