---
title: "cu32: 1.4.3 repeat failures (G2 chat_report, desktop_program hidden, x1 newline Enter, x2 empty 502, background.toml)"
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_6f880fd7
id: l-2d7969e8
scope: repo
status: active
src: agent
---

decided: Diagnosed all four 1.4.3 repeat failures from saved runs (no product change, docs/v1.4.0/cu32-fulltest-143-repeats-diagnose.md). (1) Cards G2 block: aux/packages/mission/src/plan/cards_prompt.ts:57,108-112 codeGates() puts every returns key into G2 page_matches_answer, and card_loop.ts:173-176,309-318 requires verbatim single-line substring match; both blocked runs (125408-cards, 003814-cards) had prose fields chat_report/route_source, while 0 of 11 passing runs did. Steps 'not fully checked' in 125716-steps is expected lenient fallback (step_loop.ts:340-342, steps.ts:529-534). (2) Notepad m1: TWO causes — product bug session_store.ts:268-271,308 runs toAgentTools/availability() once at session start when activeTurn is undefined (computerUse===false), so desktop_program.ts:87,95 is silently excluded from every session (confirmed by m1 AND m2 on 1.4.3 and m1 on 1.4.2; x1 proves computerUse===true during turns because desktop_act type ran); AND test bug scripts/regress-desktop/requests_apps.tsv:18 asks for Format menu which Windows 11 Notepad lacks (only File, Edit, View). (3) Excel x1 WRONG_ASK: driver.ts:715 maps any type containing \r or \n to sensitiveKey('Enter', from?.node); absence of 'into ...' proves from was undefined, so safety.ts:412,540-549 returns submission-key (sensitive ask). x2 empty 502: core/internal/fleetd/mission.go:55-68 ReverseProxy has no custom ErrorHandler (Go writes empty-body 502). (4) 8/38 calls on nous/deepseek/deepseek-v4.1-flash: by design — agent_profiles.ts:37,54,529-541 OWN_MODEL_PROFILES keeps background.toml pinned; profile.ts:107 curation lane uses it; model-gate gate.py:14,61-62 exempts it. ruled out: fallback/routing bug for (4); model_table missing :tee stripping for (2) (model_table.ts:62-67 returns computer_use:true for 1214:tee). watch out: NOT PROVEN — underlying aux socket error for x2 at 2026-12-22T05:11:41.754Z UTC (needs Ryzen trellisd stderr); full card-report JSON not saved in ~/.cache/mission-cards-ryzen.
