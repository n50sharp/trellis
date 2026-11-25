# Plan 015: The new UI flow: Welcome, Mission setup, Team, Operation with a real terminal (sprint 15)

## For Cheng (plain words)

**What you get.** Four screens, in your order and your layout, in the Trellis look (not the mockup colours):

1. **Welcome.** Your name, the AI provider (Nous Research is picked for you, with its model), the AI key. The key is stored safely and never shown again.
2. **Mission setup.** The main objective, the smaller objectives (the planner makes at least one step for each), who is involved, and which systems or apps. Everything else we have today (area, scope, working window, success criteria, constraints, interests) is under "More details". On the right is the Agent Chat. It is the real agent now, not canned answers: it suggests, and you press "Apply suggestion". It never changes anything by itself.
3. **Team.** How many people. Each person is one machine with its own agent ("Agent #1", "Agent #2"). Press "Send request" and you get the install line for that person's machine; the row goes from "Request sent" to "Joined" when the machine arrives (and you approve it).
4. **Operation.** Setting-up, Apprentice, Operator, Supervisor along the top (Apprentice is today's Advisor, only renamed), the live view of the app running on the machine (two of them if you want), the Terminal, the Agent Chat. The mission list, Stop, the approval cards, alerts and the audit list are all still there.

**The terminal.** You pick a machine and type a command. Nothing happens until you press Run on that command. Then it runs on that machine under the agent's account, with the same rules as the agent, a time limit and an output limit. Every command, who approved it and the result (success or failure, how big, how long; not the output text) is written in the audit list. Stop and the "never do this" rules still win, even after you press Run. Please do not type passwords into it: the command line is recorded.

**How it fits with today.** The old first-run page stays and is linked, and the old mission page too. The Welcome page is now the first screen after the link. The "Tailscale key" question moves to the Team page, because only adding a machine needs it.

**Size.** 44 points, 24 cards, four waves (set-up and back end; pages; wiring and one live run; finish). It adds about 1,300 lines to the core (44,590 of 50,000 today), so there is room. Eight of the 24 cards go to agy (the plain pages), the rest to claude.

**One thing I found that matters.** Today the agents are only allowed to talk to Anthropic and OpenAI. Nous would be refused. The sprint adds the five provider addresses to the shipped rules (one small change) so the default provider works.

**Questions for you** (the sprint can start on my recommended answers, as with the last plans: "start" = yes to all):
1. **Where should the Tailscale key be asked?** Recommended: on the Team page, once, the first time you send a request. (Alternative: on Welcome with the AI key.)
2. **When the rules say "ask" for a command, does your Run click count as the answer?** Recommended: yes. Rules that say "never" still block it. Nothing is ever run without your Run click.
3. **Terminal on Windows (ryzen).** The agent launcher on Windows may need extra platform code to run one command as the agent account. Recommended: build it in this sprint (about 150 more core lines, still in budget) because ryzen is your demo machine; card T195 tells us on day one, and card id T190 is kept free for it.
4. **The join request.** The mockup says "enter name or email, a request is sent". Recommended: name only; you copy the install line to that machine yourself. E-mail sending can come with Telegram, later.
5. **The old pages.** Recommended: keep both (linked), remove them in the admin-pages sprint once you are happy. (Alternative: remove them now.)

## Size
**44 points, 24 cards** (new owner stories, not PRD stories; points count only what the code does not do yet: the Team page, the Mission setup page and the canvas reuse existing pieces, so they are cheaper than a blank page). Core estimate 660 lines (caps 820): at the x2 overrun 1,320 on top of 44,590 today (Windows count, `bash scripts/core_size.sh` at 0255a8e) = 45,910 of the 50,000 ceiling, with up to 1,500 more still to come from sprint-14 cards not merged yet (the check keeps this under the ceiling). The core part is what only the core may do: the vault key and the provider profile with a live reload, invite labels, running one approved command as the agent account, and the new contracts; the rest is aux and static pages.

| Wave | Cards | Points | What |
|---|---|---|---|
| 15.0 | T192-T201 (10) | 20 | T192 contracts and stubs first and alone; then provider setup and Nous policy, labelled invites, `term.run`, and the welcome, assist, mission-model, team, terminal (overlord) and terminal (minion) services |
| 15.1 | T202-T210 (9) | 17 | Welcome, Mission setup, Team, assistant panel, Operation, canvas embed mode, stage bar and Apprentice, terminal panel, terminal rows in the Audit tab |
| 15.2 | T211-T214 (4) | 7 | overlord wiring, minion wiring, pages wiring and flow bar, live e2e009 UI-flow subtests |
| 15.3 | T215 (1) | 0 | finish: stub grep, end-to-end wiring tests, flags, owner guide, size |

**Builder line:** 8 of 24 cards on t3-agy (T202 Welcome, T203 Mission setup, T204 Team, T205 assistant panel, T206 Operation, T207 canvas embed, T208 stage bar, T209 terminal panel) = 0.33; every other card on t3-claude (core/Go, the services, the terminal back end, the audit rows, the wiring cards, the e2e, the contracts and finish cards). `check()` asserts the share (0.25 to 0.35), that no agy card owns a core, packaging, scripts or schema file, and that no agy card owns an entry-point file.

**Wiring line (owner 25 Nov: "features built and unit-tested but never wired"):** every card carries a WIRED AT line and an ENTRY TEST line as in sprint 14; `check()` fails a card without both, a card whose owned entry test is not on its owns line, a card that owns no test file, and any card other than the contracts card and the wiring cards (T211 overlord, T212 minion, T213 pages and routes) that owns an entry-point file (`main.ts`, `fleet.ts`, `missions.ts`, `wire_services.ts`, `wire_ui_*.ts`, `web/routes.ts`, `trellisd/main.go`). T215 proves the wiring end to end from `main.ts` and from `trellisd` main.go and greps that no `STUB(T192..T215)` marker is left; T214 proves the flow live on the e2e009 rig.

**Lessons baked into every card body** (as sprint 14): wiring named and driven from the entry point; builders cannot read kanban comments, so the body carries every instruction; the owns line lists the tests next to the code and every entry-point file the card may touch; rework supersedes false learnings with `trail note --replaces`; accept lines run on Linux only. New this sprint: the owner's four mockups give content and layout only (the ember theme stays); static page tests need a shim under the mission package glob (`src/ui/*.static.test.ts`); the only gate any card may add is the terminal rule the owner asked for.

## Evidence (current-state map, main 0255a8e, 25 Nov)
Method as in sprints 12 to 14: `trail map`, `trail ask`, `trail skeleton`, grep, and opening the named lines. Each row is one element of the owner's mockups: what exists, what is missing, which card does it.

### 1. Welcome (mockup `1-welcome.html`)
| Element | Exists now | Missing -> card |
|---|---|---|
| "How should I address you?" | `setup.html` greets the tailnet login only (`owner-greeting`, `owner-login`; `aux/packages/mission/static/setup.mjs:235` GET `/ops/setup`) | a name field and storage (`welcome.json`) -> T196, T202 |
| LLM provider and model pickers | no UI. Provider lives only in files: `models.toml` (`aux/packages/aux-node/src/config.ts:515` `loadModelsCatalog`, `ModelSpec` line 22) and `egress.toml` (`core/internal/egress/config.go:72` `Load`; `core/cmd/trellisd/serve_egress.go`, read once at start). Adapters: `SupportedApi` = `anthropic-messages` and `openai-completions` (`aux/packages/agent-runtime/src/types.ts:6`) | presets as data, model entry and agent model writer -> T196; pickers -> T202 |
| AI key field, "stored in the vault, never echoed" | the vault exists (`core/internal/vault/vault.go` `Put/Rotate/Use`, `serve_vault.go`) and egress injects a key by profile secret; but `secret.put` is admin-only (`core/internal/api/api.go:136`) and `ctl secret put` reads stdin on the box (`core/cmd/trellisd/ctl_secret.go:49`): no owner path from the browser | `POST /ops/setup/provider` -> T193 (pattern: `handleSetupAuthKey`, `core/internal/fleetd/frontdoor_setup.go:138`) |
| Nous provider as the default | no code, test or doc names it as a provider (`grep -rniI nous` finds only the Hermes licence line, `docs/spec/01-prd.md:688`). And the shipped policy lets agents reach only `api.anthropic.com`, `api.openai.com`, `*.trellis.internal` (`policy/default.cedar:21-35`): the Nous host would be refused | preset (T196), policy hosts and golden cases (T193) |
| Egress profile reload | `egress.Handler.Refresh` only refreshes the redaction set (`core/internal/egress/egress.go:68`); profiles are loaded once | `SetProfiles` and the egress.toml writer -> T193 |
| Continue -> next screen; Welcome first at startup | the claim link redirects to `setup.html` (`frontdoor_setup.go:126`); no flow state | redirect (T193), `GET /mission/api/flow` (T196), flow bar and `/mission` forwarding (T213) |
| How Welcome and the first-run page fit | `setup.html`: owner, Tailscale auth key, install line, live join list, "Ready for operations" (`setup.html`, `setup.mjs`, routes `/ops/setup/*`) | decision 1 in spec.md: it stays as a legacy page; its pieces are imported by the Team page (T204); the auth key moves to Team |

### 2. Mission setup (mockup `2-mission-setup.html`)
| Element | Exists now | Missing -> card |
|---|---|---|
| 1 Main objective | `field-objective`, `goal-text` in `static/index.html:38-127`, built by `mission.mjs`; `MissionFields` in `mission/src/store/api.ts:33` | the new page -> T203 |
| 2 Sub objectives, "seed the plan steps" | no field. Create fires the planner right away (`aux-node/src/missions.ts:362`, draft -> planned); `planningPrompt` knows objective, criteria, scope, constraints, window, apps, minions (`plan/turn.ts:51-77`), not sub objectives | `sub_objectives` on `mission_created`, planner prompt block -> T192, T198 |
| 3 User roles (stored as planner context) | none | `roles`, planner prompt block -> T192, T198 |
| 4 Systems / applications -> apps | `apps` today: `app-source`, `app-id`, `app-target` (`index.html:90-100`); schema `mission_created.apps` = web origin or desktop {app_id, source, command} | `systems` -> `apps` mapping -> T198 |
| "More details" fold with today's fields | area/asset, scope, window from/to/tz, success criteria, constraints, interests exist (`index.html:54-118`) | the fold -> T203 |
| Agent Chat on the right (real overlord agent) | the mission chat is a log of mission messages and steering (`mission/src/chat/api.ts`); the overlord agent runs turns only for the planner and the judge (`aux-node/src/wire_turns.ts` `RunTurnFn`) | assist service -> T197; panel -> T205 |

### 3. Team (mockup `3-team.html`)
| Element | Exists now | Missing -> card |
|---|---|---|
| Team size counter, member rows, "Agent #n" | none | `team.json` service -> T199; page -> T204 |
| Join request | install line with OS tabs: `POST /ops/setup/install-line` (`frontdoor_setup.go:175`), `BuildInstallLine` (`core/internal/fleetd/invite.go:63`); invites are unlabelled single-use tokens (`core/internal/registry/registry.go:339` `MintInvite`, `used_by` kept at line 356) | label on the invite, `fleet.invites` -> T194 |
| Status Request sent -> Joined | live join list `GET /mission/api/machines` (`mission/src/ops/machines.ts`), polled by `setup.mjs`; approve route `POST /ops/setup/approve/{node_id}` (`frontdoor_setup.go:198`) | state derived from labelled invites + node state -> T199; page -> T204 |

### 4. Operation (mockup `4-operation.html`)
| Element | Exists now | Missing -> card |
|---|---|---|
| Stage bar Setting-up / Apprentice / Operator / Supervisor | modes `advisor`, `operator`, `supervisor` with chip and control (`static/mode.mjs` `MODES`, `MODE_LABELS`; `GET/POST /mission/api/<id>/mode`); mission states `draft -> planned -> running ...` (`mission/src/store/states.ts`) | label rename and `stageOf` -> T208 |
| Main Canvas | live pane view: canvas app (`aux/packages/canvas/static/app.mjs`, `/canvas/`), Live tab (`static/tabs-live.mjs`); `canvasHref` builds `/canvas/?pane=` (`static/chat.mjs:17`) but `app.mjs` never reads it | `?pane=` and embed mode -> T207; frames -> T206 |
| Canvas 2 | none (one canvas page) | T206 (two frames), T207 |
| Terminal | the agent's own `shell` tool exists inside the agent process (`aux/packages/tools/src/terminal.ts`, policy `exec.run` in `tools/src/policy.ts:53`); `proc.launch` runs agents only (`core/internal/proc/proc.go` header); approvals today cover pane actions and escalations (`fleetd/canvas.go:286`); no owner-run command path | `term.run` -> T195; fleet kinds and events -> T192; overlord service -> T200; minion handler -> T201, T212; panel -> T209; audit rows -> T210 |
| Agent Chat | see Mission setup | T197, T205 |
| Kept: mission list/picker, Stop, approval/confirm/recommendation cards, alerts, audit tab | `index.html:19` (picker), `stop.mjs`, `tabs-approvals.mjs`, `confirm-card.mjs`, `recommend-card.mjs`, `counts.mjs`, `audit-tab.mjs`, `tabs.mjs` registry | mounted on the new page -> T206 |

### Reused, not re-counted
Ember theme and `.card`; `setup.mjs` helpers (auth key step, OS tabs, copy, join polling, approve); `RunTurnFn` and the JSON-reply-with-repair pattern; `Missions.create`, `planMission`, `planEdit`; the vault and egress key injection; the agent launch path, sandbox and accounts; Cedar `exec.run` rules and the stop switch; ledger replication of minion events; the Audit projection; the tab registry; the static test shims.

## Found while mapping (recorded for the orchestrator)
1. **The default policy blocks the default provider.** `policy/default.cedar:21-35` permits agent `net.request` only to `api.anthropic.com`, `api.openai.com`, `*.trellis.internal`. e2e009 adds its own per-agent permit (`core/e2e/e2e009/rig_test.go` `modelEgressConfig`), which hides it. T193 adds the five provider hosts and golden cases.
2. **Egress profiles are loaded once.** A key and a profile written after start have no effect until a restart; T193 adds a reload (`egress.Handler.SetProfiles`).
3. **`/canvas/?pane=` is a dead link.** Built by `chat.mjs:17`, never parsed by `app.mjs`; T207.
4. **Create plans immediately and only a planned mission can be edited** (`missions.ts:362`, `plan/fanout.ts` `planEdit`), so "Setting-up" is the states draft and planned; and "seed the plan" cannot append steps at create: the sub objectives go into the planner prompt (each gets a step) and the owner edits in the plan editor as today.
5. **The core redacts log lines and flight-recorder snapshots, not event payloads** (`core/internal/api/api.go:284-285,428`, `audit.go:94-112` redact on read). A typed command could carry a vault value into the ledger, so T192 redacts `terminal_*` payloads on append.
6. **There is no core path that runs one command as an agent account.** `proc.launch` is for agents only; T195 adds `term.run` on the same launcher and sandbox. On Windows it may need extra platform code (open decision 3).
7. **The mission package test glob is `src/**/*.test.ts`**, so static page tests need a one-line shim in `src/ui/` (as `ops/setup.static.test.ts` does); every page card owns its shim.

## Decisions taken for the build (no owner input needed; recorded)
- D1. Four new pages next to the old ones; a flow state decides where `/mission` goes; the flow bar links the four.
- D2. The key travels browser -> core front door -> vault; aux never sees it. Provider presets are data.
- D3. The assistant is a no-tools session of the overlord agent; it returns suggestions only.
- D4. A member's state is derived from labelled invites and the registry; nothing is stored twice.
- D5. Sub objectives and roles go to the planner as prompt blocks; systems become the existing `apps`.
- D6. The terminal gate is per command and per owner click; no remembered approvals; SOPs never pre-approve.
- D7. Ledger holds the command (redacted) once, the decision, and the result facts; output text stays in aux memory for the page only.
- D8. Apprentice is a label; the stored value stays `advisor`.
- D9. Prototype mode, desktop only: normal path plus a few tests per card.

## Orchestrator list (0 points)
- O15a. Before wave 0: sprint 14 merged through T189; re-measure `bash scripts/core_size.sh`; the owner's answers to the five questions above (the sprint can start on the recommended ones).
- O15b. After T192 merges: create the rest of wave 15.0 (`--create --wave 15.0 --skip T192`). Before wave 15.1: check T195's `.sf/result.json` for the Windows answer; if it says Windows needs platform code, create the follow-up card under id T190.
- O15c. Run e2e009 on the live rig with `TRELLIS_E2E_UI_FLOW=1` (U1 to U5) after T214.
- O15d. Windows lane on ryzen: Welcome and key on a fresh overlord, a Team request answered by ryzen, canvas embed, one terminal command on ryzen (approve, deny, forbid, stop).
- O15e. Update the Obsidian codemap notes for the changed operating facts (new state files `welcome.json`, `assist.json`, `team.json`; `egress.toml` written by the core; the route `POST /ops/setup/provider`; the first screen after the claim link) and bump `verified_commit`; then the owner's exit test (spec.md scenario 9).
