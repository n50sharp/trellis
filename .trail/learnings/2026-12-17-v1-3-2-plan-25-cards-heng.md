---
title: "v1.3.2 plan: 25 cards, diagnose first, held builds, live lane"
author: Heng
date: 2026-12-17
branch: main
id: l-690401ae
scope: repo
status: active
src: agent
---

Decided: v1.3.2 is 1 fix (f16 plan_style/mode on web create: routes.ts parseCreateInput L237-284 and overlord_web.ts L119-124 drop it, store api.ts FIELD_KEYS L113 has it), 4 JEV removal cards chained callers-first (aux-node -> mission -> agent-runtime/aux-sdk/memory -> core/schema + test_no_jev.py gate) after a jv0 inventory, 9 diagnoses, 4 chiefengineer designs, 7 builds held in docs/v1.3.2/hold-create.txt. Ruled out: fix cards for step check, own-browser pane, open app, model reload, own model (no proven cause yet); card-size speed claim (18 Dec compare: full 97 s, short 108 s, sentence 90 s, all ok). Watch out: live Ryzen cards share the owner's Edge/OSIRIS so scripts/v132_cards.py asserts they chain one at a time; JEV code also lives in files without the word (fast.ts, redact.ts, skill_runs.ts, health_guard.ts, events.go fast_decision kind) and core must keep reading old fast_decision ledger events unless jv0 proves otherwise; 'could not confirm' has no hit in code so sc0 finds the step check by Trail; t_2f5f01b7 is already merged (a80675f4) and v13j effort is merged (1dd28fb1).
