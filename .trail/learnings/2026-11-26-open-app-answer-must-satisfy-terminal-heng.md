---
title: Open app answer must satisfy terminal.out; the overlord is the literal id overlord
author: Heng
date: 2026-11-26
branch: main
id: l-419d3c0a
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/openapp/minion.ts
---

decided: the minion answer to Open app rides fleet kind terminal.out, which the core validates against core/internal/fleet/schema/payloads/terminal.out.json (request_id, exit_code, output, truncated, decision all required), so createOpenAppMinion.reply adds exit_code 0/1, output empty, truncated false, decision permit/stopped plus error text, with the real answer still in open_app_result; the overlord side tells the answer apart by open_app_result (wire_ui_overlord.ts). Also wire_ui_overlord.ts machine() treats the literal id overlord (what ops/machines.ts lists when fleet.status has no node_id, which the real core never sets) and core.hello node_id as the main machine, so the coming-soon 400 fires for what the picker really sends. ruled out: trusting fake-core tests; both wire tests now check the sent payload against the core schema files. watch out: the second live Open app after the carrier fix failed on the return leg (overlord timeout 30 s, minion log warn terminal.out missing exit_code); every new fleet message on an existing kind must be checked against its payloads/*.json.
