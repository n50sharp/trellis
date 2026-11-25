# Tasks 015, sprint 15: the new UI flow: Welcome, Mission setup, Team, Operation with a real terminal (each task = one factory card; builder per card: t3-claude, except the eight self-contained static page cards T202 to T209 on t3-agy, share 0.33; owner standing order "mostly claude, some agy"). Desktop only (owner 24 Nov).

Points count only what the code does not do yet (`plan.md` "Evidence"). Core lines are first-party non-test Go lines in trellisd (estimate / hard cap = estimate plus 25 percent). Totals come from `../../scripts/s15_ui_cards.py --totals`; do not edit them by hand. Card bodies: `s15_ui_cards.py --show <id>`. The script is a dry-run draft (`--dry`); `--create --wave <w> --topic <t>` exists (wave 15.0 in two steps: `--only T192`, then `--skip T192` once T192 is merged) but no card is created by this plan. Card ids start at T192 (T169-T189 are sprint 14, `specs/013-fleet-safety-tail/tasks.md`; T190 and T191 are left free for sprint-14 rework). Every accept line runs on the Linux box: no pwsh, signtool, sc.exe, ssh, lxc or Windows host; the live runs are the orchestrator list in `plan.md` (O15a to O15e). Every card carries a WIRED AT line (where its code is reached from on the real entry point: `aux/packages/aux-node/src/main.ts` -> startServices -> startMissions / startFleet, or `trellisd` main.go, serve and fleetd) and an ENTRY TEST line (the test that drives it from there). Every card body says that builders cannot read kanban comments, and tells a reworked card to supersede the learnings its rework made false (`trail note --replaces`). UI cards follow the owner's mockups in `docs/ui-mockups-2026-11-25/` for content and layout only, in the ember look. A static page test lives in `static/<name>.test.mjs` and is run under the mission package glob (`src/**/*.test.ts`) by a one-line shim `src/ui/<name>.static.test.ts` (the pattern of `ops/setup.static.test.ts`); the canvas package's glob already includes `static/**/*.test.mjs`.

| Card | Wave | Builder | Points | Stories | Core lines (est / cap) | Mockup |
|---|---|---|---|---|---|---|
| T192 | 15.0 | t3-claude | 0 | contracts | 90 / 110 | - |
| T193 | 15.0 | t3-claude | 2 | UI-WELCOME 2 | 190 / 240 | - |
| T194 | 15.0 | t3-claude | 2 | UI-TEAM 2 | 100 / 120 | - |
| T195 | 15.0 | t3-claude | 3 | UI-TERM 3 | 280 / 350 | - |
| T196 | 15.0 | t3-claude | 3 | UI-WELCOME 2, UI-FLOW 1 | 0 / 0 | - |
| T197 | 15.0 | t3-claude | 2 | UI-ASSIST 2 | 0 / 0 | - |
| T198 | 15.0 | t3-claude | 3 | UI-MISSION 3 | 0 / 0 | - |
| T199 | 15.0 | t3-claude | 2 | UI-TEAM 2 | 0 / 0 | - |
| T200 | 15.0 | t3-claude | 2 | UI-TERM 2 | 0 / 0 | - |
| T201 | 15.0 | t3-claude | 1 | UI-TERM 1 | 0 / 0 | - |
| T202 | 15.1 | t3-agy | 2 | UI-WELCOME 2 | 0 / 0 | 1-welcome.html |
| T203 | 15.1 | t3-agy | 3 | UI-MISSION 3 | 0 / 0 | 2-mission-setup.html |
| T204 | 15.1 | t3-agy | 2 | UI-TEAM 2 | 0 / 0 | 3-team.html |
| T205 | 15.1 | t3-agy | 2 | UI-ASSIST 2 | 0 / 0 | 2-mission-setup.html |
| T206 | 15.1 | t3-agy | 3 | UI-OPERATE 3 | 0 / 0 | 4-operation.html |
| T207 | 15.1 | t3-agy | 1 | UI-OPERATE 1 | 0 / 0 | 4-operation.html |
| T208 | 15.1 | t3-agy | 1 | UI-OPERATE 1 | 0 / 0 | 4-operation.html |
| T209 | 15.1 | t3-agy | 2 | UI-TERM 2 | 0 / 0 | 4-operation.html |
| T210 | 15.1 | t3-claude | 1 | UI-TERM 1 | 0 / 0 | - |
| T211 | 15.2 | t3-claude | 2 | UI-FLOW 2 | 0 / 0 | - |
| T212 | 15.2 | t3-claude | 1 | UI-TERM 1 | 0 / 0 | - |
| T213 | 15.2 | t3-claude | 1 | UI-FLOW 1 | 0 / 0 | - |
| T214 | 15.2 | t3-claude | 3 | UI-E2E 3 | 0 / 0 | - |
| T215 | 15.3 | t3-claude | 0 | finish | 0 / 0 | - |
| **Total** | | | **44** | | **660 / 820** | |

| Story | Points left (cards) |
|---|---|
| UI-FLOW | 4 |
| UI-WELCOME | 6 |
| UI-ASSIST | 4 |
| UI-MISSION | 6 |
| UI-TEAM | 6 |
| UI-OPERATE | 5 |
| UI-TERM | 10 |
| UI-E2E | 3 |
| **Total** | **44** |

- wave 15.0: 10 cards (T192, T193, T194, T195, T196, T197, T198, T199, T200, T201), 20 points, 660 core lines
- wave 15.1: 9 cards (T202, T203, T204, T205, T206, T207, T208, T209, T210), 17 points, 0 core lines
- wave 15.2: 4 cards (T211, T212, T213, T214), 7 points, 0 core lines
- wave 15.3: 1 cards (T215), 0 points, 0 core lines
- builders: 8 of 24 cards on t3-agy (T202, T203, T204, T205, T206, T207, T208, T209), share 0.33
- points: 44 (new owner stories, counted from what the code does not do yet; plan.md 'Evidence')
- core: estimate 660 (caps 820), at x2.0 1320; now 44590, projected 45910 (plus up to 1500 still to come from the sprint-14 cards) of ceiling 50000
- deferred: none

## Wave 0 item list (card T192, first and alone; the orchestrator verifies and merges it before the other wave-0 cards)
1. Events `terminal_requested`, `terminal_decided`, `terminal_result` and the optional `sub_objectives` and `roles` on `mission_created` (schema, `events.go` PayloadFields, aux-sdk union). Redaction of `terminal_*` payloads on `ledger.append` (real code).
2. Fleet kinds `terminal.run` (O2M) and `terminal.out` (M2O), origin X, scope work, in `schema/v1/fleet/kinds.json` + payloads, the embedded copies under `core/internal/fleet/schema/`, the envelope kind tables.
3. Core methods `term.run` and `fleet.invites` (aux permission) in `schema/v1/core-api.json` and the api.go method table, handled in `api/ui.go` through `core/internal/term/term.go` (stub `Runner.Run`) and a fleetd interface (`fleetd/invites_api.go`, stub); main.go constructs `term.New(...)`.
4. Front door: `POST /ops/setup/provider` (503 stub) inside `setupRoutes`; install-line reads `label` into `InviteInput.Label`.
5. Aux stubs in mission: `welcome/{welcome,providers,flow,api}.ts`, `assist/{assist,api}.ts`, `team/{team,api}.ts`, `terminal/{service,api}.ts` (each dir with an index, re-exported by the mission index); `fleet/src/minion/terminal.ts`. `web/types.ts` and `web/routes.ts` `parseCreateInput` pass the new create fields (real code).
6. aux-node `wire_ui_overlord.ts` (called from missions.ts) and `wire_ui_minion.ts` (called from fleet.ts), both no-ops.
7. `schema/v1/aux-api.json` entries for the new routes (implemented false); `scripts/api_compat.py` passes.
8. Every stub carries the marker comment `STUB(T2NN)` naming its card; T215's accept greps that none is left.

## Test files owned by later cards (T192 must not create them except its own; each card's accept line checks for its own)
`core/internal/fleetd/frontdoor_provider_test.go`, `core/internal/egress/reload_test.go` (T193); `core/internal/registry/invites_test.go`, `core/internal/fleetd/invite_label_test.go`, `core/internal/api/invites_rpc_test.go` (T194); `core/internal/term/term_test.go`, `core/internal/api/term_rpc_test.go` (T195); `aux/packages/mission/src/welcome/{welcome,flow,api}.test.ts` (T196); `.../assist/{assist,api}.test.ts` (T197); `.../store/ui_fields.test.ts`, `aux/packages/aux-node/src/mission_ui_fields.test.ts` (T198); `.../team/{team,api}.test.ts` (T199); `.../terminal/{service,api}.test.ts` (T200); `aux/packages/fleet/src/minion/terminal.test.ts` (T201); `static/welcome.test.mjs`, `src/ui/welcome.static.test.ts` (T202); `static/mission-setup.test.mjs`, `src/ui/mission-setup.static.test.ts` (T203); `static/team.test.mjs`, `src/ui/team.static.test.ts` (T204); `static/assist-panel.test.mjs`, `src/ui/assist-panel.static.test.ts` (T205); `static/operate.test.mjs`, `src/ui/operate.static.test.ts` (T206); `aux/packages/canvas/static/lib/embed.test.mjs` (T207); `static/stage-bar.test.mjs`, `src/ui/stage-bar.static.test.ts` (T208); `static/terminal.test.mjs`, `src/ui/terminal.static.test.ts` (T209); `src/trust/terminal_audit.test.ts` (T210); `aux-node/src/wire_ui_overlord.test.ts` (T211); `aux-node/src/wire_ui_minion.test.ts` (T212); `src/web/ui_pages.test.ts`, `static/flow-nav.test.mjs`, `src/ui/flow-nav.static.test.ts` (T213); `core/e2e/e2e009/ui_flow_test.go` (T214); `aux-node/src/ui_wiring.test.ts`, `core/cmd/trellisd/ui_wiring_test.go`, `docs/ui-flow.md` (T215). T192's own: `schema/v1/fleet/payloads/terminal.run.json`, `core/internal/api/ui_test.go`, `aux/packages/mission/src/ui.stubs.test.ts`.

## Contracts (final for this sprint)

### Core API (`schema/v1/core-api.json`, permissions in `core/internal/api/api.go`)
| Method | Permission | Params | Result |
|---|---|---|---|
| `term.run` | aux | `{request_id, command (1..4096), approved_by ("human:<login>"), agent?, timeout_s? (default 60, max 300), max_bytes? (default 32768, max 65536)}` | `{request_id, exit_code, output (redacted, at most max_bytes), truncated, bytes, duration_ms, decision ("permit" \| "ask_approved" \| "forbid" \| "stopped"), error?}`; a refusal (forbid, stopped) is a normal result with exit_code -1 and nothing run; bad params are E_BAD_REQUEST; unavailable platform E_UNAVAILABLE |
| `fleet.invites` | aux | none | `{invites: [{label, state ("valid" \| "used" \| "expired"), created_at, expires_at, node_id, node_state? ("pending" \| "active" \| other registry state)}]}` newest first; never a token or a hash |

### Fleet kinds (scope work, origin X, subject `trellis.v1.m.<id>.{cmd|evt}.<kind>`)
| Kind | Direction | Payload |
|---|---|---|
| `terminal.run` | O2M | `{request_id, command, approved_by, timeout_s?}` |
| `terminal.out` | M2O | `{request_id, exit_code, output, truncated, decision, error?}` (output at most 64 KiB) |

### Events (`schema/v1/events.json`; producers aux for requested and decided, core for result)
| Kind | Payload | Appended by |
|---|---|---|
| `terminal_requested` | `{request_id, node, command, by}` (command redacted by the core) | overlord aux, actor `human:<login>` |
| `terminal_decided` | `{request_id, decision ("approve" \| "deny" \| "expire"), by}` | overlord aux |
| `terminal_result` | `{request_id, node, exit_code, duration_ms, bytes, truncated, output_sha256, decision, error?}` (no command, no output text) | the core of the machine that ran it (`term.run`), reaches the overlord by replication |
| `mission_created` (changed) | optional `sub_objectives: [string]`, `roles: [{name, does}]` | as today |

### Provider presets (data in `aux/packages/mission/src/welcome/providers.ts`)
`{id, label, base_url, api, key_header, key_scheme, models: [{id, label, context_window, max_output, cost}], default?}`. `nous` is the default: base URL `https://inference-api.nousresearch.com/v1`, api `openai-completions`, header `Authorization`, scheme `Bearer`, model `deepseek/deepseek-v4-flash-0731`. Then `anthropic` (`https://api.anthropic.com`, `anthropic-messages`, `x-api-key`, bare value), `openai` (`https://api.openai.com/v1`, `openai-completions`, Bearer), `google` (`https://generativelanguage.googleapis.com/v1beta/openai`, `openai-completions`, Bearer), `openrouter` (`https://openrouter.ai/api/v1`, `openai-completions`, Bearer). The adapters are the two `SupportedApi` values of `aux/packages/agent-runtime/src/types.ts`. Hosts permitted for agents in `policy/default.cedar`: the five provider hosts.

## HTTP shapes
Aux routes are answered by the overlord aux behind the front door; the owner login is the proxied tailnet login (as `trust/api.ts`). Errors are `{error: {code, message}}` with the usual codes.

### Core front door (owner only, same origin, bodies at most 4 KiB)
| Route | Body | Answer |
|---|---|---|
| `POST /ops/setup/provider` | `{provider, base_url, api, model, key?, key_header, key_scheme}` | `{ok: true, key_set: true}`; the key is never in any answer |
| `GET /ops/setup/provider` | | `{provider, base_url, key_set}` |
| `POST /ops/setup/install-line` (changed) | `{os, label?}` | `{os, line, expires_at}` as today; the invite carries `label` (at most 64 characters of `A-Za-z0-9._ -`) |
| `GET /setup/claim` (changed) | | redirects to `/mission/static/welcome.html` |

### Aux (overlord)
| Route | Body or query | Answer |
|---|---|---|
| `GET /mission/api/flow` | | `{login, step ("welcome" \| "mission" \| "team" \| "operate"), welcome_done, mission_id \| null, team: {size, joined}, machines_online}` |
| `GET /mission/api/welcome` | | `{name, provider, model, base_url, api, done, providers: [preset]}` (pre-filled from `models.toml` when nothing was saved; no secret) |
| `PUT /mission/api/welcome` | `{name, provider, model}` | the same as GET |
| `POST /mission/api/assist` | `{screen ("mission" \| "team" \| "operate"), text, form?, mission_id?}` | `{msg_id, say, patch \| null}` ; `E_UNAVAILABLE` when no model is set up |
| `GET /mission/api/assist` | `?screen=&mission_id=` | `{messages: [{msg_id, role ("owner" \| "agent"), text, patch?, at}]}` (last 100) |
| `POST /mission/api/missions` (changed) | `{text, fields: {objective, success_criteria?, scope?, area_asset?, time_window?, constraints?, interests?, sub_objectives?: [string], roles?: [{name, does}], systems?: [string], apps?}}` | as today; `systems` become `apps` (http(s) string: web app; other string: desktop app named by it) |
| `GET /mission/api/team` | | `{size, members: [{member_id, name, agent_no, state ("not_sent" \| "request_sent" \| "expired" \| "pending" \| "joined"), node_id?, expires_at?}]}` |
| `PUT /mission/api/team` | `{members: [{member_id?, name}]}` | the same as GET; removing a pending or joined member is E_CONFLICT |
| `POST /mission/api/terminal` | `{node, command}` | `{request_id, node, command, state: "awaiting_approval", expires_at}` |
| `POST /mission/api/terminal/<id>/decide` | `{decision ("approve" \| "deny")}` | `{request_id, state ("running" \| "denied")}`; a second decision or another login is E_CONFLICT |
| `GET /mission/api/terminal` | `?after=<request_id>` | `{rows: [{request_id, node, command, by, state ("awaiting_approval" \| "running" \| "done" \| "denied" \| "expired" \| "refused" \| "failed"), exit_code?, output?, truncated?, bytes?, duration_ms?, decision?, at}]}` (last 50, output at most 32 KiB) |
| SSE `/mission/api/stream` | event `terminal` | `{request_id, state}` per change |

### Assist patches (the page applies them, nothing else does)
`mission`: `{objective?, sub_objectives?: [string], roles?: [{name, does}], systems?: [string]}`. `team`: `{size?: number, members?: [{name}]}`. `operate`: always `null`. Unknown keys are dropped; strings are at most 2000 characters, arrays at most 20 items.

### Static pages (`/mission/static/`)
`welcome.html`, `mission-setup.html`, `team.html`, `operate.html` (each with an empty `#flow-slot` that T213 fills), `assist-panel.mjs` (`mountAssist`), `stage-bar.mjs` (`mountStageBar`, `stageOf`), `terminal.mjs` (`mountTerminal`), `flow-nav.mjs` (`mountFlowNav`). Canvas embed: `/canvas/?pane=<node>%00<pane>&embed=1`.

## Test commands
`cd aux && pnpm --filter @trellis/mission test` (also runs the static page tests through the shims), `pnpm --filter @trellis/canvas test`, `pnpm --filter @trellis/fleet test`, `pnpm --filter @trellis/aux-node test`; core as `scripts/ci.sh` (gofmt, vet on both OS, test, build, `bash scripts/core_size.sh`); `python3 scripts/api_compat.py` after any `core-api.json` or `aux-api.json` change.
