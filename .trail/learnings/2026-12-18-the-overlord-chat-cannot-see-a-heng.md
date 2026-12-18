---
title: "The Overlord chat cannot see a pane the owner opened in Kheira's own browser"
author: Heng
date: 2026-12-18
branch: sf/trellis-harness/t_17c9f9a1
cost: { minutes: 49, tokens: 218172 }
id: l-8348c9de
scope: repo
status: active
src: agent
touches:
  - docs/v1.3.2/ob0-own-browser-pane.md
  - docs/v1.3.2/ob0/orig-20261217T122530Z/a1.jsonl
  - docs/v1.3.2/ob0/orig-20261217T122530Z/ledger-prev-run-122150Z.raw.txt
  - docs/v1.3.2/ob0/orig-20261217T122530Z/ledger.raw.txt
  - docs/v1.3.2/ob0/orig-20261217T122530Z/summary-122150Z.txt
  - docs/v1.3.2/ob0/orig-20261217T122530Z/summary.txt
  - docs/v1.3.2/ob0/run-20261218T010329Z/C1-click.jsonl
  - docs/v1.3.2/ob0/run-20261218T010329Z/C1-read.jsonl
  - docs/v1.3.2/ob0/run-20261218T010329Z/C1.panes.jsonl
  - docs/v1.3.2/ob0/run-20261218T010329Z/R1-click.jsonl
---

## Decided
- Proven live on Ryzen 1.3.1 (ob0, docs/v1.3.2/ob0-own-browser-pane.md): Open app on the main machine opens the pane for agent 'overlord' (aux/packages/aux-node/src/wire_ui_overlord.ts:1019, createOpenAppMinion agent), but the Overlord chat runs as 'overlord-assist' (aux-node/src/agent_profiles.ts:27). The controller lists and acts only on the caller's own panes (aux/packages/pane/src/controller/pane.ts:322 list, :139 own), so the chat gets 'no open panes' / 'E_NOT_FOUND no open pane p-...'.
- The 'not attached any more' text (mission/src/browserext/service.ts:954) came from the model falling back to an OLD add-on id (x-225255411) from earlier in the chat (ledger 71354/71355, 17 Dec). With add-on tabs still attached, the same fallback silently acts in the owner's Edge (ledger 79402/79403, 18 Dec).

## Tried and ruled out
- The guess 'a Kheira pane is routed to the add-on path': browser_ext.ts:808/815 route by id shape (service.ts:874 isExtId, ^x-...-[0-9a-f]{6}$); p-<ulid> never matches. No p- call reached the add-on in 2 runs.

## Watch out
- Not proven: first pane_list/snapshot of a turn often times out (5-35 s) on Ryzen; pane_open real_browser:false once came back as an x- tab (17 Dec 71268); 'detached' reaches the model as E_INTERNAL (the code 'detached' is not in schema/v1/errors.json).
- Fix card ob1 is not done: the test (own_browser_pane_ob1.test.ts) is described, not written or run.
- Reading Ryzen's ledger: C:/Program Files/Trellis/bin/node.exe + node:sqlite readOnly on C:/ProgramData/Trellis/core/ledger.db; scrub the owner email from raw logs.
