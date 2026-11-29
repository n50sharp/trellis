---
title: minion page_url config and lighter background
author: Heng
date: 2026-11-29
branch: sf/trellis-harness/t_5770830c
cost: { minutes: 4, tokens: 61860 }
id: l-2e873684
scope: repo
status: active
src: agent
---

D30: readConfiguredPageUrl/publishMinionPage in aux-node/src/tailnet.ts take [minion_pages] page_url or TRELLIS_MINION_PAGE_URL (env wins), skip tailscale serve, and main.ts announces it ('minion pages on tailnet (configured)'). Needed because LXD minions cannot run tailscale serve; the host fronts the page. Invalid value warns and falls back to serve; serve-ok-without-DNS now warns. tailnet.ts imports isValidPageUrl from fleet_status.ts. Overlord persistence (minion-page-urls.json) was already tested; added a refresh-timer test. D31: background.css overlay is linear 0.40-0.56 plus edge vignette 0.12 (~0.45 top/0.62 bottom); brightest startup.jpg pixel still gives >=6:1 text contrast, and static-page.test.ts pins it and forbids 0.78/0.86 anywhere in the file (even in comments).
