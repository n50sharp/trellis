# Kheira v1.3.2 plan (dry run, nothing created)

Plan card t_d413f36d, ChiefEngineer, 18 Dec 2026, main 07195ceb. Design: [v132-design.md](v132-design.md).
Cards: `python3 scripts/v132_cards.py` (dry run, rc 0), `--md` for this table, `--body=<key>` for one body.
Held cards: [hold-create.txt](hold-create.txt) (not created until the condition there is met).
Install is not a card: Cheng says when to install.

Waves: at most 3 factory cards each (Cheng 18 Dec). chiefengineer (designs, Reach reviews) and dev2 (looks) are not
factory jobs. Live Ryzen cards run one at a time: sc0 -> k62a -> ob0 -> oa0 -> md0.

| Key | Type | Wave | Builder | Tier | After | Live | Owner decision | Title |
|---|---|---|---|---|---|---|---|---|
| f16 | fix | 1 | t3-claude | normal | - | - | no | a mission created or edited from the web keeps plan_style (cards) and its mode |
| jv0 | diagnosis | 1 | t3-claude | simple | - | - | no | JEV inventory before removal: callers, settings, egress entry, ledger kind, tests, docs, notices |
| sc0 | diagnosis | 1 | t3-claude | complex | - | yes | no | diagnose the mission step check that blocked a done step, the denied type and the failed note call |
| cz0 | design | 1 | chiefengineer | normal | - | - | yes | a task-level mission card (outcome, app, inputs, owner rules, report) and its done check |
| jv1 | removal | 2 | t3-claude | normal | jv0 | - | no | remove JEV from aux-node (fast route, watch decider, wiring); an old fast.json is ignored |
| mr0 | diagnosis | 2 | t3-claude | complex | - | - | no | prove with a failing test why a model change in Welcome does not reach the mission worker |
| k62a | diagnosis | 2 | t3-claude | complex | sc0 | yes | no | same asks to the Overlord chat and the mission worker on Ryzen; what differs in code and in the text |
| k62d | design | 3 | chiefengineer | simple | k62a | - | yes | one reply style for both chats (tables, bold, step lines): options and recommendation |
| jv2 | removal | 3 | t3-claude | complex | jv1 | - | no | remove JEV from mission (fast/, the quick-check rule, learn guard, team page card) |
| ob0 | diagnosis | 3 | t3-claude | complex | k62a | yes | no | why the Overlord agent cannot act in a pane opened in Kheira's own browser ('not attached any more') |
| ad0 | diagnosis | 3 | t3-agy | normal | - | - | no | re-check the 9 add-on looks/fixes items (t_2c7220d2) on main: done, partly done or open |
| cs0 | design | 3 | chiefengineer | normal | mr0 | - | yes | Claude sign-in the Hermes way (link, sign in, paste the code) for chat, worker and planner |
| jv3 | removal | 4 | t3-claude | normal | jv2 | - | no | remove JEV from agent-runtime, aux-sdk and memory; licence notice only if ported code stays |
| oa0 | diagnosis | 4 | t3-claude | simple | ob0 | yes | no | reproduce 'open app' typed in Agent Chat not opening the Open app panel; find the line |
| te0 | diagnosis | 4 | t3-claude | simple | - | - | no | re-run the Talk echo harness on main (a80675f4 merged): spoken reply never posted, real interruption is |
| bk0 | design | 4 | chiefengineer | normal | - | - | yes | backup for the Overlord AND every minion: what, where, restore path |
| jv4 | removal | 5 | t3-claude | normal | jv3 | - | no | JEV out of core events, schema and docs; gate: no JEV text or call left outside the allowlist |
| md0 | diagnosis | 5 | t3-claude | simple | oa0 | yes | no | reproduce 'I can't read my own model' on Ryzen (Overlord chat and mission worker); prompt or tool |
| ui16 | build | 6 | dev2 | simple | f16 | - | yes | setup page switch 'Plan as steps / as task cards' sent with the mission (look by dev2) |
| oa1 | build | 6 | t3-agy | simple | oa0 | - | held: proof | 'open app' typed in Agent Chat opens the Open app panel (wired as designed) |
| mr1 | build | 6 | t3-claude | normal | mr0 | - | yes | a model change in Welcome reaches chat, worker and planner without a restart; Welcome and files agree |
| cz1 | build | 6 | t3-claude | complex | cz0, sc0 | - | yes | task-level mission card and evidence done check (no page-word gate, bookkeeping in code) |
| k62b | build | 7 | t3-claude | normal | k62a, k62d | - | yes | one shared reply-style text in the Overlord and minion personas (as the owner picked) |
| cs1 | build | 7 | t3-claude | complex | cs0, mr1 | - | yes | Claude sign-in in Welcome the Hermes way (link, paste code), one login for chat, worker and planner |
| bk1 | build | 7 | t3-claude | complex | bk0 | - | yes | every minion backs up like the Overlord; the Overlord shows each machine's last backup |

25 cards, 80 pts. 1 fix, 4 removal (owner order), 9 diagnosis, 4 design, 7 held builds.
Left out on purpose: K61 (needs effibit01, offline), K56 native speech (dropped), v13z (closed), v131d guards (reverted
07195ceb..bf771afe; come back only as a reviewed card if the compare shows DSML text again: it showed 0 in 15 runs).
