# Kheira v1.3.2 design: one section per card

Plan card t_d413f36d (ChiefEngineer), 18 Dec 2026, main 07195ceb. Card bodies: `scripts/v132_cards.py` (dry run; the body
wins where it differs from this file). Table: [README.md](README.md). Held cards: [hold-create.txt](hold-create.txt).

## 0. Owner words, rules, and how the plan meets them

Cheng 17-18 Dec (verbatim): "Can start v1.3.2 build in parallel. Once the tests are completed, add into the build v1.3.2.
Install only when i say so. I will be resting so based on your judgement do what you can. Important decisions leave it to
the morning when i am up." / "Use software factory and chiefengineer and reach as reviewer. No more than 3 jobs in the sw
factory at a time."

| Rule | How the plan meets it |
|---|---|
| at most 3 factory cards building | waves of <= 3 factory cards (asserted by the script); chiefengineer designs and the dev2 look card are outside the factory |
| fix only on proven cause (14 Dec) | 1 fix card (f16: live POST + code). 4 removal cards carry an owner ORDER, not a guessed cause. Everything else is a diagnosis or a design |
| every fix ships a failing-before test (12 Dec) | f16, jv4 (gate), all held builds name the test; mr0 commits its failing test skipped, mr1 unskips it |
| tests only on Ryzen; effibit01 offline | every body: ryzen-test.sh only, effibit01 never; live cards follow the standing OSIRIS method |
| important decisions to the owner | cz0, k62d, cs0, bk0 are designs with options + recommendation; their builds (cz1, k62b, cs1, bk1, mr1, ui16) are HELD |
| reviewers chiefengineer and reach, never the author | factory cards: chiefengineer + reach; chiefengineer's designs: reach |
| install not a card | none of the 25 cards installs or restarts anything on Ryzen |

**Live lane.** sc0, k62a, ob0, oa0, md0 drive the installed Kheira on Ryzen. They share one Overlord, one Edge and one OSIRIS
tab, so the script asserts they run one at a time (each chained by `after` to the one before). te0 uses headless Chromium
and Ryzen's voice socket (not the owner's Edge), so it is off the lane, but it must not run with another voice harness.

**Night note.** sc0 and k62a run Apprentice missions while Cheng sleeps: an approval nobody answers will time out. sc0 is told
to separate "ask expired" from "refused by a rule" (that may be the whole 'approval_denied (ttl)' symptom) and to add one
Operator run.

## 1. Item map (task items 1-10 -> cards)

| Item | Evidence today | Type | Cards |
|---|---|---|---|
| 1 plan_style dropped (backlog 16) | PROVEN: live POST on Ryzen 21:35, code routes.ts L237-284, types.ts MissionFields, overlord_web.ts L119-124 | fix + held UI | f16, ui16 |
| 2 JEV removal | OWNER ORDER; inventory not done (38 grep hits + files without the word) | diagnosis then removal | jv0, jv1-jv4 |
| 3 card size (19) | analysis 17 Dec + compare 18 Dec: no visible difference by size | design, held build | cz0, cz1 |
| 4 step check false negative | one run, 3 symptoms, no cause proven | diagnosis | sc0 |
| 5 K62 style (15) | display code shared (verified); text differs; cause guessed | diagnosis, design, held build | k62a, k62d, k62b |
| 6 own-browser pane | one observation; error text at browserext/service.ts L954 | diagnosis | ob0 |
| 7 "open app" in chat (14) | owner report; code reading only | diagnosis, held fix | oa0, oa1 |
| 8a model reload (17) | live: worker kept old model until aux restart | diagnosis with failing test, held build | mr0, mr1 |
| 8b Claude sign-in (18) | owner direction; chat signed in, worker not | design, held build | cs0, cs1 |
| 9 backup for all machines | T174 merged for the Overlord (8d44ef2a) | design, held build | bk0, bk1 |
| 10 parked | t_2f5f01b7 MERGED a80675f4 (re-validate); t_2c7220d2 9 items (re-check); t_a2f1466c part 2 MERGED (v13j 1dd28fb1), part 1 unproven | diagnosis | te0, ad0, md0 |

Compare result used (orchestrator note, 18 Dec ~01:30, `~/.cache/card-compare-ryzen/20261218T005825/`): full card 3/3 ok
avg 97 s 19.3 steps 0.3 failed; short card 4/4 ok avg 108 s 16.5 steps 1.5 failed; one sentence 4/4 ok avg 90 s 21 steps
1.0 failed; 0 DSML text calls in 15; 4 runs lost to an Edge link drop (rerun pending). Numbers are the agent's report, not
checked against the page. Reading: card size is not shown to be the cause of mission failures; the 17 Dec failure was the
step check. So cz0 removes the page-word gate and bookkeeping and promises no speed gain, and sc0 runs first.

---

## f16 fix: web create/update keep plan_style and mode (wave 1, t3-claude, normal, 3 pts)
- owns: mission web/routes.ts, web/types.ts, web/routes.test.ts, web/mission_update.test.ts; aux-node overlord_web.ts, missions.test.ts.
- accept: kheira-accept mission + aux-node. after: none.
- Proving test: routes.test.ts posts fields.plan_style 'cards' (and top level) and expects it at createMission: fails on main
  because parseCreateInput never copies it. Gate for the repeat class: a table test that posts every store FIELD_KEYS key.
- Proven: live (plan came back as 4 steps, record without plan_style, mode None) and code (four places listed in the body).
- Guess: none for plan_style. For mode: proven that create ignores it; the setup page sets mode through `/mission/api/<id>/mode`
  (static/mode.mjs), which stays. Adding create-time mode uses the store's existing CreateParams.mode/modeInit.
- Live proof after install: `mission_cards_ryzen.py cards` (orchestrator, when Cheng installs).

## ui16 build HELD (owner): setup-page switch (wave 6, dev2)
- owns: static/mission-setup.{mjs,html,css,test.mjs}. after: f16. Owner decides: show it at all, default, words; dev2 look.

## jv0 diagnosis: JEV inventory (wave 1, t3-claude, simple)
- owns: docs/v1.3.2/jv0-jev-inventory.md. accept: the doc has Evidence/Verdict/Cards.
- Why first: the removal touches 6 packages + core + schema; some files carry fast-decision code without the word JEV
  (fast.ts, redact.ts, skill_runs.ts, health_guard.ts). Three migration questions decide the removal cards: (1) does core
  refuse an old ledger event of a removed kind; (2) which config loaders reject unknown keys (an old config with jev keys must
  load); (3) does any non-JEV code use the hermes-jev privacy port (then the function and its licence notice stay).
- Proven: the file list (git grep on 07195ceb). Guess: all three migration answers.

## jv1-jv4 removal (owner order), chained jv0 -> jv1 -> jv2 -> jv3 -> jv4
Order = callers before callees so the suite is green at each merge: aux-node calls agent-runtime and mission JEV code, so it
goes first; core and schema last. One package group per card, so no file is owned twice.

| Card | Wave | owns (summary) | accept | Proving test |
|---|---|---|---|---|
| jv1 | 2 | aux-node fast_route*, fast_act/monitor tests, wire_ui_overlord/minion, wire_learn, wire_turns | aux-node | pin: watch jobs/skill routes behave as with a fallback decider (green before and after); old fast.json + old keys load |
| jv2 | 3 | mission fast/**, chat/work.ts + work_fast test, chat_turn.ts, learn/health_guard + service, http.test, static team.* | mission | a stored rule of kind 'jev' loads without a crash (fails if the loader throws); team page renders without the card |
| jv3 | 4 | agent-runtime fast*, index.ts, redact.ts; aux-sdk types/redact; memory skill_runs; notices test + THIRD_PARTY_NOTICES | agent-runtime, aux-sdk, memory, mission | an old skill_run with fast fields loads; redact pinned if kept |
| jv4 | 5 | core events.go + test, schema events.json, docs/fast-decisions.md, scripts/test_no_jev.py + allowlist | go + aux-node + mission + test_no_jev.py | test_no_jev.py red on main, green after; old ledger with fast_decision events verifies |

- Gate (owner's words "no JEV text or call left, full suite green"): scripts/test_no_jev.py with a reasoned allowlist
  (CHANGELOG history, old card scripts, base64/vendor false hits, a legacy ledger field if core must keep reading it).
- Risk: removing the core event kind could make old ledgers unreadable. Default: keep the kind as legacy read-only unless jv0
  proves core ignores unknown kinds. This is a safety default, not an owner question; it is reported in the morning.
- Owns lists are the best known on 07195ceb; jv0's '## Cards' wins and the orchestrator syncs the script before creating.

## sc0 diagnosis: step check false negative, denied type, failed note (wave 1, live #1, complex)
- owns: docs/v1.3.2/sc0-step-check.md, sc0/**. accept: doc sections.
- Proven: the one run (summary.txt, chat.txt of 20261217T221118-steps). Guess: everything about the cause. The step-check
  code was not found by its message text ("could not confirm" has no hit in aux/core), so sc0 finds it by Trail.
- Output: fix cards per symptom reproduced 3/3, each with a test that fails on main. Feeds cz0 on whether the card path's
  page-word gate (card/accept.ts) has the same weakness.

## cz0 design: task-level card + evidence done check (wave 1, chiefengineer, owner decides)
- owns: docs/v1.3.2/cz0-task-level-card.md. Options: A today's card; B short task card (outcome, app/where, inputs, owner
  rules, named report fields) + done = evidence lines + every report field present (RECOMMENDED); C one sentence + fields.
- Why B over C: C loses the owner rules and the report shape the overlord needs to merge results; the compare shows C is not
  faster in a way that is outside noise. Why B over A: removes the hand-guessed page words that block a correct agent (the
  17 Dec failure class) and 60-70% of the prompt the agent does not need; the planner fills fewer fields.
- Not promised: speed (compare shows none). To prove before cz1: planted wrong-number page is reported, not passed.
## cz1 build HELD (owner yes on cz0): card/render, validate, accept, types + tests, plan/cards_prompt + test (wave 6, after cz0, sc0).

## k62a diagnosis: Overlord chat vs mission worker, same asks (wave 2, live #2, complex)
- Proven: replies are drawn by the same code (chat-cards.mjs -> chat-render.mjs); cc1-cc7 merged on main.
- Guess: the difference is the two system prompts. Not known: whether installed 1.3.1 on Ryzen has cc1-cc7 (k62a checks first).
- Output: prompt diff, per-reply table/bold counts, seconds, step lines; the k62b change list.
## k62d design (owner decides): A Overlord style on both (as the owner asked; RECOMMENDED as one shared style text), B plain, C tables only for 3+ items.
## k62b build HELD (owner pick): aux-node agent_profiles.ts + test, mission assist/prompts.ts + test (wave 7).

## ob0 diagnosis: inner-browser pane "not attached any more" (wave 3, live #3, complex)
- Proven: the words exist only at mission/src/browserext/service.ts ~L954 (BrowserExtError 'detached').
- Guess: an act on a Kheira-browser pane is routed to the add-on path. ob0 proves or refutes it with 2 reproductions + 1 control.

## ad0 diagnosis: re-check the 9 add-on items (wave 3, t3-agy, no live)
- Code and git only; each item done/partly/open, UI (dev2 first, chiefengineer fallback) or fix. Cards follow from it.

## mr0 diagnosis with failing test: model change does not reach the worker (wave 2, complex)
- owns: docs/v1.3.2/mr0-model-reload.md, aux-node model_reload.test.ts (new; committed skipped, failing run quoted).
- Proven: live symptoms (13:52Z log line, restart cured it). Guess: the worker reads its model once at start; Welcome caches.
## mr1 build HELD (owner, items 17/18): aux-node wire_services.ts + test, model_reload.test.ts, mission welcome/welcome.ts + test (wave 6).

## cs0 design: Claude sign-in the Hermes way (wave 3, chiefengineer, owner decides)
- Read: Hermes plugin claude-subscription-directsdk-experimental (link, paste code, store, refresh), K54 doc, errors.ts,
  welcome/api.ts, mr0's finding. Options: A Kheira runs the sign-in and keeps the login in the core vault for every agent
  (likely recommendation: one secret, one place, works for a Windows service user); B share Claude Code's own login dir;
  C a long-lived pasted token. Security (who can read the secret) and expiry decide; written after reading, not before.
## cs1 build HELD (owner pick): mission welcome/api.ts, providers.ts + test, static welcome.{mjs,html,test.mjs}, agent-runtime errors.ts (wave 7, after cs0, mr1).

## bk0 design: backup for every machine (wave 4, chiefengineer, owner decides)
- Proven: T174 merged (core/internal/backup, trellisd backup, encrypted); aux.toml [backup] exists. Options: A each machine
  backs up itself, the Overlord shows status and starts restores (likely recommendation: no new network path, same code on
  both roles); B minions push encrypted backups to the Overlord; C both. Off-machine copy and key custody are the owner's call.
## bk1 build HELD (owner pick): core/internal/backup + test, core/cmd/trellisd/backup.go + test (wave 7).

## te0 diagnosis: Talk echo on main (wave 4)
- Proven: t_2f5f01b7 merged as a80675f4. Not proven on main end to end. Pass = 0 POSTs in every echo run, 1 in the real
  interruption, control 0. Fleet lesson K63: never kill a voice probe mid-session (slot leak).

## oa0 diagnosis (wave 4, live #4) and oa1 build HELD (proof)
- Proven: nothing (owner report + code reading: chat-cards.mjs opens the panel only for a named app/address). oa0 reproduces
  in headless Chromium on the Overlord page; oa1 (chat-cards.mjs, operate.mjs + tests) is created only if oa0 proves the line.

## md0 diagnosis: "I can't read my own model" (wave 5, live #5)
- effibit01 offline, so reproduced on Ryzen (Overlord chat + n-local worker). Effort per model is merged (v13j); md0 checks it
  shows. Hypotheses (prompt, tool, rule) unproven.

## Risks named
- JEV removal across 6 packages + core: mitigated by callers-first order, pin tests before deletes, legacy-read default for the
  ledger kind, and the grep gate.
- Live lane at night uses the owner's Edge (standing method). Mitigation: one live card at a time, browser/machines status
  checks, per-mission stop only, close what you opened.
- Held builds' owns may change with their designs; the orchestrator re-runs the dry run after any edit (the script asserts
  no same-wave overlap and that shared files are chained).
