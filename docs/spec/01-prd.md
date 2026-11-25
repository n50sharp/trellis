# Trellis Harness: Product Requirements (PRD)

| Field | Value |
|---|---|
| Version | v0.6.6 |
| Date | 2026-11-25 |
| Status | v0.1 approved by Cheng 2026-11-20 ("Ok to start the architecture and screen design"); v0.2 applies his changes; v0.3 adds the App Canvas to E16; v0.4 adds the desktop shell; v0.5 moves the browser extension to R2 and adds tier-0 API read (R3) |
| Owner | Cheng (Ngom) |
| Author | ChiefEngineer (kanban `t_c13e5309` for v0.1, `t_4af2ac00` for v0.2, `t_6699d192` for v0.3, `t_8f8b005a` for v0.5) |
| Next step | Architecture (`03-architecture.md`) and detailed design (`05-design.md`); dev3 calibrates the two new stories. Story points calibrated by Scrum Master (dev3), see `02-story-points.md` |

### Changelog

| Version | Date | Change |
|---|---|---|
| v0.6.6 | 2026-11-25 | Sprint 14 planned (`specs/013-fleet-safety-tail`, the fleet and safety tail): no story, priority, release or point changes. Recorded for the stories it builds: E10-S03's third criterion (scope-widening changes can require a second approver) is not built in release 1, by the owner's standing order "ignore all the risk, too much safeguards" (one owner click publishes); E34-S01 is checked against the neighbour services the owner lists as data (`coexist.json`), never a hard-coded app; E24-S08's Windows-minion half needs a second Windows machine (plan 013 owner question 2). The kit also adds the signed aux bundle to the release and stages it from both install lines (found while mapping: the install lines installed the core only), counted as AUX-PKG (3, not a PRD story). |
| v0.6.5 | 2026-11-25 | Trust modes first, any-screen next release, per Cheng after reviewing the Trellis pitch deck (Command Governance, "Graduated Trust with Tamper-Evident Accountability"): "put the three trust mode first, any-screen next release". New epic **E37 Command governance: graduated trust modes**, all MVP, "(new, owner request)" CE estimates: E37-S01 mode per mission and per minion, ledgered and shown (8), E37-S02 Advisor mode (8), E37-S03 Operator mode (8), E37-S04 Supervisor mode with SOP allowlists (5), E37-S05 audit-ready mission ledger view (5); 34 points, planned as sprint 13 (`specs/012-trust-modes`, 31 points after built credit). Any-screen control is release 2: E16-S16 (Windows virtual desktop) R3 → R2 (points unchanged), E16-S08 stays R2, and the E16 / E36 design notes say so (desktop and native consoles, camera walls). The old sprint 13 moves to sprint 14 and sprint 14 to 15 (`docs/plan-ui-setup-first.md`). Totals recomputed by `scripts/prd_totals_only.py`. |
| v0.6.4 | 2026-11-23 | Tabs, per Cheng ("for the main page and side panel, have tabs so that we can extent with other features like the earlier designs"): E36-S04 adds a tab shell on the overlord main page and both side panels with a tab registry (id, label, surfaces, order, render), so later features and plugins (E33 / ADR-008) add tabs without touching the shell; first tab = the mission view; page tabs Mission, Live, Findings, Machines, Approvals, Schedules, Memory, Self-change, Settings; overlord panel Tasks, Live, Findings, Approvals; minion panel My tasks, Steps, Live, Notes; in sprints 9-10 only Mission/Tasks, Live and Findings are real. E36-S04 8 → 13; E36-S08 moves the old screens into those tabs (sprint 13, points unchanged). Sprint-10 cards T109 and T113 grow (`specs/009-missions/tasks.md`, still 18 cards). Totals recomputed by `scripts/prd_totals_only.py`. |
| v0.6.3 | 2026-11-23 | Mission layout, per Cheng ("For the overlord (full page) a kanban boards to track the tasks assigned, a chat board below the kanban board. For the side panel overlord, show only the current assigned tasks status and chat board. For the minion only have side panel showing the assigned tasks to him and a chat board."): E36-S04 = overlord full-page task kanban (To do, Assigned, In progress, Needs you, Done) with the mission chat below, overlord side panel (current tasks with status plus chat), minion side panel only (its tasks plus chat); E36-S05 = the mission chat is the main interaction (one conversation owner/overlord/minions; alerts and approvals are chat messages with buttons, no separate panel; reuses E28 steer, E29 notifications, the fleet channel and the ledger; new only `mission_msg` and fleet kind `task.steer`); E36-S09 wording. Points and release labels unchanged; sprint-10 cards reshaped in `specs/009-missions/tasks.md` (18 cards). |
| v0.6.2 | 2026-11-23 | Missions app-agnostic and able to change code to meet the mission, per Cheng ("the god eye view is an example, it not the final product. Trellis need to be adaptive to all type of apps and missions. That why i asked for a canvas and the ability to change code to meet the mission"): a mission task carries an app record (source web pane or virtual desktop); E36-S01..S04, S07, S12 reworded; new **E36-S16** (capability gap → change proposal, 3) and **E36-S17** (one approve card, roll out to the mission's minions, continue, recorded in the report, 5), both MVP; E16-S07 and E16-S08 R3 → R2 (points unchanged). Sprint fit in `specs/009-missions/plan.md`. Totals recomputed by `scripts/prd_totals_only.py`. |
| v0.6.1 | 2026-11-23 | Sequencing and release labels, per Cheng ("Straight after this sprint: the mission core in sprints 9-10, then the Windows minion and the rest"): E36-S01..S06, S08, S09 move R2 → MVP (60 points; points unchanged); S02 and S05 acceptance trimmed to the lean core (simple capability match; approve via the sprint-8 approval, no co-signature). Sprints 9-10 = mission core plus E31-S01, E31-S02, E13-S01, E18-S06 pulled forward; old sprints 9-11 become 11-13 (`specs/009-missions/plan.md`, `tasks.md`). Totals recomputed by `scripts/prd_totals_only.py`. |
| v0.5.1 | 2026-11-23 | Planning note, no story change: per Cheng ("build a small working slice of app control first (about 1 sprint; the rest shifts back by one)") sprint 8 builds 44 R2 points of E16 early (S01, S02, S03, S04, S05, S09, S10, S11, S15, S17, slice parts; `specs/008-app-control-slice`); old M2 sprints 8 to 10 become 9 to 11; release labels, points and totals unchanged (221 stories, 1092 points, rechecked by `scripts/prd_totals_only.py --check`). |
| v0.5 | 2026-11-23 | Two decisions by Cheng (2026-11-23): (1) **Trellis browser extension moved to R2** (E16-S18, "Move the Chrome extension to release 2"; he tried hermes-browser-extension and finds its app control very useful); points kept at 8, scope unchanged. (2) **Tier-0 API read added to R3** ("Yes, add it to release 3"), from `docs/27-research-api-anything.md` section 5: new E16-S19 (tier-0 API read over core egress, 5), E16-S20 (learned read ops in app-driver skills, 3), E16-S21 (api-anything re-check spike, 2), all "(new, CE estimate)"; 0-point wording in E16-S02 and E16-S07; ADR-007 note in `03-architecture.md`. Totals recomputed by `scripts/prd_totals_only.py` (also now counting E16-S17 and E16-S18, added 2026-11-22 without a totals run): 221 stories, 1092 points (MVP 629, R2 346, R3 117); about 14, 8 and 3 sprints at 48 points. |
| v0.4 | 2026-11-21 | **Desktop app now in scope**, per Cheng ("would like it to have desktop version included"). The web dashboard stays the primary UI and the only one the node serves; a desktop shell (Tauri, wrapping the same dashboard over the tailnet) is added as an owner-side client, planned for R2 with App Canvas. Shell scope: native window and tray, approval and takeover notifications, pairing to the overlord, and opening local files and folders for the owner; agent-driven apps still run on the node and are shown on the App Canvas. Epic and stories (E35) are not yet written or sized: to be done in R2 planning; totals below are unchanged until then. Replaces the "no desktop app" default. |
| v0.3 | 2026-11-20 | **App Canvas** for E16, per Cheng ("canvas to show the apps running in the browser and the actions on it"). The pane is viewed and driven on an HTML canvas fed by browser screencast frames, with an action overlay, step timeline, replay, takeover on the same canvas, a fleet canvas board, and a virtual-desktop source for the fallback (architecture ADR-007, flow 6.7, A10; design section 10). E16-S03, S04, S06, S08 refined (IDs and points kept). New stories E16-S09 to E16-S16, all "(new, CE estimate)": 7 in R2 (36 points), 1 in R3 (8 points). E16 stays in R2/R3: the canvas has nothing to show until E16-S01 and S02 exist, and those need the MVP sandbox, vault, ledger and policy first. Totals recomputed by `scripts/prd_totals.py`: 216 stories, 1069 points (MVP 629, R2 333, R3 107); about 14, 7 and 3 sprints at 48 points. |
| v0.2 | 2026-11-20 | Cheng's changes applied. (1) **Linux and Windows both in MVP**; a Windows overlord must be possible. E05-S03 and E24-S03 moved R2 to MVP; new MVP stories E05-S10 (Windows helper channel, containment and network fence, 8) and E24-S08 (Windows overlord, 5), both "(new, CE estimate)". (2) **macOS moved to R3 "Could"** (E05-S04, E24-S04), not a non-goal: the stories keep their IDs and points so the work is not lost. (3) **New requirement 4.7**: implementation languages are decided from the capabilities in ADR-001 (`03-architecture.md`); Cheng accepted Go core + TypeScript aux on 2026-11-20. (4) Open questions Q1-Q8 are now **decisions** (section 6): Q4 answered by change 1, the others as recommended. Section 5 totals recomputed by `scripts/prd_totals.py`: 208 stories, 1025 points (MVP 629, R2 297, R3 99). Story IDs unchanged. |
| v0.1 | 2026-11-20 | First draft, 34 epics, 206 stories, calibrated by dev3 (commit `76b2bd6`, points merged in `7703a8a`). |

**How to read this.** Section 3 is the capability catalog: one epic per capability, each with user stories, acceptance criteria and story points (calibrated by the Scrum Master). Epics E01 to E18 are Cheng's 18 capabilities, numbered as he numbered them. Epics E19 to E34 are capabilities I added, each with a one-line reason. This document states *what* and *how well*; it does not choose components. Where research recommends a component (for example NATS or Cedar), I mention it only as a pointer for the architecture phase, never as a requirement.

**Research inputs** (all in `research/`, read in full for this draft):

| Key | File | Used for |
|---|---|---|
| H | `hermes-analysis.md` (Hermes Agent @ `ae2a81ccc00`) | Loop, tools, skills, plugins, memory, compaction, cron, kanban, profiles, security |
| P | `pi-analysis.md` (Pi @ `edfe6b2`) | Event model, session log, compaction, extensions, durable tasks, MCP, code mode, telemetry |
| N | `fleet-network-security.md` | Discovery, single overlord, join, transport, policy engine, OS isolation |
| M | `memory-context-selfmod.md` | External memory, context algorithm, self-modification, embedded apps, observability |
| F | `prior-fleet-art.md` | Squads v1/v2, Overlord app, SubjugateWay, Trellis role-agent spec, pitfalls, owner preferences |

Citations look like `[H§6]` (file H, section 6). `prior-fleet-art.md` was missing when this task was approved and landed while I was drafting (commit `b2a1c8b`); it was read in full and is cited as F. Research tags such as [UNVERIFIED] carry over: a story built on an unverified fact has a spike or a target, not a promise.

---

## 1. Summary

1. Trellis Harness is one self-contained application that runs on every machine in a private fleet: one install is the **overlord**, all others are **minions**.
2. Each install hosts a main agent that can spawn subagents, works through CLI and a web dashboard, and has built-in memory, skills, plugins, tools, chat, cron and model choice.
3. Agents run as normal, non-admin OS users inside their own workspace. Anything outside needs an approval, decided by policy or by a human, and recorded in a tamper-evident ledger.
4. Minions find the overlord on Tailscale, join without a human click, and then use one reliable, signed channel for all traffic; the overlord keeps a fleet-wide memory that every minion learns from.
5. The harness improves itself: agents propose changes to skills or to the changeable part of the app, the overlord gates and approves them, and a small core that agents cannot change installs, verifies and rolls back each change.
6. **Missions are the main screen (E36, 2026-11-23).** The owner gives a high-level goal in plain words; the overlord plans it into tasks and assigns them to minions; each minion works in the app its task names (any web app in an E16 pane, any desktop app on an E16 virtual desktop, all on the App Canvas) and reports progress, findings and evidence; the mission view tracks state, surfaces alerts and judges whether the goals were achieved. The build/schedules/approvals screens are the supporting console, not the focus.

## 2. Problem, goals, non-goals, users

### 2.1 Problem

The fleet today runs on Hermes profiles on one host plus the Squads bolt-on for other machines. Research and lived experience show five gaps:

- **No real privilege boundary.** Hermes profiles share one OS account and one process; its own security doc says the OS is the only boundary, and its approval layer is a heuristic [H§11, H§15]. Pi says the same: "no security boundary" by default [P§3.6]. Squads v2 accepted that an agent can approve its own offer [F§1].
- **No native fleet.** Hermes kanban, cron, delegation and state are single-host [H§21.4]; Pi has no fleet story [P§14.4]. Squads added a fleet on the side with its own app, gateway and link, at a high setup cost [F§3].
- **Memory is small, split and not shared.** Hermes built-in memory is 2.2k + 1.4k characters, one external provider at a time [H§5]; the fleet runs three disjoint stores and has no fleet memory [M§1.1].
- **Context is not truly immutable, and there is no tiered handover.** Hermes soft-archives mutable rows and has no daily or weekly rollup [H§6, H§21.5]. A missing limit and a missing context compiler cost 146 tool calls and about 11.3M input tokens for one edit (2026-10-21) [M§2.2, F§2].
- **Self-update is fragile.** Hermes spends about 22k lines replacing the code that runs the updater [H§17]; fleet lessons record repeated breakage after updates (fleet-shared-lessons).

### 2.2 Goals

| ID | Goal | Measured by (target) |
|---|---|---|
| G1 | One harness, two roles: identical install on overlord and minion | Role is a setting; same artifact per OS |
| G2 | Agents are unprivileged by construction | Agent writes outside workspace fail at OS level in 100% of tested cases |
| G3 | Zero-human join that is still secure | A fresh minion joins in under 60 s after the install line, with no click |
| G4 | Nothing is lost, everything is findable | Needle-after-compaction recall at or above 90%; hash chain verifies |
| G5 | Small live context | New session starts with at most about 3k tokens of handover plus retrieval |
| G6 | Safe self-improvement | Every change passes a gate the proposer cannot edit; failed changes roll back automatically |
| G7 | One place to see and steer the fleet | Overlord dashboard shows every node's health within 2 s of an event |
| G8 | Low owner attention | Routine join, low-risk approvals and rollouts need no human action |

### 2.3 Non-goals (v0.1 to R3)

- Multi-tenant SaaS, billing, or accounts for outside customers. One owner, one private network.
- More than one overlord per network, or automatic overlord election (a false failover is worse than a short outage [N§3]).
- A desktop app that replaces the web dashboard, or runs the agents on the owner's PC. A desktop shell around the dashboard is IN scope from v0.4 (R2, epic E35 to be written); the node still serves the web UI.
- macOS before R3. macOS stories (E05-S04, E24-S04) are R3 "Could" by owner decision (2026-11-20).
- Supporting every chat platform Hermes supports. CLI, web, and one messenger first [H§8].
- Reimplementing Hermes or Pi in full, or depending on Pi Gen 2 (Chord/Durable) code, which is experimental [P§0, P§7].
- Letting any agent change the core, the gate pack, or the audit ledger.
- Running untrusted third-party apps with the agent's own credentials.

### 2.4 Users and personas

| Persona | Who | Needs | Authority |
|---|---|---|---|
| **Owner** | Cheng. Runs the fleet, sets goals, reviews milestones | One-line setup, no passwords, short UI text, cards not tables, evidence over claims, minimal attention [F§4] | Full. The only one who may sign core releases and widen policy |
| **Overlord agent** | The main agent on the overlord install | Fleet view, task queue, approval decisions within policy, fleet memory curation, change review | Approves what policy lets it approve; never acts as the human on human-only items |
| **Minion agent** | The main agent on a minion install, plus its subagents | A workspace, tools, memory, tasks from the overlord, a way to ask for more rights | Anything inside its workspace; everything else by approved escalation |
| **Other humans** | Approvers, viewers, operators the owner invites (for example a second approver for two-person actions) | Approve or deny from dashboard or phone, see status, take over a task | Exactly the role the owner grants; every action audited |
| **Builders** (secondary) | Dev, Dev2, Dev3, ChiefEngineer | Clear specs, stable interfaces, testable criteria | None at runtime |

Glossary:
- **overlord**: the one Trellis Harness install per private network that coordinates the fleet (written "Trellis overlord" where it could be confused). Not related to the VAOS Overlord (Squads) app.
- **minion**: every other Trellis Harness install; it joins the overlord and does the work.

Terms: **Core** = the small part agents cannot change. **Aux** = the changeable application the core starts and restarts. **Ledger** = the append-only, hash-chained record of events. **Escalation** = an agent's request to do something outside its workspace.

---
## 3. Capability catalog

Story table columns: **ID** (stable, `Exx-Syy`), **Story**, **Acceptance criteria** (testable), **Pri** (Must/Should/Could), **Rel** (MVP/R2/R3), **Pts** (Fibonacci, calibrated by dev3; "(was N)" shows the v0.1 first estimate; "(new, CE estimate)" marks a v0.2 story not yet calibrated). "Target" next to a number means a design target to test, not a measured fact.

### E01 [OWNER 1] CLI and web dashboard

Every capability is reachable from a CLI and from a web dashboard, and both are thin clients of one local API and one event stream, so there is never a feature only one client has. Hermes proves "one backend, many thin clients" [H§13]; Pi's RPC mode gives the command/event shape [P§3.5, P§13.14].

| ID | Story | Acceptance criteria | Pri | Rel | Pts |
|---|---|---|---|---|---|
| E01-S01 | As the owner I want one `trellis` CLI with the same commands on overlord and minion so that I learn one tool | • Same artifact and command set on both roles; role-only commands say "overlord only" and exit non-zero<br>• Every command supports `--json`<br>• Error output names the cause and one fix hint | Must | MVP | 5 |
| E01-S02 | As a builder I want a local API plus one event stream that both CLI and dashboard use so that the clients never drift [P§3.5, P§2] | • Every dashboard action maps to a documented API call<br>• One documented, versioned event vocabulary (agent, turn, message, tool events) [P§2]<br>• Contract test: CLI and dashboard show the same state for 20 scripted actions | Must | MVP | 13 (was 8) |
| E01-S03 | As the owner I want the overlord to serve the web dashboard over the tailnet only so that it is never public | • Dashboard reachable from tailnet devices; not reachable from a non-tailnet interface<br>• Minion views are served through the overlord; minions open no inbound port [N§1, F§3] | Must | MVP | 8 |
| E01-S04 | As the owner I want to run any CLI command against a named minion through the overlord (`--on <minion>`) so that I do not log in to each machine | • `trellis --on m-xxx status` returns that minion's status within 3 s (target)<br>• Uses the fleet channel (E12), not SSH | Should | R2 | 3 |
| E01-S05 | As a local operator I want a loopback-only dashboard on a minion so that I can see that machine when the overlord is down | • Binds 127.0.0.1 only<br>• Read-only when the overlord is unreachable, except pause and kill | Should | R2 | 3 |
| E01-S06 | As the owner I want shell completion and built-in help for every command so that I do not need docs open | • Completion for bash, zsh, PowerShell<br>• `trellis help <cmd>` lists flags and one example | Could | R3 | 2 |

### E02 [OWNER 2] Built-in, extensible memory, skills and plugins

Prompt-resident curated memory, Hermes-compatible skills that agents can write, and a plugin system for tools, hooks and providers. Keep Hermes' formats and lifecycle; fix its weaknesses (in-process full-trust plugins, one memory provider, no skill retrieval) [H§3, H§4, H§5, H§21.6, H§21.8].

| ID | Story | Acceptance criteria | Pri | Rel | Pts |
|---|---|---|---|---|---|
| E02-S01 | As an agent I want a small curated memory (my notes, my user's profile) in my prompt so that key facts are always present [H§5a] | • Character budget per file, enforced by the write tool<br>• Snapshot frozen at session start, not rebuilt mid-session (cache stable)<br>• Writes scanned for injection and exfiltration patterns; refused with reason | Must | MVP | 3 |
| E02-S02 | As an agent I want skills in the SKILL.md format (Hermes and Agent Skills compatible) with only name and description in the prompt so that skills cost few tokens [H§3, P§3.4] | • A Hermes skill directory loads unchanged (`SKILL.md`, `scripts/`, `references/`, `templates/`)<br>• Body loaded on demand by a tool; `/skill-name` injects as a user message<br>• A skill dropped from context by compaction leaves a reload marker [H§3] | Must | MVP | 5 |
| E02-S03 | As an agent I want to create and patch my own skills so that I keep what I learn [H§3] | • Create, patch, write-file, archive actions; delete of a pinned skill refused<br>• Archive, never delete; backup before any bulk change<br>• Every skill write is a ledger event (E08) | Must | MVP | 2 (was 3) |
| E02-S04 | As the owner I want a skill lifecycle (usage counters, active, stale, archived, pins) run on a schedule so that skills do not pile up [H§3] | • Counters for use, view, patch, last activity<br>• Stale after 14 days and archived after 30 days by default (configurable)<br>• Pinned skills never change state | Should | R2 | 5 |
| E02-S05 | As an agent I want skills found by meaning, not only by a flat list, so that hundreds of skills still work [H§3 weakness] | • Skill search over E03 store returns the right skill in the top 3 for 18 of 20 test queries (target)<br>• Prompt index can be limited to the top N relevant skills | Should | R2 | 3 |
| E02-S06 | As a builder I want a plugin manifest plus `register(ctx)` for tools, hooks, model providers, memory providers and channels, with one precedence rule, so that extending is predictable [H§4] | • One discovery order, documented, same for every plugin kind<br>• A plugin cannot replace a built-in tool unless the owner opts in<br>• Plugin API is versioned; loading a plugin built for an unknown major version fails with a clear error | Must | MVP | 8 |
| E02-S07 | As the owner I want non-bundled plugins to run in a separate process as the agent's OS user, with declared capabilities, so that a bad plugin cannot take over the harness [H§4, H§21.8] | • Default isolation is out-of-process; in-process only for bundled plugins<br>• Manifest declares capabilities (tools, network, files); undeclared use is denied and logged<br>• A crashing plugin does not crash the agent | Must | R2 | 8 |
| E02-S08 | As the owner I want plugins reloaded as a complete set on an explicit command, with a per-plugin failure report, so that one broken plugin keeps its old version [P§7, P§13.15] | • Reload never happens on file save<br>• Report lists loaded, failed (kept old) and removed plugins | Should | R2 | 5 |
| E02-S09 | As a builder I want a memory-provider interface (retain, recall, reflect, forget, export) with several providers active at once so that memory is extensible [H§5b, M§1.2] | • Built-in store (E03) is itself a provider<br>• Two providers active in one test; recall merges results with provenance<br>• Recalled text is fenced as context, never treated as user input [H§5b] | Must | MVP | 5 |

### E03 [OWNER 3] Built-in external memory: fast, scalable, persistent

A memory store outside the prompt, on every node, with hybrid keyword and vector search, scoped and time-aware items, and provenance back to the ledger. Research recommends a single-file embedded store per node and a server database on the overlord [M§1.1, M§1.3]; that choice belongs to architecture.

| ID | Story | Acceptance criteria | Pri | Rel | Pts |
|---|---|---|---|---|---|
| E03-S01 | As an agent I want hybrid keyword plus vector search over my memory so that I find facts by words and by meaning [M§1.1, M§1.4] | • p95 recall latency at or below 200 ms with 1M chunks on a minion (target)<br>• Keyword-only search still works with embeddings off<br>• No committed item lost after `kill -9` of the process | Must | MVP | 8 |
| E03-S02 | As the owner I want a local, pinned, versioned embedding model so that memory works offline and stays consistent [M§1.4] | • Model id, dimension and quantisation stored on every vector row<br>• Changing the model starts a background re-embed; queries use the newest complete generation<br>• Licence of the default model recorded (open item from M§7 Q6) | Must | MVP | 5 |
| E03-S03 | As an agent I want memory items to carry scope (node, project, fleet), sensitivity (public, internal, secret), validity times and source event ids so that I know where a fact came from and whether it still holds [M§1.2, M§1.3] | • A contradicting fact closes the old one (sets valid-to) instead of deleting it<br>• Every item links to at least one ledger event<br>• Items marked secret are never returned to another node | Must | MVP | 3 (was 5) |
| E03-S04 | As an agent I want memory tools (`recall`, `remember`) and automatic retrieval each turn so that relevant facts arrive without me asking [M§2.3] | • Automatic retrieval injects at most 5 items and at most 3k tokens into the current turn, never into the cached prefix<br>• Trivial prompts ("ok", "thanks") skip retrieval [H§5b] | Must | MVP | 3 |
| E03-S05 | As the owner I want memory export and per-item forget so that I can move or correct memory | • Export to a documented JSON format and re-import losslessly<br>• Forget writes a tombstone; item disappears from recall; ledger chain still verifies | Should | R2 | 3 |
| E03-S06 | As a builder I want adapters for outside memory systems (Mem0, Letta, Zep, Hindsight) behind the provider interface so that we can try them without lock-in [M§1.2] | • At least one adapter passes the provider contract test suite<br>• Adapter can be enabled per node or per fleet | Could | R3 | 5 |

### E04 [OWNER 4] Built-in tools and tool use

A registry of tools with schemas, availability checks, caps and timeouts; a useful built-in set; safe parallel execution; tool search to keep prompts small. Hermes registry shape [H§2], Pi exposure tiers and queues [P§2, P§3.3].

| ID | Story | Acceptance criteria | Pri | Rel | Pts |
|---|---|---|---|---|---|
| E04-S01 | As a builder I want each tool registered with schema, availability check, required env, result-size cap and timeout so that tools are uniform [H§2] | • A tool whose availability check fails is hidden from the model<br>• Results above the cap are truncated with a marker; error bodies capped<br>• Tool schema text never names tools from other toolsets [H§2] | Must | MVP | 3 (was 5) |
| E04-S02 | As an agent I want built-in tools for files (read, write, edit, search), shell, processes, web fetch and search, todo and clarify so that I can work on day one | • Every tool runs as the agent's OS user and inside its workspace (E05)<br>• Tool output over 8k tokens is stored as a blob; the model sees head, tail and an expand handle [M§2.3]<br>• Each tool has a contract test | Must | MVP | 8 |
| E04-S03 | As an agent I want independent tool calls run in parallel with results returned in call order so that work is fast and deterministic [P§2] | • Parallel by default; a tool can declare sequential<br>• Results always appear in source order | Should | MVP | 3 |
| E04-S04 | As an agent I want a loop guard that notices identical calls repeated 3 times so that I do not spin [H§1, H§2] | • Third identical (tool, args, result) produces a notice; fifth halts the turn (defaults configurable)<br>• Guard decisions are ledger events | Must | MVP | 2 |
| E04-S05 | As an agent I want automatic file checkpoints before file-changing turns and a rollback command so that mistakes are undoable [H§16] | • Snapshot taken once per turn before the first write; invisible to the model<br>• `trellis checkpoints rollback <id>` restores files; does not touch the user's own git repo | Should | MVP | 5 |
| E04-S06 | As an agent I want tool exposure tiers (direct, deferred, hidden) and a tool-search tool so that large toolsets do not bloat my prompt [P§3.3, P§13.8] | • With 100 tools registered, the prompt carries only direct tools plus the search tool<br>• Search returns the needed tool in the top 3 for 18 of 20 test queries (target) | Should | R2 | 5 |
| E04-S07 | As an agent I want a sandboxed code mode that calls tools from a short script so that tool-heavy work uses few tokens [P§6] | • Script can call only injected tools; no file, network or process access of its own<br>• Every nested call still passes the guardrail check (E10)<br>• Time and memory limits enforced | Could | R3 | 8 |

### E05 [OWNER 5] Agent profile, own OS account, workspace boundary

A workflow to create an agent profile (persona, role, model, skills, tools) that maps to one non-admin OS user, one home, one workspace and one process. Inside the workspace the agent may do anything; outside it, every action is an escalation decided by policy or a human and executed by a privileged helper the agent cannot control [N§7, H§11, H§21.1-2].

| ID | Story | Acceptance criteria | Pri | Rel | Pts |
|---|---|---|---|---|---|
| E05-S01 | As the owner I want to create an agent profile (name, role, persona, model, skills, toolsets) from CLI or dashboard so that a new agent takes one step | • One command or one form creates the profile, the OS user, the workspace and the service<br>• One profile = one OS user + one home + one process; no in-process multiplexing [H§11]<br>• Profile appears in the dashboard within 5 s (target) | Must | MVP | 5 |
| E05-S02 | As the owner I want each agent to run as a standard (non-admin) OS user on Linux with a private workspace so that the OS enforces the boundary [N§7.1] | • User is not in sudo, adm, docker or equivalent groups<br>• Agent process uid equals that user; workspace mode 0700<br>• A write outside the workspace fails with a permission error (test suite of 20 paths) | Must | MVP | 5 |
| E05-S03 | As the owner I want the same agent-user model on Windows so that my Windows minions are equally safe [N§7.1] | • Local user outside Administrators, no interactive logon<br>• Workspace ACL allows only the agent and SYSTEM<br>• Passes the same 20-path test as E05-S02 | Must | MVP | 13 (was 8) |
| E05-S04 | As the owner I want the same agent-user model on macOS [N§7.1] | • Standard user, hidden from login; workspace owned by that user<br>• Passes the same 20-path test | Could | R3 | 8 (was 5) |
| E05-S05 | As the owner I want a sandbox inside the workspace and a network fence so that the agent reaches the network only through the harness [N§7.1] | • Direct outbound connections from the agent user fail; harness-mediated requests succeed when policy allows<br>• The Tailscale daemon socket and harness keys are not reachable from the sandbox<br>• `doctor` reports which sandbox mechanism is active, and fails loud if none | Must | MVP | 8 |
| E05-S06 | As an agent I want to request an action outside my workspace (install a package, restart a service, write a path, open a port) with a justification so that I can finish my task [N§7.3] | • Requests are typed operations with validated arguments; free-form shell outside the workspace is always human-approved<br>• Policy permit runs now, forbid denies, no match asks the overlord (E10)<br>• Agent gets the result or the denial reason in the same turn or as a later event | Must | MVP | 8 |
| E05-S07 | As the owner I want approved escalations executed by a privileged helper bound to the exact approved action so that an approval cannot be reused or altered [N§7.3, F§2] | • Grant is signed, single-use, time-boxed, and bound to a digest of operation, resolved binary, binary hash, args and working dir<br>• Helper runs its own copy of the action with fixed env, timeout and output cap; transcript goes to the audit ledger (E22)<br>• If the overlord is unreachable, the request waits until its TTL; nothing runs unapproved | Must | MVP | 13 (was 8) |
| E05-S08 | As the owner I want profile export, import and delete so that agents can move or retire cleanly [H§11] | • Export scrubs secrets<br>• Delete removes the OS user and service, and archives the home (archive kept unless purged) | Should | R2 | 3 |
| E05-S09 | As the owner I want role templates (for example dev, researcher, writer) so that new agents start with sensible skills and limits | • At least 4 templates shipped; a template sets toolsets, skills, budgets and policy defaults | Could | R3 | 3 |
| E05-S10 | As the owner I want the Windows privileged-helper channel, process containment and network fence to match Linux so that a Windows agent is fenced the same way [N§7.1, N§10 S7, F§3] | • Broker IPC is a named pipe whose DACL admits only the agent SID; the core verifies client SID and pid on every call<br>• Agent process tree runs in a Job Object (kill-on-close, memory and process caps)<br>• Per-user outbound firewall block: a direct connection from the agent user fails while a core-mediated request succeeds, with Defender and Bitdefender active (spike N S7) | Must | MVP | 8 (new, CE estimate) |

### E06 [OWNER 6] Chat, cron jobs and model selection

Chat with any agent; schedules with correct missed-run and at-most-once behaviour; model choice per agent, session, job and task, with separate cheap models for background work [H§7, H§12, P§1].

| ID | Story | Acceptance criteria | Pri | Rel | Pts |
|---|---|---|---|---|---|
| E06-S01 | As the owner I want to chat with any agent from CLI or dashboard, with streaming, attachments and resumable sessions, so that talking to the fleet is easy | • First streamed token shown within 1 s of the provider's first token (target)<br>• Sessions listed, searchable (E08) and resumable after a restart<br>• Files attach into the agent's workspace | Must | MVP | 8 |
| E06-S02 | As the owner I want cron jobs (interval, cron expression, one-shot, time zone) with per-job model and skills so that agents work on schedule [H§7] | • Next run is advanced before dispatch, so a crash never double-fires (at most once) [H§7]<br>• Grace and catch-up window for missed runs; behaviour documented<br>• Run history and output per job visible in CLI and dashboard | Must | MVP | 8 |
| E06-S03 | As the owner I want job chaining and a pre-run data script so that one job can feed another [H§7] | • Job B can receive job A's last output<br>• A no-agent script mode runs only the script and stores its output | Should | R2 | 3 |
| E06-S04 | As the overlord agent I want to own schedules and assign them to minions so that fleet schedules live in one place [H§7 verdict] | • A job targets a minion; the minion runs it and reports back<br>• If the minion is offline, the run is marked missed, not silently dropped | Should | R2 | 5 |
| E06-S05 | As the owner I want to pick the model per agent, per session, per cron job and per task, from a catalog with context window, price and capabilities, so that I control quality and cost [H§12, P§1] | • `/model` in chat and a model field on agent, job and task<br>• Catalog shows context window, prices and whether tools and reasoning are supported<br>• Change takes effect on the next turn and is a ledger event | Must | MVP | 5 |
| E06-S06 | As a builder I want two wire adapters first (OpenAI-compatible and Anthropic), with local models through the OpenAI-compatible one, so that most providers work early [H§12, P§1] | • Both adapters pass one shared streaming and tool-call test suite<br>• A local OpenAI-compatible server (for example Ollama) works with no code change | Must | MVP | 5 |
| E06-S07 | As the owner I want a separate model lane per background task (compaction, curation, guardian, search) so that side work is cheap and does not disturb the main cache [H§12] | • Each lane has its own model, provider and fallback setting<br>• Lane calls are attributed separately in cost reports (E20) | Should | MVP | 3 |
| E06-S08 | As an agent I want safe hand-off between providers mid-session so that switching models does not break the conversation [P§1] | • Foreign reasoning blocks dropped; text and tool calls kept<br>• Switch test across both adapters passes | Should | R2 | 2 |

### E07 [OWNER 7] Always-on runtime, event hooks and event-driven workflows

The harness never sleeps: it starts at boot, restarts on crash or hang, and resumes interrupted work. A hook bus lets code observe or intercept events, and owner-defined rules turn selected events into workflow steps [M§3.2, M§5.4, P§8, H§4].

| ID | Story | Acceptance criteria | Pri | Rel | Pts |
|---|---|---|---|---|---|
| E07-S01 | As the owner I want the harness to start at boot and restart on crash or hang so that it is always on [M§3.2, F§3] | • Starts at boot on each supported OS, with no logged-in user<br>• Crash restarts with backoff; a hang is detected by a liveness heartbeat from the main loop (not a timer thread) within 60 s (target)<br>• Crash-loop budget leads to quarantine and an alert, not an endless loop | Must | MVP | 5 |
| E07-S02 | As an agent I want interrupted work to resume after a restart so that a crash costs minutes, not the task [P§8, H§21.9] | • Every unit of async work is a durable record with an owner and resume path<br>• Submissions carry a request id; a retried submit returns the same result<br>• Tools declare whether replay is safe; unsafe tools are not replayed blindly | Must | MVP | 8 |
| E07-S03 | As a builder I want a hook bus with observers (async, cannot block) and interceptors (sync, deadline, declared fail-open or fail-closed) so that extensions cannot silently break the loop [M§5.4, H§4] | • About 15 initial events (session, turn, tool, compaction, memory write, change, deploy, health, takeover)<br>• Payloads carry a schema version<br>• An interceptor that misses its deadline follows its declared mode; test proves both modes | Must | MVP | 5 |
| E07-S04 | As the owner I want outside events (webhook, file change, fleet event, schedule) to enter the bus so that agents react to the world [P§12 gap, H§18] | • Authenticated webhook endpoint on the tailnet<br>• File-watch trigger inside a workspace<br>• Each received event is a ledger event | Should | R2 | 5 |
| E07-S05 | As the owner I want rules of the form "event pattern, then action" (run an agent with a prompt or skill, notify, pause, create a task) editable in the dashboard so that selected events become workflows [M§5.4] | • Rules are data, versioned, with enable and disable<br>• A dry-run shows which past events a rule would have matched<br>• Rule firings are ledger events with a link to the action taken | Should | R2 | 8 |
| E07-S06 | As the owner I want multi-step workflows (steps, conditions, approval gates, retries) built from rules so that longer processes run unattended | • A workflow of at least 3 steps with one approval gate runs end to end in a test<br>• A failed step retries per policy, then parks with a reason | Could | R3 | 8 |
| E07-S07 | As the owner I want maintenance jobs (curation, consolidation) to run when the node is idle so that they do not compete with real work [H§3] | • Idle gate (default 2 h idle, configurable) and minimum interval | Could | R2 | 2 |

### E08 [OWNER 8] Immutable, archived context and live-context management

Every event is kept forever in an append-only, hash-chained ledger. The model sees a *view*: a stable cached prefix, small summary capsules, a verbatim tail and on-demand retrieval. Compaction adds derived records and never deletes. Daily and weekly handover capsules keep new sessions small [M§2, H§6, P§3.1, P§3.2].

| ID | Story | Acceptance criteria | Pri | Rel | Pts |
|---|---|---|---|---|---|
| E08-S01 | As the owner I want every event (messages, tool calls, results, approvals, changes) appended to a hash-chained ledger that agents cannot edit so that history is complete and tamper-evident [M§2.3, M§3.4] | • `trellis ledger verify` detects any changed, removed or reordered entry<br>• Only the core writes; the agent-facing API is append and read only<br>• No committed event lost after power loss (fsync policy documented and tested) | Must | MVP | 8 |
| E08-S02 | As an agent I want my live context built as a view with a stable prefix and an append-only suffix so that prompt caching works [H§1, M§2.2] | • Between compactions, each request's prefix is byte-identical to the previous one (automated test)<br>• Cache-read ratio at or above 70% on a 50-turn scripted session (target)<br>• Mid-session additions ride user or tool messages, never a prompt rebuild [H§1] | Must | MVP | 5 |
| E08-S03 | As an agent I want compaction that prunes old tool output first, then writes a summary capsule with constraints quoted verbatim, an identifier index and a pointer to search, so that I lose nothing that matters [H§6, P§3.2, M§2.3] | • Deterministic prune runs before any model call; a deterministic fallback summary exists if the model call fails<br>• Capsule records the event range it covers and can be expanded back to raw events<br>• Summary frame states that tools remain active and the latest user message wins [M§2.1] | Must | MVP | 8 |
| E08-S04 | As an agent I want to search, expand and grep all past sessions, including compacted parts, without a model call so that history is findable [H§5c, M§2.3] | • `history.search`, `history.expand`, `history.grep` tools; results grouped by capsule with event ids<br>• Automation sessions ranked below human sessions [H§5c]<br>• Search over 1M events returns in at most 500 ms p95 (target) | Must | MVP | 5 |
| E08-S05 | As the owner I want daily and weekly handover capsules made on schedule so that a new session starts small and informed [M§2.3] | • New session context = week capsule + day capsule + last session capsule (about 3k tokens, target) + retrieval<br>• Handover has a "next actions" section and does not resume work unless the latest user message asks [M§2.3]<br>• Handover jobs run on the background model lane (E06-S07) | Must | MVP | 5 |
| E08-S06 | As a builder I want a needle-after-compaction test in CI so that context quality cannot regress silently [M§2.3] | • 20 facts planted in a 300k-token synthetic session, compacted three times; at least 18 answered via view or search (target 90%)<br>• Test runs in CI and nightly on each node | Should | MVP | 3 |
| E08-S07 | As an agent I want compaction started in the background before the limit so that I never wait for it [P§3.2, P§8] | • Background compaction starts below the threshold and lands at the next turn boundary<br>• No turn blocks on compaction in the scripted test | Could | R2 | 3 |
| E08-S08 | As the owner I want to redact a ledger entry (for example a leaked secret) without breaking the chain so that I can fix mistakes [M§2.3] | • Redaction is a tombstone event plus erasure of the content key; chain still verifies<br>• Redacted content no longer appears in search, views or exports | Should | R2 | 5 |
| E08-S09 | As the owner I want old ledger segments moved to cold storage but still searchable so that disks do not fill | • Segments older than N days (configurable) compressed or moved; search still finds them, slower | Could | R3 | 3 |

### E09 [OWNER 9] Fleet discovery on the local network (Tailscale)

Minions find the overlord on the tailnet and verify it before trusting it. mDNS does not cross a tailnet, so discovery uses Tailscale's own peer list and identity, plus a realm check [N§2].

| ID | Story | Acceptance criteria | Pri | Rel | Pts |
|---|---|---|---|---|---|
| E09-S01 | As a minion I want to find the overlord by its Tailscale role tag and verify its realm identity so that I never talk to an impostor [N§2] | • Discovery uses the tailnet peer list and identity lookup, not multicast<br>• Minion rejects a peer whose realm id or key does not match what it pinned at join<br>• Works across subnets on one tailnet (spike N S1 on Linux and Windows; macOS in R3) | Must | MVP | 5 |
| E09-S02 | As a minion I want to reconnect by the cached overlord identity when discovery fails so that a Tailscale hiccup does not orphan me [N§2] | • Cached (node key, realm id, epoch, last address) used first on reconnect | Should | MVP | 2 |
| E09-S03 | As the owner I want a tailnet policy template (role tags, grants, tests) and a check that my tailnet matches it so that setup is right first time [N§2] | • Template shipped with tests (minions cannot reach each other; only the overlord ports are open)<br>• `trellis doctor` reports mismatches with the exact fix | Must | MVP | 3 |
| E09-S04 | As the owner I want the overlord to list tailnet devices that could join so that adding a machine is obvious | • List shows joined minions and online, not-yet-joined devices with a "copy install line" action | Could | R2 | 2 |

### E10 [OWNER 10] Safeguards and guardrails, rules editable online

A deterministic policy engine decides every tool call, escalation, egress and join: permit, forbid, or ask. Rules are edited in the dashboard, tested before publish, signed, versioned and pushed to every node. Model-based checks may only raise risk, never grant [N§6, H§2, F§2].

| ID | Story | Acceptance criteria | Pri | Rel | Pts |
|---|---|---|---|---|---|
| E10-S01 | As the owner I want a deterministic policy check on every tool call, escalation, network request and join, with three outcomes (permit, forbid, ask), so that guardrails are predictable [N§6.2] | • No matching rule means ask, never silent allow<br>• 20 golden cases separate permit, forbid and ask correctly (spike N S5)<br>• Decision time p99 at or below 5 ms on a minion (target) | Must | MVP | 8 |
| E10-S02 | As the owner I want to edit rules in the dashboard through a structured form, with a raw-rule tab for admins, saved as drafts, so that I change guardrails without a deploy [N§6.3] | • Form covers paths, binaries, network endpoints, packages, operation types and scopes<br>• Draft is not live until published<br>• Owner-facing text is plain; full rule id in a tooltip [F§4] | Must | MVP | 8 |
| E10-S03 | As the owner I want publish to validate the rules, run golden tests, sign a versioned bundle and push it to every node so that a bad rule never goes live [N§6.3] | • Any flipped golden test blocks publish and shows which case flipped<br>• Each node verifies signature and version, swaps atomically and acks the bundle hash; dashboard shows nodes not yet on the latest version<br>• Scope-widening changes can require a second approver (E30) | Must | MVP | 5 |
| E10-S04 | As the owner I want a diff between rule versions and one-click rollback so that I can undo a change quickly | • Rollback republishes an old version as a new version (versions only go up) [N§6.3]<br>• Every publish and rollback is an audit event with who and why (E22) | Must | MVP | 3 |
| E10-S05 | As the owner I want a small hard-line list (for example wiping the disk, disabling the harness) and a denial circuit breaker so that obvious accidents stop even before policy [H§2] | • Hard-line actions blocked even if a rule permits them<br>• After 3 denials in a row the agent is told to stop and ask (default) | Must | MVP | 3 |
| E10-S06 | As the owner I want content from web pages, tool output, other agents and memory recall marked untrusted, and memory or skill writes scanned for injection, so that injected text cannot steer approvals [H§5a, M§4.3] | • Untrusted content is tagged in the model's input<br>• Scan rejects the test set of known injection patterns in memory and skill writes<br>• No approval can be granted on the basis of text from untrusted content alone | Must | MVP | 3 |
| E10-S07 | As the owner I want standing orders (pre-approved, bounded actions with expiry) so that routine work does not wait for me [F§2] | • A standing order has scope, limits and an expiry; expired orders stop matching<br>• Actions run under a standing order are audited with its id | Should | R2 | 3 |
| E10-S08 | As the owner I want node-local overrides that can only add restrictions so that a minion cannot loosen fleet policy [N§6.3] | • A local rule that would permit something the fleet bundle does not is rejected at load | Should | R2 | 2 |
| E10-S09 | As the owner I want an optional model-based guardian that can turn "permit" into "ask" but never "ask" or "forbid" into "permit" so that soft checks add safety without risk [N§6.2, H§2] | • Guardian output can only raise risk; a test proves it cannot grant<br>• Guardian runs on the background model lane | Should | R2 | 3 |
| E10-S10 | As the owner I want to dry-run a draft policy against the last N days of recorded actions so that I see its effect before publishing | • Report lists actions whose outcome would change, grouped by rule | Should | R2 | 5 |

### E11 [OWNER 11] One overlord per private network

Exactly one active overlord per realm. Tailscale cannot enforce "one holder per tag", so the harness adds a signed realm identity, a monotonic epoch that fences old overlords, probe-before-start and self-demotion [N§3].

| ID | Story | Acceptance criteria | Pri | Rel | Pts |
|---|---|---|---|---|---|
| E11-S01 | As the owner I want to choose overlord or minion role at install, and the overlord to create its realm identity once and keep it so that identity never changes by accident [N§3, F§1] | • Realm id, realm key and epoch 1 created on first start only; restarts reuse them (Squads v1 key-regeneration flaw prevented)<br>• Role change requires an explicit command and is audited | Must | MVP | 3 |
| E11-S02 | As a minion I want every overlord command and policy signed with realm and epoch so that I ignore anything from an old or foreign overlord [N§3] | • Messages with a lower epoch or another realm are rejected and logged<br>• Highest epoch seen is persisted on the minion | Must | MVP | 8 (was 5) |
| E11-S03 | As the owner I want a second overlord install to detect the first and stay standby, or refuse if it belongs to another realm, so that there is never a split fleet [N§3] | • Same realm found: start as standby (no joins, no commands)<br>• Foreign realm found: refuse unless an explicit force flag is typed at the console<br>• A cloned overlord with a lower epoch demotes within 60 s (spike N S6) | Must | MVP | 5 |
| E11-S04 | As the owner I want the dashboard to alert on a foreign overlord or two signers with the same epoch so that I can fix it | • Minions seeing two signers go read-only and raise an alert naming both nodes | Should | MVP | 2 |
| E11-S05 | As the owner I want to promote a standby by hand, and every restore to bump the epoch, so that deliberate takeover is safe [N§3] | • `promote-standby` bumps epoch; minions follow the higher epoch<br>• A restore without an epoch bump is refused | Should | R2 | 3 |

### E12 [OWNER 12] Seamless, secure join and one fleet channel

A minion asks to join; the overlord approves it by policy with no human click; the minion then holds short-lived credentials and one reliable, signed, outbound-only channel for status, tasking, approvals, requests and code bundles. Research recommends a message broker with durable queues (NATS JetStream) as the channel [N§4, N§5]; the choice is for architecture, the requirements are below.

| ID | Story | Acceptance criteria | Pri | Rel | Pts |
|---|---|---|---|---|---|
| E12-S01 | As a minion I want to send a signed join request that the overlord approves automatically by checking my Tailscale identity, tag and policy so that joining needs no human [N§4.2, F§2] | • Join from install line to working channel in under 60 s (target)<br>• Outcomes approve, quarantine or deny, each with a logged reason<br>• Identity read from the Tailscale daemon, never from a client-supplied header [N§1] | Must | MVP | 8 |
| E12-S02 | As the owner I want a new minion to get only view and pause/kill scopes so that joining grants nothing dangerous [N§4.2, F§1] | • Wider scopes need a separate approval (policy or human)<br>• Effective scope shown per minion in the dashboard | Must | MVP | 3 |
| E12-S03 | As a minion I want short-lived credentials renewed automatically over the channel, and key rotation, so that a stolen credential expires fast [N§4.3] | • Channel credential life about 1 h and client cert about 24 h (targets), renewed before expiry<br>• Minion key rotated every 90 days by default; new key signed by old<br>• Credentials stored where only the privileged helper can read them, not the agent user [N§4.5] | Must | MVP | 5 |
| E12-S04 | As the owner I want to revoke a minion and have it cut off within 60 s, and a reinstall unable to reclaim its id without the old key, so that removal is final [N§4.4] | • Revoked minion disconnected within 60 s (spike N S3)<br>• Reinstall with a new key appears as a new minion flagged as duplicate hostname | Must | MVP | 5 |
| E12-S05 | As the overlord I want a reliable channel with durable per-minion queues, at-least-once delivery with dedupe, request-reply and broadcast, opened outbound by minions only, so that no message is lost and minions never listen [N§5, F§3] | • No acknowledged command lost on a hard power cut of the overlord (spike N S8)<br>• Minion opens no listening port (verified by port scan)<br>• Duplicate deliveries are dropped by message id | Must | MVP | 13 |
| E12-S06 | As the overlord I want every message (status, heartbeat, tasking, approval, request, policy, code bundle) in one signed envelope with realm, epoch and message id so that a compromised relay cannot forge traffic [N§5.3] | • Every message kind in one documented, versioned schema with one error enum shared by both ends [F§3]<br>• Contract tests run against the real peer, not a fake [F§3]<br>• Unknown or unsigned messages are rejected loudly, never dropped silently | Must | MVP | 5 |
| E12-S07 | As an agent I want to send and receive large files (code bundles, artifacts) over the channel with SHA-256 checks so that code moves safely [N§5.1] | • Up to 64 MB per object (target) in chunks<br>• Receiver rejects any object whose hash does not match | Must | MVP | 3 |
| E12-S08 | As a minion I want a local outbox that holds my outgoing messages while disconnected so that nothing is lost offline [N§5.2] | • Outbox survives restart; drains in order on reconnect; dedupe prevents doubles | Must | MVP | 3 |
| E12-S09 | As the owner I want a single-use join token (15 min, bound to hostname) for devices that cannot carry the tag so that edge cases still join [N§4.1] | • Token works once; expired or reused token denied and logged | Should | R2 | 2 |
| E12-S10 | As the owner I want optional hardware attestation (TPM or Apple) for selected scopes so that high-trust scopes need real hardware [N§4.1] | • A minion failing attestation is capped at view scope | Could | R3 | 5 |

### E13 [OWNER 13] Fleet-wide memory

The overlord keeps a fleet memory built from minions' events and lessons. Minions push events idempotently; promotion to fleet scope is a proposal, redacted first; the overlord consolidates and minions pull curated memory. Secret items never leave their node [M§1.3].

| ID | Story | Acceptance criteria | Pri | Rel | Pts |
|---|---|---|---|---|---|
| E13-S01 | As the overlord I want minions to push their ledger events to me idempotently so that I have the fleet's history (scope per decision Q5: events replicate, secret items never) [M§1.3] | • Push resumes from the last acknowledged sequence after any outage; no duplicates<br>• Items marked secret are never pushed<br>• Sync lag visible per minion (E18) | Must | MVP | 5 |
| E13-S02 | As a minion agent I want to propose a lesson or fact for fleet memory, with a redaction pass first, so that others learn from me safely [M§1.3] | • Promotion is a proposal event, never a direct write<br>• Redaction removes secrets, tokens and policy-listed patterns; a test set of 20 secrets is fully removed<br>• Overlord accepts or rejects with a reason | Must | MVP | 5 |
| E13-S03 | As a minion agent I want to pull curated fleet memory since my last version and use it in recall so that I benefit from the fleet [M§1.3] | • Pull is incremental by version<br>• Recall marks fleet items as such and ranks them by scope weight | Must | MVP | 5 |
| E13-S04 | As the overlord agent I want a scheduled consolidator that dedupes, merges and supersedes fleet facts (never deletes) so that fleet memory stays clean [M§1.2] | • Contradicted facts closed with valid-to and a supersedes link<br>• Consolidation runs on the background model lane and reports adds, merges and invalidations | Must | R2 | 8 |
| E13-S05 | As the owner I want fleet memory to scale to about 10M vectors with re-embedding on model change so that it grows with the fleet [M§1.1, M§1.4] | • Recall p95 at or below 300 ms at 10M vectors on the overlord (target)<br>• Re-embed runs in the background; queries use the newest complete generation | Should | R2 | 8 (was 5) |
| E13-S06 | As the owner I want a fleet memory browser (search, provenance, invalidate) in the dashboard so that I can see and correct what the fleet learned | • Each item shows source node, source events, validity and who approved it<br>• Invalidate is audited and propagates on the next pull | Should | R2 | 5 |

### E14 [OWNER 14] Self-modification shared through fleet memory, approved by the overlord

Agents propose changes to themselves on a risk ladder: memory (T0), skills, prompts and config (T1), aux code (T2). Core (T3) is never changed by an agent. Every T1 and T2 change is a signed proposal that passes a gate the proposer cannot edit, gets overlord approval, rolls out in stages with automatic rollback, and is recorded in fleet memory so others can adopt it [M§3, H§3, H§17].

| ID | Story | Acceptance criteria | Pri | Rel | Pts |
|---|---|---|---|---|---|
| E14-S01 | As the owner I want a risk ladder that fixes what an agent may change and who approves it (T0 memory, T1 skills/prompts/config, T2 aux code, T3 core never) so that self-change is bounded [M§3.3] | • Every change is classified before it is applied; unclassified changes are refused<br>• T3 changes from an agent are refused by the core, whatever the approval | Must | MVP | 3 |
| E14-S02 | As a minion agent I want to propose a T1 change (new or patched skill, prompt, in-schema config) that passes a local gate and goes to the overlord so that useful learning spreads [M§3.3, M§3.5] | • Proposal carries diff, rationale and source event ids<br>• Local gate (E21-S01) must pass before submit<br>• Approved change is recorded in fleet memory and other minions can adopt it by pull | Must | MVP | 8 |
| E14-S03 | As a minion agent I want to propose a T2 change to aux code as a patch bundle (diff, rationale, provenance, build hash, local gate report) so that I can improve the app itself [M§3.5] | • Bundle signed by the minion; build is reproducible on the overlord<br>• Change touches only allowlisted paths; others are refused at intake | Must | R2 | 8 |
| E14-S04 | As the overlord I want intake checks on every T2 bundle (allowed paths, static scan, dependency and licence check, rebuild) so that unsafe code never reaches review [M§3.5] | • Any failed check rejects the bundle with the reason<br>• Rebuilt hash must match the minion's build hash | Must | R2 | 8 |
| E14-S05 | As the owner I want T2 approval by policy plus a reviewer agent, and my co-signature for sensitive scopes (permissions, egress, secrets, observability, the approval path), so that the riskiest changes involve me (decision Q3) [M§3.3] | • Approval is a signed record bound to the bundle hash<br>• Sensitive-scope changes cannot activate without the human co-signature | Must | R2 | 5 |
| E14-S06 | As the owner I want approved changes rolled out canary first, then about 25%, then all, with automatic halt and rollback on regression so that a bad change hurts one node at most [M§3.5] | • Canary probation of 60 min or 50 tasks (targets) compares error rate, task success, tokens per task and latency with a control<br>• Regression halts rollout and rolls back the canary automatically<br>• Fleet-wide rollback publishes a higher version that points at the old content | Must | R2 | 13 (was 8) |
| E14-S07 | As a minion agent I want to find approved changes in fleet memory and opt out where my hardware or config is incompatible so that adoption is pull-based and safe [M§3.5] | • Opt-out recorded with a reason and visible to the overlord | Should | R2 | 3 |
| E14-S08 | As the owner I want agents to mine their own failures from the ledger and propose fixes so that the harness improves without being told [M§3.4, H§3] | • Weekly job lists top failure patterns and drafts at most 3 proposals<br>• Proposals go through the normal pipeline, never applied directly | Should | R2 | 5 |

### E15 [OWNER 15] Main agent, subagents, and the core/aux split

Each install has a main agent that spawns subagents as durable tasks. The application is split in two: a small **core** the agents cannot change (supervisor, verifier, ledger writer, privileged helper, control channel) and a changeable **aux** (agent loop, memory, tools, dashboard) that the core installs, starts, health-checks and rolls back [M§3.4, H§9, P§8, P§7].

| ID | Story | Acceptance criteria | Pri | Rel | Pts |
|---|---|---|---|---|---|
| E15-S01 | As a main agent I want to spawn subagents with goal, context, toolsets, role (leaf or orchestrator), depth cap, concurrency cap, budget and output schema so that I can split work [H§9] | • Leaf subagents cannot spawn, ask the user, write memory or schedule jobs [H§9]<br>• Depth cap (default 2) and concurrency cap (default 3) enforced<br>• Output validated against the schema with one retry; a child's result is never discarded | Must | MVP | 8 |
| E15-S02 | As a main agent I want subagents to be durable tasks that survive restart and report as events so that background work is never lost [H§9, P§8] | • Kill the process mid-run; the subagent resumes or reports failure after restart<br>• Parent is notified by event; children wait for parent done, not review [F§2] | Must | MVP | 5 |
| E15-S03 | As the owner I want the core to be small, frozen and signed, owning supervision, verification, the ledger writer, the privileged helper and the control channel, so that a bad aux cannot take the node [M§3.4] | • Agent user cannot write core binaries, keys or trust store (test)<br>• Core activates only aux builds with a valid approval signature<br>• Core size budget set in architecture (`03-architecture.md` §4.3) and tracked in CI | Must | MVP | 13 |
| E15-S04 | As the owner I want aux installed in two slots with an atomic switch, last-known-good record, probation and automatic rollback so that a failed aux update reverts by itself [M§3.4, H§17] | • Failed readiness, missed heartbeats or a crash loop flips back to last-known-good within 60 s (target)<br>• Aux keeps no state across restart outside the ledger and stores | Must | MVP | 13 (was 8) |
| E15-S05 | As a builder I want a stable, versioned, additive-only core API (ledger append and read, secret use, network request, health, release status, event emit) so that aux changes never need core changes [M§3.4] | • API versioned; removing or changing a call fails the compatibility test | Must | MVP | 5 |
| E15-S06 | As the overlord I want to reach a node's core when its aux is dead (status, fetch, stage, activate, rollback, quarantine) so that a broken node is still recoverable [M§3.4] | • With aux stopped, overlord gets status and can roll back | Must | MVP | 3 |
| E15-S07 | As the owner I want a core flight recorder (last minutes of events and aux error output) so that I can see why aux died [M§3.4] | • Downloadable from the dashboard for any node, also when aux is dead | Should | MVP | 3 |
| E15-S08 | As a main agent I want to send a subagent to a minion with the same call plus a target so that local and remote delegation look the same [H§9] | • Target field routes the task through the work queue (E31)<br>• Result returns as the same event shape as a local subagent | Should | R2 | 5 |

### E16 [OWNER 16] Embedded external web app, controlled by the agent

An external web app runs inside the harness in a browser on the node, shown live in the dashboard. The agent drives it with the cheapest reliable method first; a human can watch, take over and hand back. Research recommends a server-side browser and rejects webviews and iframes for this [M§4].

**App Canvas (v0.3, Cheng 2026-11-20).** The owner sees the app on an HTML canvas, not an iframe: the node's browser streams screencast frames, and a second layer draws what the agent does (cursor, clicks, the target it chose, what it typed, a lock while it waits for approval). Beside it, a numbered list of steps in plain words. A finished session replays like a video. Take over happens on the same canvas. A board shows every running app in the fleet as small live tiles. Apps that are not web pages (or are one big drawing surface) use a virtual desktop as the frame source, with the same viewer, overlay and timeline. Design: architecture ADR-007, flow 6.7, component A10; wire messages in `05-design.md` section 10.

| ID | Story | Acceptance criteria | Pri | Rel | Pts |
|---|---|---|---|---|---|
| E16-S01 | As an agent I want to open a web app in an isolated browser on my node so that I can use apps without an API [M§4.1] | • One browser profile per app; no shared cookies between apps<br>• Browser control port bound to loopback only, never the tailnet [M§4.3]<br>• Egress limited by policy (E10) | Must | R2 | 8 |
| E16-S02 | As an agent I want a tiered driver (page-provided tools, accessibility snapshot with stable refs, raw browser protocol) so that I act reliably with few tokens [M§4.2] | • Snapshot limited to interactive elements in the viewport by default; diff between actions<br>• A median snapshot uses at most 3k tokens on the test app set (target)<br>• For reads, tier 0 API read (E16-S19) is tried first; on drift or auth failure the driver falls through to page tools<br>• Page-provided tool descriptions treated as untrusted [M§4.2] | Must | R2 | 13 (was 8) |
| E16-S03 | As the owner I want to watch the app live on a canvas in the dashboard, with a control lease (agent, human, paused), so that I can see what is on screen and step in at any time [M§4.3] | • Frames from the browser screencast drawn on an HTML canvas, no iframe, so sites that refuse framing still show<br>• Adaptive quality: full view 10 to 15 fps on the tailnet, phone 2 to 5 fps (targets); frames flow only while someone watches<br>• Control lease with states agent, human, paused; input from the party without the lease is refused; who has control is always shown on the canvas<br>• Hand back gives the agent a fresh snapshot<br>• Frame latency at or below 500 ms on the tailnet (target) | Must | R2 | 8 |
| E16-S04 | As the owner I want every pane action recorded (tier, target, before and after snapshot hash, actor) so that I can audit what happened [M§4.3] | • Each action is a ledger event; screenshots stored as blobs<br>• The event also carries what the overlay and timeline need (point, target box, accessible label, plain-words step text), so live view and replay draw from the same record | Must | R2 | 3 |
| E16-S05 | As the owner I want irreversible actions in an app (pay, delete, send, accept terms) to need my approval so that the agent cannot do harm by mistake [M§4.3] | • Policy classes for irreversible actions; default ask<br>• Approval bound to the exact action | Must | R2 | 3 |
| E16-S06 | As the owner I want logins filled from the vault so that the agent never sees app passwords [M§4.3] | • Agent context and ledger never contain the secret value (test)<br>• Fields the vault filled are registered as mask regions for E16-S12 | Should | R2 | 3 |
| E16-S07 | As an agent I want app drivers packaged as skills so that how to use an app is learned once and shared [M§4.2] | • An app driver skill can be proposed as a T1 change (E14)<br>• An app driver skill may carry learned read ops (E16-S20) | Should | R2 | 3 |
| E16-S08 | As an agent I want a vision and virtual-desktop fallback for canvas or non-web apps so that apps with poor accessibility still work [M§4.1, M§4.2] | • Screenshot, click, type, key, scroll tools in an isolated virtual desktop (Linux: one virtual X display with a built-in VNC server on a local socket, run as the agent user)<br>• Shown on the same App Canvas with the same overlay, timeline, replay and takeover as web panes (one viewer, two sources)<br>• Same control lease and audit as web panes | Could | R2 | 8 |
| E16-S09 | As the owner I want to drive the app myself on the same canvas while I hold the lease so that taking over needs no second tool [M§4.3] | • Take over moves the lease to me through a core-served endpoint (aux cannot grant a human lease or forge human input)<br>• Mouse, wheel, keys and paste on the canvas reach the browser as browser-protocol input events mapped to page coordinates; phone: tap and on-screen keyboard<br>• Input is accepted only while I hold the lease; a dropped connection moves the lease to paused, never back to the agent<br>• My keystrokes are recorded as "typed N characters into <target>", never the characters | Must | R2 | 5 (new, CE estimate) |
| E16-S10 | As the owner I want an overlay on the canvas that shows each agent action as it happens (cursor and trail, click ripple, target box with its label, typed-text bubble, scroll arrow, navigation toast, a lock badge while an irreversible action waits for approval) so that I see what the agent did, not just the result [M§4.3] | • Overlay items are drawn in step with the frames (an item shows on the first frame at or after its time)<br>• Typed secrets show as ••••<br>• Each overlay item links to its step in the timeline (E16-S11) | Must | R2 | 5 (new, CE estimate) |
| E16-S11 | As the owner I want a numbered step timeline beside the canvas in plain words ("3. Typed the order number into Search"), with tier and result, so that I can follow and review a session without reading logs | • One step per pane action; tier shown as page tool, accessibility, raw or vision; result ok, failed or waiting<br>• Clicking a step jumps the replay to it (E16-S13); in a live session it highlights the step's overlay item | Should | R2 | 3 (new, CE estimate) |
| E16-S12 | As the owner I want secrets masked in every frame, overlay item and replay frame so that a vault-filled value is never visible on any screen or in stored evidence [M§4.3] | • Regions of vault-filled fields are painted over in the frame before it leaves the pane controller; the agent's own screenshots get the same mask<br>• If a mask region cannot be located, the whole frame is withheld ("secret on screen"), never sent unmasked (test)<br>• Replay blobs hold masked frames only | Must | R2 | 5 (new, CE estimate) |
| E16-S13 | As the owner I want to replay a finished pane session like a video, with the overlay redrawn, so that I have audit evidence without storing full video | • Keyframes every 10 s while the screen changes, plus frames just before, just after and after settling for each action, stored as blobs with a manifest (target at most 100 MB per busy hour)<br>• Scrub, play at 1x to 8x, jump to step<br>• Retention from `retention.toml` (default 30 days; frames of approved irreversible actions 365 days); an expired frame shows as "expired" and the ledger stays intact | Should | R2 | 5 (new, CE estimate) |
| E16-S14 | As the owner I want a canvas board that tiles every running app in the fleet as small live tiles (app, minion, who has control, current step) so that I can watch many at once and open one with a click [F§2] | • Tiles refresh at about 1 fps (target) and stop when the board is not visible<br>• A tile waiting for approval or held by a human is marked<br>• Click opens the full canvas (E16-S03) | Should | R2 | 5 (new, CE estimate) |
| E16-S15 | As the owner I want to watch and take over a pane on any minion from the overlord dashboard so that the canvas works fleet-wide while minions still have no listeners [N§5] | • Frames travel minion to overlord on non-durable live subjects of the fleet channel, signed, never through the durable streams or the outbox<br>• Human input and lease changes travel overlord to minion as core-signed messages bound to the lease<br>• Watching needs the viewer role; taking over needs approver or owner (E30) | Must | R2 | 8 (new, CE estimate) |
| E16-S16 | As an agent I want the virtual-desktop fallback on Windows (a separate non-admin desktop for the agent user) shown on the same canvas so that non-web apps work on Windows minions too | • Spike B3 picks the mechanism and passes with Defender and Bitdefender on `[UNVERIFIED approach]`<br>• Same tools, lease, masking and audit as E16-S08 | Could | R2 | 8 (new, CE estimate) |
| E16-S17 | As the owner I want the agent's panel docked beside the app in the dashboard (chat, numbered steps, approvals, take-over button), like a browser side panel, so that I work with the agent and the app on one screen [owner 2026-11-22] | • The pane layout is app canvas plus a resizable side panel; the panel shows the agent chat for that pane, the step timeline (E16-S11) and pending approvals (E16-S05)<br>• Take over / hand back from the panel moves the lease (E16-S09)<br>• Works for a pane on any minion (E16-S15) | Should | R2 | 5 (new, owner request) |
| E16-S18 | As the owner I want an optional Trellis browser extension with a side panel in my own Chrome so that the agent can work on web apps I already have open and logged in [owner 2026-11-22] [owner 2026-11-23: moved to R2] | • Opt-in per tab: the agent sees and acts only in tabs I attach; no access to cookies, history or other tabs<br>• Single-use 30-second pairing ticket to my node; same SAFE / APPROVAL / BLOCKED rules and sensitive-field refusal as panes; every action recorded like a pane action (E16-S04)<br>• Never enabled for background or scheduled work by default | Could | R2 | 8 (new, owner request) |
| E16-S19 | As an agent I want a tier-0 "API read" in the tiered driver that replays a learned read operation over core egress so that reads need no browser and few tokens | • Op learned from the pane's own CDP `Network` events (A10); GET and GraphQL queries only, never a write<br>• Replay goes through K6 `net.request`, so `NetConnect` policy, audit and redaction apply; no new listener<br>• Session cookies are referenced from the pane profile by the core, never present in aux, context or ledger (test)<br>• On drift or auth failure, falls through to tier 1 (page tools) and records the step as tier 0 failed<br>• Result tagged untrusted (E10-S06); timeline step shows tier "API" | Should | R3 | 5 (new, CE estimate) |
| E16-S20 | As an agent I want learned read ops stored as data files inside an app-driver skill so that one learning serves the fleet | • Op file format: request template + slots + extract + checks + example; refuses a live credential value at save (test with 20 secret formats from E19-S04)<br>• Op host must be the app's own https host<br>• Adding or repairing an op is a T1 change (E14) and passes the injection scan | Should | R3 | 3 (new, CE estimate) |
| E16-S21 | As the builder I want a spike that re-evaluates api-anything (latest release) in a throwaway VM with `API_ANYTHING_LOCAL_ONLY=1` and `maxTier 1` so that we know whether to reuse its spec format or bundled specs | • Report: read success on the Trellis test app set, Windows status, CI and release state, licence notice needed<br>• Decision recorded: reuse spec format / import specs as seed data / none<br>• Nothing installed on any fleet node | Could | R3 | 2 (new, CE estimate) |

Design note (2026-11-25, v0.6.5): **any-screen control is release 2** (Cheng: "put the three trust mode first, any-screen next release"). E16-S08 (vision and virtual-desktop fallback) and E16-S16 (its Windows form) are R2, together with desktop and native consoles as mission app sources and camera walls shown on the same canvas. In release 1 the agent drives web apps in the pane, and the trust modes (E37) govern those acts; the same mode gate is meant to sit in front of the desktop source when it lands.

Design input (2026-11-23): `docs/27-research-api-anything.md` in the harness workspace (tier-0 API read, E16-S19 to S21: borrow the idea, do not adopt the package).

Design input (2026-11-22): `docs/spec/notes/e16-from-hermes-browser-extension.md` (action vocabulary, stale-proof refs, snapshot budgets, SAFE/APPROVAL/BLOCKED classifier, single-use control tickets; MIT pieces may be ported with attribution).

### E17 [OWNER 17] Good UI and UX for all of the above

A dashboard and CLI that follow the owner's known preferences: one-line setup, cards not tables, short text, no drag-and-drop for state, one state map behind every count [F§2, F§4]. The UX spec (`ux.md`) is written after this PRD, per spec-to-ship.

| ID | Story | Acceptance criteria | Pri | Rel | Pts |
|---|---|---|---|---|---|
| E17-S01 | As the owner I want one navigation covering Fleet, Agents, Chat, Tasks, Schedules, Memory, Skills and Plugins, Policies, Approvals, Changes, Observability and Settings so that everything has a home | • Every epic's owner-facing feature reachable in at most 2 clicks from the home page<br>• `ux.md` maps each screen to story ids | Must | MVP | 5 |
| E17-S02 | As the owner I want a first-run wizard (create realm, copy install line, see first minion join) so that setup is guided [F§4] | • From a fresh overlord install to a joined minion without reading docs, in a usability test<br>• No password is ever asked [F§4] | Must | MVP | 5 |
| E17-S03 | As the owner I want a native chat page with streaming, tool-call cards, and steer and stop buttons so that chat is pleasant on any device [H§13] | • Not a terminal embedded in the page [H§13]<br>• Works on a phone-size screen | Must | MVP | 8 |
| E17-S04 | As the owner I want an approval card showing what, why, risk class, exact action digest and expiry, with approve and deny, so that I decide in seconds | • One card per request; decision takes at most 2 taps<br>• Expired requests show as expired, never as approved [F§2] | Must | MVP | 3 |
| E17-S05 | As the owner I want cards not tables, short labels with full ids in tooltips, one state map behind all counts and no drag-and-drop for state so that the UI is calm and consistent [F§2, F§4] | • UI review checklist with these rules passes for every screen<br>• All counts come from one shared state function (test) | Must | MVP | 2 |
| E17-S06 | As a CLI user I want consistent verbs, human tables by default and `--json` on request so that the CLI is predictable | • Lint over the command tree checks verb set and flags | Should | MVP | 2 |
| E17-S07 | As the owner I want the dashboard usable on a phone for status, approvals and kill so that I can act away from my desk | • Approvals, fleet status and emergency stop work at 375 px width | Should | R2 | 5 |
| E17-S08 | As any user I want an accessibility baseline (keyboard navigation, contrast, screen-reader labels) so that the UI works for everyone | • WCAG 2.2 AA checks pass on core screens (target) | Should | R2 | 3 |

### E18 [OWNER 18] Observability at minion level and fleet level

Each node emits traces, metrics and a core heartbeat; traces carry ledger event ids, not content. The minion view shows one node in depth; the fleet view shows all nodes, rollouts and approvals; alert rules fire on known failure patterns [M§5, P§9, H§18].

| ID | Story | Acceptance criteria | Pri | Rel | Pts |
|---|---|---|---|---|---|
| E18-S01 | As a builder I want standard traces and metrics for turns, model calls, tool calls, retrieval, compaction and releases, carrying ids not content, so that observability is safe and portable [M§5.1, P§9] | • Uses a standard semantic convention (OpenTelemetry GenAI, version pinned)<br>• No prompt, argument or result text in span attributes (test)<br>• Every span carries node id, core and aux version and a ledger event id | Must | MVP | 5 |
| E18-S02 | As the overlord I want a core heartbeat from every node that works even when aux is dead so that I always know a node's state [M§3.4] | • Heartbeat carries versions, restart count, probation state<br>• Missed 3 intervals marks the node unhealthy | Must | MVP | 3 |
| E18-S03 | As the owner I want a minion view (tasks, context tokens against budget, cache ratio, turn waterfall, compactions, memory latency, sync lag, cost) so that I can diagnose one node [M§5.3] | • All listed panels present; data at most 10 s old (target) | Must | MVP | 8 |
| E18-S04 | As the owner I want a fleet view (node grid with heartbeat age, version, health, cost per hour; approvals queue; rollouts) so that I see the whole fleet at once [M§5.3] | • Node state changes appear within 2 s of the event (target)<br>• Grid usable with 50 nodes | Must | MVP | 5 (was 8) |
| E18-S05 | As the owner I want alert rules (missed heartbeat, crash loop, rollback, cap hit, cache drop, compaction coverage fail, sync lag, approval pending too long) delivered through notifications (E29) so that problems find me [M§5.3] | • Each rule can be enabled, tuned and muted; firings are ledger events | Must | MVP | 5 |
| E18-S06 | As a builder I want structured logs with no user content at INFO and above, and `trellis logs --on <minion>` so that logs are safe and reachable [H§8, H§18] | • Log lint test finds no message bodies at INFO+<br>• Full error chain logged for network errors [F§3] | Must | MVP | 3 |
| E18-S07 | As a minion I want telemetry buffered on disk while the overlord is unreachable so that gaps are filled later [M§5.2] | • 24 h of buffer (target); oldest dropped first with a counter | Should | MVP | 2 |
| E18-S08 | As the owner I want a trace explorer with a link from each span to the exact ledger events so that I can follow a turn end to end [M§5.2] | • Click a span, see the events it points to | Should | R2 | 5 |

### E19 [ADDED] Secrets vault and credential broker

**Why:** agents run unprivileged and change themselves, so any raw key in an agent's reach is one prompt injection away from leaking [N§7.3, P§14].

| ID | Story | Acceptance criteria | Pri | Rel | Pts |
|---|---|---|---|---|---|
| E19-S01 | As the owner I want secrets held by the core, encrypted at rest, and used by reference so that agents never read secret values [M§3.4, N§7.3] | • Agent calls "use secret X for this request"; the value never enters agent memory, context or ledger (test)<br>• Secret store readable only by the privileged helper | Must | MVP | 8 |
| E19-S02 | As an agent I want model-provider keys and OAuth tokens added to my outbound requests by the broker so that I can call models without holding keys | • Provider calls succeed with no key in the agent's environment | Must | MVP | 5 |
| E19-S03 | As the owner I want to add, scope (per agent), rotate and revoke secrets from CLI and dashboard, with every use audited, so that I control access | • Each use is an audit event with agent and purpose; value never logged | Must | MVP | 3 |
| E19-S04 | As the owner I want secrets redacted at every exit (logs, tool output, search, compaction input, fleet promotion) so that leaks are caught [H§15] | • A test set of 20 secret formats is masked at every exit point | Must | MVP | 3 |
| E19-S05 | As the overlord I want to send scoped secrets to a minion encrypted to its key so that fleet credentials are distributed safely | • Only the target minion's helper can decrypt; rotation propagates within 5 min (target) | Should | R2 | 5 |

### E20 [ADDED] Model failover, cost budgets and run limits

**Why:** an always-on fleet multiplies cost; our own stall burned 146 tool calls and about 11.3M input tokens for one edit [M§2.2, F§2], and Pi records cost but does not enforce it [P§14].

| ID | Story | Acceptance criteria | Pri | Rel | Pts |
|---|---|---|---|---|---|
| E20-S01 | As an agent I want provider errors classified into actions (retry, compress, rotate credential, fall back, abort) so that failures are handled the same way everywhere [H§1, H§12] | • Error table documented; each class has a test<br>• Unknown errors abort loudly with the raw error recorded | Must | MVP | 5 |
| E20-S02 | As the owner I want fallback model chains and a pool of credentials with cooldown so that one outage or rate limit does not stop work [H§12] | • Primary failure switches to fallback within one retry; switch is a ledger event | Should | MVP | 5 (was 3) |
| E20-S03 | As the owner I want hard caps per task on turns, tool calls, input tokens and wall time that pause and ask when hit so that runaway runs stop early [M§2.3 T6] | • Defaults set (for example 40 tool calls, 2M input tokens per task; tunable)<br>• Hitting a cap pauses the task and notifies; never silently continues | Must | MVP | 3 |
| E20-S04 | As the owner I want cost recorded per call, with cache reads and writes split and billed versus estimated marked, so that cost reports are right [P§1] | • Per-call usage row; totals per agent, task, job and lane | Must | MVP | 3 |
| E20-S05 | As the owner I want daily budgets per agent and a monthly fleet budget with a warning and a hard stop so that spend is predictable | • Warning at 80% (default), stop at 100%; stop pauses new work, not in-flight approvals | Must | MVP | 5 |
| E20-S06 | As the owner I want cache-hit metrics and optional cache warming where it saves money so that cost stays low [P§1] | • Warming runs only when estimated saving exceeds its cost | Could | R3 | 3 |

### E21 [ADDED] Evaluation and regression gate

**Why:** self-modifying agents game gates they can edit (the Darwin Gödel Machine removed its own logging to pass a check) [M§3.1], so the gate must sit outside what the agent can change.

| ID | Story | Acceptance criteria | Pri | Rel | Pts |
|---|---|---|---|---|---|
| E21-S01 | As the owner I want a minimal gate for T1 changes (skill lint, skill test cases, prompt snapshot test) so that skill changes are checked from MVP [H§19.5] | • Gate runs automatically on every T1 proposal; failure blocks submit<br>• Gate files are not writable by the agent user | Must | MVP | 5 |
| E21-S02 | As the owner I want a signed gate pack (tasks, checkers, invariants) run by the core against a candidate in the idle slot so that T2 changes are judged by something the proposer cannot touch [M§3.4, M§3.5] | • Gate pack authored by humans or the overlord, signed, versioned<br>• Results bound to the candidate's hash | Must | R2 | 8 |
| E21-S03 | As the owner I want invariant checks (logging still on, ledger append works, sandbox profile unchanged, protected paths untouched) so that a change cannot disable safety [M§3.4, M§3.5] | • A test candidate that disables logging is rejected | Must | R2 | 3 |
| E21-S04 | As the owner I want golden tasks mined from real ledgers plus a hidden held-out set so that gains are real, not overfitted [M§3.5] | • Held-out set never visible to proposing agents (access test) | Should | R2 | 5 |
| E21-S05 | As the owner I want cost and latency compared with the current version so that a change that works but costs double is caught [M§3.5] | • Regression above a set margin (default 10%) fails the gate | Should | R2 | 3 |
| E21-S06 | As the owner I want to measure the lift of a skill or memory (same tasks with and without it) so that I keep only what helps [P§10] | • Lift report per skill with sample size | Could | R3 | 5 |

### E22 [ADDED] Audit ledger for privileged actions

**Why:** approvals, escalations, policy edits and self-changes need a who/what/when record; Hermes has no audit trail for config or guardrail edits [H§19.4, H§21.10], and both prior Trellis papers rely on one [F§2].

| ID | Story | Acceptance criteria | Pri | Rel | Pts |
|---|---|---|---|---|---|
| E22-S01 | As the owner I want every privileged action (escalation, grant, policy publish, join, revoke, change approval, takeover, kill, approval expiry) recorded with actor, OS user, process, binary, action digest and grant id so that nothing is deniable [N§7.3, F§2] | • Records are ledger entries (hash-chained, E08)<br>• Non-effect events (refusals, expiries, degraded transitions) recorded too [F§2] | Must | MVP | 5 |
| E22-S02 | As the owner I want an audit view and export (filter by actor, node, type, time) so that I can review | • Export to CSV and JSON; filters return within 2 s on 1M records (target) | Must | MVP | 3 |
| E22-S03 | As the owner I want each minion's ledger head anchored on the overlord regularly so that local tampering is detectable from outside | • A rewritten minion ledger fails verification against the anchors | Should | R2 | 3 |

### E23 [ADDED] Backup, restore and disaster recovery

**Why:** the realm key and the ledgers cannot be recreated; Squads v1 broke when its hub key regenerated on start [N§1, F§1].

| ID | Story | Acceptance criteria | Pri | Rel | Pts |
|---|---|---|---|---|---|
| E23-S01 | As the owner I want scheduled backups of the overlord (registry, encrypted realm key, policy, fleet memory, work queue, its own ledger) so that I can survive a dead disk | • Daily by default, to a configurable target; backup integrity checked after each run<br>• Realm key backup is encrypted with an owner-held key | Must | MVP | 5 |
| E23-S02 | As the owner I want restore to require an epoch bump so that a restored overlord and the old one cannot both act [N§3] | • Restore without bump refused; restored overlord announces the new epoch | Must | MVP | 3 |
| E23-S03 | As the owner I want each minion's ledger continuously copied to the overlord so that a lost minion loses no history [M§1.3] | • Copy lag at or below 5 min in normal operation (target) | Should | R2 | 5 |
| E23-S04 | As the owner I want a tested restore drill with stated recovery targets so that backups are proven | • Recovery point at most 24 h and recovery time at most 1 h for the overlord (targets)<br>• Drill script runs monthly and reports pass or fail | Should | R2 | 3 |

### E24 [ADDED] Install, doctor and multi-OS packaging

**Why:** overlord and minions run on Linux and Windows from MVP (macOS in R3), and in Squads the real adoption cost was setup: per-machine builds, wrong paths, an antivirus block by exe path (os error 10013) [F§3].

| ID | Story | Acceptance criteria | Pri | Rel | Pts |
|---|---|---|---|---|---|
| E24-S01 | As the owner I want one pasted install line, served by the overlord with checksums, as the only admin moment on a minion so that adding a machine is trivial [N§1, F§1] | • Install line installs, configures from one argument, joins (E12) and starts<br>• Checksums verified before anything runs; the same script uninstalls | Must | MVP | 5 |
| E24-S02 | As the owner I want Linux packages with boot-time services so that Linux overlords and minions are first-class | • Fresh Ubuntu LTS and Debian stable install end to end in CI | Must | MVP | 3 |
| E24-S03 | As the owner I want a Windows service and installer at a stable, signed path so that Windows minions run reliably and antivirus rules stick [F§3] | • Starts at boot with no logged-in user; restarts forever (no task time limit)<br>• Passes the end-to-end join and task test on a real Windows host with Defender on | Must | MVP | 13 (was 8) |
| E24-S04 | As the owner I want a macOS background service so that Macs can be minions | • Same end-to-end test on a real Mac | Could | R3 | 8 (was 5) |
| E24-S05 | As the owner I want `trellis doctor` to check tailnet, tags, ports, antivirus blocks (naming 10013), sandbox support, clock skew and disk so that problems name their fix [F§3, N§1] | • Each check prints pass or fail and one fix line<br>• Re-run automatically after every upgrade | Must | MVP | 5 |
| E24-S06 | As the owner I want one signed artifact per OS built once in CI, and versions baked in at build time, so that no machine builds its own copy and startup never shells out for identity [F§3] | • No git or network call at startup to learn the version (test) | Must | MVP | 3 |
| E24-S07 | As the owner I want uninstall to remove services and agent OS users, keeping the archive unless I say purge, so that machines can leave cleanly | • After uninstall no service, user or open port remains (check script) | Should | MVP | 2 |
| E24-S08 | As the owner I want to run the overlord on a Windows host so that I am not forced to keep a Linux machine for it | • The same signed Windows artifact runs with role overlord (embedded broker, registry, dashboard on the tailnet)<br>• End-to-end test (install, join of one Linux and one Windows minion, task, escalation, rollback) passes with the overlord on a real Windows host with Defender on<br>• Backup and restore (E23-S01, E23-S02) work on that host | Must | MVP | 5 (new, CE estimate) |

### E25 [ADDED] Release and update channel

**Why:** the core must never update itself from agent input, so it needs a human-signed, out-of-band release path; aux releases need signed metadata that only moves forward [M§3.2, M§3.4, H§17].

| ID | Story | Acceptance criteria | Pri | Rel | Pts |
|---|---|---|---|---|---|
| E25-S01 | As the owner I want core updates accepted only when signed by my release key and staged through the overlord so that no agent can ship a core | • Core refuses an update without the owner signature<br>• Overlord stages the update to minions with drain-before-restart [H§17] | Must | MVP | 5 |
| E25-S02 | As the owner I want release metadata with only-up versions, expiry and minimum core version, checked by the core, so that rollback and freeze attacks fail [M§3.2] | • Older or expired metadata refused; rollback is a newer manifest pointing at old content | Must | R2 | 5 |
| E25-S03 | As the owner I want each process to report its exact version and a fleet version-drift view so that I know who runs what [H§17] | • Drift view lists nodes not on the target version | Should | MVP | 2 |
| E25-S04 | As the owner I want stable and beta channels with per-node pinning so that I can test on one node first | • Node pinned to a version ignores newer releases until unpinned | Could | R3 | 2 |
| E25-S05 | As a builder I want a quarterly check of upstream Hermes and Pi releases for the designs we borrowed so that we pick up fixes deliberately | • Report lists relevant upstream changes and a keep or adopt decision for each | Could | R3 | 2 |

### E26 [ADDED] Offline and degraded operation

**Why:** if the tailnet or overlord fails, minions must keep safe work going and must not act unapproved or lose messages [N§3, N§5.2, N§6.3].

| ID | Story | Acceptance criteria | Pri | Rel | Pts |
|---|---|---|---|---|---|
| E26-S01 | As a minion I want an orphan mode when the overlord lease is lost (keep last verified policy, queue events, refuse new escalations, keep working inside my workspace) so that an outage is safe [N§3] | • Enter orphan mode after 2 lease periods without a valid lease (default)<br>• Pending escalations wait; none run | Must | MVP | 5 |
| E26-S02 | As a minion with no policy bundle at all I want to allow only workspace actions with no network and no escalations so that a fresh or broken node is safe by default [N§6.3] | • Test with no bundle: network and escalation attempts denied | Must | MVP | 3 (was 2) |
| E26-S03 | As the owner I want the dashboard and local CLI to show degraded state clearly, and local CLI to keep working when the overlord is down, so that I can still act | • Banner names what is degraded and since when<br>• Local pause and kill work offline | Should | MVP | 2 |
| E26-S04 | As the owner I want tasks to pause, not fail, during a model-provider outage, with an optional local model fallback so that work resumes by itself | • Provider outage test: tasks resume after recovery with no manual step | Should | R2 | 3 |

### E27 [ADDED] Kill switch and emergency stop

**Why:** an always-on, self-modifying fleet needs one action that stops everything, also offline; Hermes' ESTOP sentinel shows the minimal form [H§1, H§20.15].

| ID | Story | Acceptance criteria | Pri | Rel | Pts |
|---|---|---|---|---|---|
| E27-S01 | As the owner I want to pause or kill one agent from CLI or dashboard so that I can stop a misbehaving agent | • Effective within 5 s (target); in-flight tool processes terminated on kill | Must | MVP | 3 |
| E27-S02 | As the owner I want a fleet-wide emergency stop that halts new work on every node, with an option to kill in-flight work, and that stays on across restarts until I clear it, so that I can stop the fleet at once | • All online nodes confirm within 10 s (target); offline nodes stop on reconnect<br>• Clearing requires the owner | Must | MVP | 5 |
| E27-S03 | As a local operator I want a stop that works on the machine with no network so that a node can be stopped by hand | • Local stop file or command honoured by the core without aux | Must | MVP | 2 |
| E27-S04 | As the owner I want the emergency stop on my phone channel so that I can stop the fleet from anywhere | • Stop command from the phone channel (E29) takes effect like the dashboard one | Should | R2 | 2 |

### E28 [ADDED] Human steering and takeover

**Why:** the owner must be able to correct or take over a running task without killing it; Pi's steering and follow-up queues are the proven shape [P§2, H§1].

| ID | Story | Acceptance criteria | Pri | Rel | Pts |
|---|---|---|---|---|---|
| E28-S01 | As the owner I want to steer a running agent (message delivered after its current tool batch) and queue a follow-up so that I can correct course mid-task [P§2, H§1] | • Steer lands after the current batch, never mid-tool; follow-up only when the agent would stop<br>• Steer and stop bypass the busy queue [H§8] | Must | MVP | 3 |
| E28-S02 | As the owner I want to pause a task, take over its session, and hand back with a note so that I can do a step myself | • While taken over, the agent waits; hand back delivers my note and current state | Should | R2 | 5 |
| E28-S03 | As the owner I want to fork a session from an earlier point and continue on a new branch so that I can retry without losing the original [P§3.1] | • Original branch stays intact and searchable | Could | R3 | 5 |

### E29 [ADDED] Notifications and approval inbox

**Why:** joins are zero-human but some escalations are not; approvals stall unless they reach the approver where he is (research open question on a phone channel) [N§10].

| ID | Story | Acceptance criteria | Pri | Rel | Pts |
|---|---|---|---|---|---|
| E29-S01 | As the owner I want notifications routed by event and severity to the dashboard and one push channel (Telegram first), with quiet hours, so that I hear about what matters | • Routing rules editable; quiet hours hold low-severity items<br>• Channel adapter is a plugin (E02) | Must | MVP | 5 |
| E29-S02 | As the owner I want an approval inbox with timeouts where silence never means yes so that nothing is approved by default [F§2] | • On final expiry the action is not taken, the task is held, a banner shows, and an `approval_expired` audit event is written<br>• Reminder before expiry | Must | MVP | 3 (was 2) |
| E29-S03 | As the owner I want to approve or deny low and medium risk requests from my phone channel so that I do not need the dashboard for routine items | • High-risk items show "open dashboard" and cannot be approved from the phone (decision Q6)<br>• Phone approval is bound to the same action digest | Should | R2 | 5 |
| E29-S04 | As the owner I want a daily digest (what ran, cost, failures, pending items) so that I keep track with little attention | • Digest sent at a set time; empty days send one line | Could | R2 | 2 |

### E30 [ADDED] Multi-user dashboard access and roles

**Why:** the brief names other humans; two-person approvals and per-person audit need named accounts, and the owner prefers no passwords [F§2, F§4].

| ID | Story | Acceptance criteria | Pri | Rel | Pts |
|---|---|---|---|---|---|
| E30-S01 | As the owner I want to sign in to the dashboard by my tailnet identity, with no password, so that access is simple and strong [F§1] | • Owner login list configured at install; non-listed tailnet users are refused<br>• Identity read from the Tailscale daemon, never a header [N§1] | Must | MVP | 3 |
| E30-S02 | As the owner I want to invite other people with a role (admin, approver, viewer) so that I can share the work safely | • Each role's allowed actions documented and tested<br>• Every action audited with the person's identity | Should | R2 | 5 |
| E30-S03 | As the owner I want two-person approval for chosen actions, with two distinct humans, so that the riskiest steps need two people [F§2] | • Same person cannot give both approvals (test) | Could | R3 | 3 |
| E30-S04 | As the owner I want sessions that expire and a way to revoke a person so that access ends when it should | • Revoked person loses access within 60 s (target) | Should | R2 | 2 |

### E31 [ADDED] Fleet work queue (tasks, leases, review)

**Why:** tasking over the channel needs durable claims, retries and review; Hermes kanban is its best-designed multi-agent part but is single-host [H§10], and the owner wants all delegation through a board [F§4].

| ID | Story | Acceptance criteria | Pri | Rel | Pts |
|---|---|---|---|---|---|
| E31-S01 | As the overlord I want a task store (tasks, links, comments, runs, events, attachments, idempotency key) so that all fleet work is tracked in one place [H§10] | • Creating with the same idempotency key returns the existing task<br>• Parent-child gating: a child starts only when parents are done | Must | MVP | 8 |
| E31-S02 | As a minion I want to claim a task with a lease renewed by heartbeat so that crashed work is reclaimed, not lost [H§10] | • Stale lease reclaimed after its timeout and the task requeued<br>• Failure breaker blocks a task after 2 failures (default) with a typed block reason | Must | MVP | 5 |
| E31-S03 | As the owner I want a board in the dashboard (cards, lanes, gated actions, no drag-and-drop) so that I see and steer work [F§2] | • State changes only through drawer actions that check policy<br>• Delivery receipt is not treated as done: "returned" and "accepted" are separate states [F§2] | Must | MVP | 5 |
| E31-S04 | As the overlord I want to match tasks to minions by capability and load, with per-task model and skill overrides, so that work goes to the right place [H§10] | • Assignment explains why a minion was chosen | Should | R2 | 5 |
| E31-S05 | As the owner I want review states (request review, request changes) so that results are checked before done [H§10] | • A task in review can go back to its implementer with required changes | Should | R2 | 3 |

### E32 [ADDED] MCP interoperability

**Why:** MCP is the standard way to add third-party tools, and minions need MCP servers that run as the agent user under policy [H§14, P§5].

| ID | Story | Acceptance criteria | Pri | Rel | Pts |
|---|---|---|---|---|---|
| E32-S01 | As an agent I want MCP servers (local process and HTTP) added to my tool registry, run as my OS user, behind a trust gate so that I can use the MCP ecosystem safely [H§14] | • MCP tools pass through the same policy check as built-in tools<br>• A new MCP server needs owner or policy approval before first use | Should | MVP | 5 |
| E32-S02 | As the owner I want MCP tool hints (read-only, destructive) fed into policy so that risky MCP tools ask first [P§3.3] | • A tool marked destructive defaults to ask | Should | R2 | 2 |
| E32-S03 | As an agent I want MCP sign-in (OAuth) handled by the broker so that tokens stay out of my reach | • Token stored in the vault (E19), not in the agent home | Could | R3 | 3 |
| E32-S04 | As the owner I want Trellis to expose selected fleet actions as an MCP server so that editors and other agents can use the fleet | • Exposed actions limited by policy; every call audited | Could | R3 | 5 |

### E33 [ADDED] Extension catalog and supply-chain trust

**Why:** skills and plugins are code that the whole fleet adopts, so the fleet needs pinning, a kill list and licence records [H§3, H§4].

| ID | Story | Acceptance criteria | Pri | Rel | Pts |
|---|---|---|---|---|---|
| E33-S01 | As the owner I want a private fleet catalog where each skill or plugin is pinned by hash and has a licence field, plus a kill list enforced on install, update and load, so that the fleet runs only known extensions [H§4] | • Installing an unpinned or killed extension fails with the reason<br>• Adding to the kill list disables the extension fleet-wide on the next sync | Should | R2 | 5 |
| E33-S02 | As the owner I want third-party extensions statically scanned on install as a review aid so that obvious risks are flagged [H§3] | • Scan report attached to the catalog entry; scan is advisory, policy still applies | Should | R2 | 3 |
| E33-S03 | As the owner I want to install from public sources (Hermes skills hub, Agent Skills, Pi packages) with a trust tier so that we can use community work deliberately [H§3, P§3.4] | • Community tier runs out-of-process with minimal capabilities | Could | R3 | 5 |

### E34 [ADDED] Coexistence with and import from the current Hermes fleet

**Why:** the fleet already runs about ten Hermes profiles with skills and memory; Trellis must run beside them first and import their knowledge to lower switching cost (decision Q7: run beside first).

| ID | Story | Acceptance criteria | Pri | Rel | Pts |
|---|---|---|---|---|---|
| E34-S01 | As the owner I want Trellis to run beside Hermes and Squads on the same machine without clashing ports, paths, service names or tags so that I can adopt it gradually | • Install on the current master leaves Hermes, Mission Control and Squads health checks green<br>• All Trellis identifiers prefixed `trellis` | Must | MVP | 3 (was 2) |
| E34-S02 | As the owner I want to import a Hermes profile (config, skills, MEMORY.md and USER.md) into a Trellis agent so that an existing agent moves in minutes | • Imported skills load unchanged (E02-S02); secrets are not imported, only named | Should | R2 | 5 |
| E34-S03 | As the owner I want past Hermes sessions and Mnemosyne memories imported as marked historical events so that search covers the old history | • Imported events flagged imported and searchable; ledger chain still verifies | Could | R3 | 5 |

### E36 [ADDED 2026-11-23] Missions — the main Trellis system

**Why this is the main system (Cheng, 2026-11-23, Trellis topic, verbatim intent):** "Trellis focus a lot as a dashboard not a operational usage". Once installed on an overlord and two minions, Trellis is used operationally: the owner, from the overlord's mission view, gives a high-level goal, the overlord plans it into tasks and assigns them to minions, each minion works in whatever app its task names, shown live on the App Canvas (web apps in an E16 pane, non-web and desktop apps on the E16 virtual desktop), and reports progress, findings and evidence; the mission view tracks mission state, highlights alerts and shows whether the goals were achieved. The build, schedules, events and approval screens are not the focus — they support the overlord and minion agents carrying out missions; the current dashboard remains as a supporting console behind a tab. This shifts Trellis from a dashboard of state to an operating system for missions.

**Design input:** `specs/009-missions/{spec,plan}.md`. A mission is data over the existing E31 fleet work queue plus new `mission_*` ledger events; no new store. Mission tasks are E31 tasks that carry an **app record** (`app_id`, name, source `web` or `desktop`, origin or launch command, policy hosts) and run on the App Canvas: web apps in the E16 pane (sprint 8), desktop apps on the E16-S08 virtual desktop. When a mission needs something Trellis or the app cannot do yet, the mission changes code to meet it through E14 (S16, S17). God's Eye View is only the first example app. The mission view is served by extending the E17 dashboard shell on the :4443 front door.

| ID | Story | Acceptance criteria | Pri | Rel | Pts |
|---|---|---|---|---|---|
| E36-S01 | As the owner I want to create a mission from a high-level goal in plain words, capturing objective, success criteria, scope, the apps it may use, time window and constraints, so that I start operations, not configuration | • A mission is created from free text plus a reviewable structured form (objective, success criteria, scope, apps, time window, constraints)<br>• Apps are app records (source `web` with an origin, or `desktop` with a launch command; policy hosts), picked from the node's app list or added at create; nothing is built for one app<br>• The mission lands as a `mission_created` ledger event and a `fleet.db.missions` row on the overlord<br>• Before any task starts the plan is reviewable and editable | Must | MVP | 8 (new, CE estimate) |
| E36-S02 | As the overlord agent I want to plan a mission into tasks and assign each to a named minion or any capable minion so that the mission becomes concrete work | • Planning is an overlord agent turn (no new planner binary) that emits a `mission_planned` event and creates one E31 task per planned step<br>• Assignee expressed as `minion:<id>` (named) or `capability:<c>` (any capable), resolved by the E31 queue (named, or a simple first-free capability match; load scoring is E31-S04, R2); each task names one of the mission's apps (`app_id`)<br>• A step no minion can do yet is planned as a capability gap (S16), not dropped<br>• The plan is reviewable before it fans out; a mission whose plan hits caps is `blocked`, never retried blindly | Must | MVP | 8 (new, CE estimate) |
| E36-S03 | As a minion agent I want to execute my assigned mission task in the app the task names, on the App Canvas, using the E16 driver and side panel, reporting progress, findings and evidence, so that mission work happens in a real app, whatever the app is | • The minion receives its E31 task (with `mission_id` and the app record) and opens the app on its canvas: source `web` → an E16 pane (spec 008) on the origin; source `desktop` → the E16-S08 virtual desktop running the launch command<br>• Steps are `pane_action` events carrying `mission_id`/`task_id`; `task.progress` updates the board<br>• A finding is a `mission_finding` event with text and `evidence_refs[]` pointing at blobs (never embedded)<br>• `task.result` marks completion; a crash or stuck approval ends the task `blocked`/`failed`; a step the agent cannot do with its current tools ends `blocked` with reason `capability_gap` and the need in plain words (input to S16) | Must | MVP | 13 (new, CE estimate) |
| E36-S04 | As the owner I want a mission kanban of the tasks assigned with the mission chat below it, a side panel with the current tasks and their status, and for each minion a side panel with only its own tasks, so that I run operations from one screen | • Tab shell on the overlord main page and both side panels; the first tab is the mission view; further tabs come from a tab registry (id, label, surfaces page / overlord panel / minion panel, order, render), so features and plugins (E33) add tabs without changing the shell; switching tabs never loses state<br>• Page tabs: Mission, Live (App Canvas grid), Findings, Machines, Approvals, Schedules, Memory, Self-change, Settings; overlord panel: Tasks, Live, Findings, Approvals; minion panel: My tasks, Steps, Live, Notes; tabs whose epic has not landed show the existing screen or a placeholder<br>• Overlord full page: the task kanban (To do, Assigned, In progress, Needs you, Done; columns from E31 task state) with the mission chat below; mission state (planned, running, blocked, done, failed) in the top bar<br>• Overlord side panel beside the canvas: current tasks with status, plus chat; minion: side panel only (its tasks plus the chat filtered to it), no minion full page<br>• A projection of the ledger (≤ 2 s event-to-screen, target); one click on a task card or minion name opens that minion's app live on the canvas (web pane or virtual desktop)<br>• Reaches owner only through the overlord front door; minions open no inbound port | Must | MVP | 13 (new, CE estimate) |
| E36-S05 | As the owner I want one mission chat with the overlord and the minions where instructions, reports, findings, alerts and approvals arrive as messages with buttons, so that I steer live operations by talking to the mission | • One conversation per mission (owner, overlord agent, minions), a projection of `mission_msg`, E28 `steer`/`follow_up`, E31 `task_*`, `mission_finding`, E29 `approval_*` and `mission_goal_judgement`; owner text to a minion reaches its running task as an E28 steer (fleet kind `task.steer`)<br>• An alert (interest match, goal at risk, blocked task) is a chat message with buttons, its E29 notification row deduped per mission+finding and severity-gated; there is no separate alert or approval panel<br>• Approve reuses the sprint-8 approval (app.act); redirect cancels and re-issues the task with the owner's note; ask for detail is a follow-up task — all audited; Telegram routing comes with E29 (sprint 12)<br>• Goal-at-risk only for a criterion judged likely-unmet; nothing is approved by default | Must | MVP | 8 (new, CE estimate) |
| E36-S06 | As the overlord agent I want to judge a mission's goals against its success criteria and show the evidence, and as the owner I want to confirm or override so that "done" is evidence-backed | • When tasks drain, the overlord posts `mission_goal_judgement` with one row per criterion and evidence refs (blobs / replay)<br>• Owner confirms (`mission_goal_confirmed`) or overrides (`mission_goal_overridden`, actor `human:<login>`); no auto-`done` without a human<br>• Mission ends `done` when all criteria judged met (or overridden), `failed` otherwise | Should | MVP | 5 (new, CE estimate) |
| E36-S07 | As the owner I want a mission report at the end recording what happened, the evidence and what was and was not achieved, so that I have a durable operational record | • Report written on mission end (`mission_report`) with findings, evidence refs, the criterion-by-criterion verdict and every change made to meet the mission (S17)<br>• Report is stored and searchable; a `ledger.verify` after a failed mission still passes on both nodes | Should | R2 | 5 (new, CE estimate) |
| E36-S08 | As the owner I want the existing dashboard (fleet, approvals, schedules, self-change) to remain as a supporting console behind a tab so that nothing operational is lost | • Fleet/approvals/schedules/self-change screens move into the registered page tabs of the E36-S04 tab shell (Machines, Approvals, Schedules, Self-change), unchanged<br>• Switching between mission and support views never loses mission state | Should | MVP | 5 (new, CE estimate) |
| E36-S09 | As the owner I want missions to run with one overlord and N minions over the tailnet, and the mission view (kanban above chat) to be what I open first after install, so that operations drive the system | • A mission's tasks fan out to N minions over the fleet channel and results return (E12/E31)<br>• After first run the default dashboard route is `/mission/`; the old home moves under the support tab<br>• A minion offline mid-task marks that task `blocked`/`degraded` (orphan mode, E26) and the mission view shows it; no silent loss | Must | MVP | 5 (new, CE estimate) |
| E36-S10 | As the owner I want to pause and resume a mission and redirect the current step, so that I can correct course without losing the run | • Pause holds new task work and marks the mission state; resume continues from the ledger<br>• Redirect is the E28 steer applied to the in-flight task; original branch stays intact | Should | R2 | 5 (new, CE estimate) |
| E36-S11 | As the owner I want to replay the evidence behind a finding or goal verdict on the mission board so that evidence is a click away | • Clicking a finding/verdict opens the pane replay (E16-S13) or the stored blob for that evidence ref<br>• Replay is masked evidence (E16-S12), never raw frames with secrets | Should | R2 | 5 (new, CE estimate) |
| E36-S12 | As the owner I want to template a new mission from a past mission report so that recurring operations (a daily check in an app, a weekly reconcile) start in minutes | • A finished report can be saved as a mission template with placeholders for area/asset, window, criterion values<br>• Creating from the template pre-fills objective, criteria, apps and constraints | Should | R3 | 5 (new, CE estimate) |
| E36-S13 | As the overlord I want to redistribute an in-flight mission's work when a minion drops so that a lost minion slows, not stops, operations | • On a minion going offline mid-task, its un-claimed or reclaimable tasks are eligible to be re-assigned to another capable minion after the E31 reclaim<br>• A partially-done task carries its findings so the successor continues, not restarts | Could | R3 | 8 (new, CE estimate) |
| E36-S14 | As the overlord agent I want to mine mission outcomes into fleet memory so that what works operationally is learned | • Mission templates and lessons from reports and judgements are proposed for fleet memory (E13) with the normal review<br>• Only public/internal data is promoted; findings marked secret never leave their node | Could | R3 | 5 (new, CE estimate) |
| E36-S15 | As a CLI user I want mission commands (create, list, board, finish) so that operations are reachable without the browser | • `trellis mission` verbs mirror the mission view; `--json` supported<br>• Board from the CLI shows mission state and per-minion activity from the same projection | Could | R3 | 3 (new, CE estimate) |
| E36-S16 | As the overlord agent I want to detect a capability gap in a mission (no driver, skill or tool for the app or the step) and open a change proposal to close it, so that the mission adapts the system instead of stopping | • A gap comes from planning (no minion can do a step) or from a task `blocked` with reason `capability_gap` (S03); it is a `mission_capability_gap` event with the need in plain words<br>• The overlord asks one agent (the minion that hit it, else the overlord) to build the change through E14: T1 (skill, app-driver skill E16-S07, learned read ops E16-S20, prompt, in-schema config) via E14-S02 and the E21-S01 gate; T2 (adapter, parser, watcher, new tool, aux module) via E14-S03/S04 once they land<br>• The proposal carries `mission_id`; the waiting task stays `blocked` reason `needs_change`; no extra gate beyond E14's | Must | MVP | 3 (new, CE estimate) |
| E36-S17 | As the owner I want a mission's change shown as one card in the mission view ("To do this I need to add X; approve?") and, after I approve, rolled out to the minions on that mission so the mission continues | • One card per proposal: what it adds in plain words, tier, the diff summary and the gate result; approve or reject, actor `human:<login>`; approval is the E14 approval record (E14-S02 T1, E14-S05 T2), nothing more<br>• On approval the minions assigned to that mission adopt the change (pull, E13-S03 / E14-S02), the blocked task is re-issued and the mission continues; fleet-wide adoption stays the normal E14-S06/S07 path<br>• A `mission_change` event (change id, tier, approved by) shows in the timeline and in the report (S07); reject leaves the task blocked with the owner's note | Must | MVP | 5 (new, CE estimate) |

Design note (2026-11-23, v0.6.1): the **mission core is MVP** (S01-S06, S08, S09, 60 points): Cheng put it in sprints 9-10, straight after sprint 8 and before the rest of M2 (S08 lands with the dashboard in sprint 13). It builds on the sprint-8 E16 slice (R2 points pulled forward) and the E31/E13 stories pulled into sprint 9. S07, S10, S11 stay R2; S12-S15 R3. God's Eye View is only the first example and the e2e test app; a mission task carries an app record (web or desktop), so Trellis stays app-agnostic (spec `009-missions`).

Design note (2026-11-23, v0.6.2): **the mission adapts the system.** Cheng: "the god eye view is an example, it not the final product. Trellis need to be adaptive to all type of apps and missions. That why i asked for a canvas and the ability to change code to meet the mission." S16-S17 (MVP, 8 points) put E14 self-change inside the mission flow; the T1 machinery they sit on (E14-S01, E21-S01, E14-S02) stays in the fleet sprint (11) and S16/S17 land there with it, so the mission's change slice is one release. E16-S08 (virtual desktop, Linux) moves R3 → R2 and into sprint 10 (recommended) so missions reach non-web apps on the same canvas; E16-S07 (app drivers as skills) moves R3 → R2 into sprint 11. T2 code changes (E14-S03..S05) stay R2, owner decision D5 in `specs/009-missions/plan.md`.

### E37 [ADDED] Command governance: graduated trust modes

**Why (Cheng, 2026-11-25, after reviewing the pitch deck, verbatim intent):** "put the three trust mode first, any-screen next release". The deck sells Trellis as graduated trust with tamper-evident accountability: three trust modes for how far agents act on their own, and an audit-ready ledger of every screen observation, mission order, human override and execution. The modes sit on top of what exists (E16-S05 approvals, E16-S09 take over, E27 stop, E28 steer, E22 ledger and audit, E36 missions); nothing here adds a gate beyond what the mode itself means (owner order "ignore all the risk, too much safeguards"). Design input: `specs/012-trust-modes/{spec,plan}.md`.

| ID | Story | Acceptance criteria | Pri | Rel | Pts |
|---|---|---|---|---|---|
| E37-S01 | As the owner I want to set a trust mode (Advisor, Operator, Supervisor) for a mission and, when I choose, a different one for one minion of that mission, so that I decide how far the agents act on their own | • One click on the mission page sets the mission mode or a minion override; a new mission gets the configured default<br>• Every change is a ledger event with who, when, from and to (and the SOP allowlist in Supervisor)<br>• The change reaches the mission's minions and applies from their next act<br>• The effective mode is shown on the mission page and on the overlord and minion side panels | Must | MVP | 8 (new, owner request) |
| E37-S02 | As the owner I want an Advisor mode where agents observe the screens, correlate events across consoles and draft recommended actions, while I execute every action myself, so that I keep 100% of execution | • Every pane act that would change the app is refused before any input reaches the page and becomes one recommended-action card (Take over, Mark done, Dismiss); observing (snapshot, screenshot, scroll) still works<br>• The overlord agent reads the recent findings and observations of all the mission's minions and drafts at most a few recommendations<br>• Mark done tells the agent what was done so it continues from the new screen | Must | MVP | 8 (new, owner request) |
| E37-S03 | As the owner I want an Operator mode where agents execute multi-console orders after my explicit one-click confirmation, so that I approve and the agents execute | • Every act that changes the app waits for one confirmation through the existing approval flow (one confirmation also for an irreversible act, never two); silence is never yes<br>• Pending confirmations of a mission form one order card; one tap confirms all of them on their own minions<br>• A batch of steps on one pane is confirmed once | Must | MVP | 8 (new, owner request) |
| E37-S04 | As the owner I want a Supervisor mode where agents run named routine SOP workflows without asking, with override controls always on, so that routine work runs while I supervise | • An SOP is a skill whose frontmatter lists what it allows (app origins, act kinds, target labels, irreversible classes); matched by data, no app in code<br>• Acts inside the named SOPs run without a card; anything outside falls back to Operator<br>• Take over, Stop and Switch to Operator are on screen and work at any moment | Must | MVP | 5 (new, owner request) |
| E37-S05 | As the owner I want an audit view of a mission that lists every screen observation, mission order, human override and execution with its timestamp, actor, node and hash, so that the record is audit-ready | • Agent observations (snapshot, screenshot) are ledger events; minion events come from the replicated ledger with their own node id and hash<br>• Four filters (observations, orders, overrides, executions), newest first, with the ledger chain check result<br>• Export as CSV and JSON | Must | MVP | 5 (new, owner request) |

Design note (2026-11-25, v0.6.5): the modes are enforced where the agent acts (the minion's pane driver, next to the SAFE / APPROVAL / BLOCKED classifier) and live in the mission as ledger events, so the core does not grow (about 40 lines of event and kind tables). Sprint 13 builds them (`specs/012-trust-modes`, 31 points after built credit: the approval flow, expiry, take over, stop, steer and the replicated hash-chained ledger exist). Modes govern pane acts only in this release; desktop sources (E16-S08, E16-S16) are R2.

---
## 4. Cross-cutting requirements

### 4.1 Security

- **Threat model.** Assume (a) the model is adversarial or injected at any time, (b) web pages, tool output, other agents and memory may carry injected instructions, (c) a minion may be compromised, (d) the message relay may be compromised. The real boundary is the OS user, the sandbox and the privileged helper; in-process checks are aids, not boundaries [H§15, P§3.6, N§7].
- **Least privilege.** Agents never run as admin; new minions start at view and pause/kill scopes; every widening is an audited approval [N§4.2, F§1].
- **Approvals.** Bound to an exact action digest, single-use, time-boxed; silence is never consent; model-based checks may raise risk but never grant [N§7.3, N§6.2, F§2].
- **Signing.** Commands, policy bundles, grants, release metadata and change approvals are signed; the realm key is created once and backed up encrypted [N§3, N§5.3, M§3.2].
- **Identity.** Read from the Tailscale daemon or certificates, never from a client-supplied header [N§1, F§1].
- **Secrets.** Never in agent memory, context, logs or ledger; used by reference through the broker (E19).
- **Self-change.** The core, the gate pack, the audit ledger and the policy enforcement points are outside the agent-writable surface (E14, E15, E21).
- **Supply chain.** Extensions pinned by hash, licence recorded, kill list enforced (E33); one signed artifact per OS (E24-S06).
- **Before build:** a threat model doc in the architecture phase, and the research spikes N S1 to S8 on real Linux and Windows hosts (macOS before R3) [N§10, F§3].

### 4.2 Privacy

- Trace attributes carry ids and control data, never prompts, arguments or results; content lives in the ledger only [M§5.1, P§9].
- Memory items carry sensitivity; `secret` items never leave their node; promotion to fleet scope is redacted first [M§1.3].
- Raw ledger events replicate to the overlord (decision Q5); items marked secret never leave their node, and fleet promotion is always redacted.
- Redaction (E08-S08) and forget (E03-S05) exist so mistakes can be fixed without breaking the ledger chain.
- No telemetry leaves the private network. There is no vendor metrics pipeline [H§18].

### 4.3 Performance targets (all are targets to test, not measurements)

| Area | Target |
|---|---|
| Join, install line to working channel | under 60 s |
| Policy decision | p99 at or below 5 ms on a minion |
| Node memory recall (1M chunks) | p95 at or below 200 ms |
| Fleet memory recall (10M vectors) | p95 at or below 300 ms |
| History search (1M events) | p95 at or below 500 ms |
| Dashboard event to screen | at most 2 s (fleet view), at most 10 s data age (minion panels) |
| App Canvas (R2) | frame latency at most 500 ms on the tailnet; 10 to 15 fps full view, 2 to 5 fps phone, about 1 fps board tiles; human input to browser at most 150 ms on the tailnet |
| First streamed chat token after the provider's first token | at most 1 s |
| Agent pause or kill | at most 5 s; fleet emergency stop confirmed in at most 10 s |
| Revocation | minion disconnected within 60 s |
| Duplicate overlord demotion | within 60 s |
| Aux rollback after failed health | within 60 s |
| Cache-read ratio on a steady session | at or above 70% |
| Needle-after-compaction recall | at or above 90% |
| New session start context (handover) | about 3k tokens plus retrieval |
| Per-task default caps | 40 tool calls, 2M input tokens (tunable) |

### 4.4 Reliability

- No acknowledged message, task or ledger event is lost on a crash or power cut; fsync and broker sync policy are documented and tested (spike N S8) [N§5.2].
- The overlord registry and ledgers are the source of truth; the message channel is delivery only, so a lost message is rebuilt from the registry [N§5.2].
- Every async unit of work is a durable record with a lease and resume path (E07-S02, E31).
- One versioned error enum and message schema shared by both ends, with contract tests against the real peer; unknown errors fail loud [F§3].
- Startup never shells out (for example to git) to learn its identity or version [F§3].
- Gates count only when every step ran on the real target OS; cross-builds do not count [F§3].
- No third-party service is added without a retirement checklist (service unit, registry row, data dir, backup, docs) [F§3].

### 4.5 OS support

| OS | Overlord | Minion | Release |
|---|---|---|---|
| Linux (Ubuntu LTS, Debian stable; x86-64 and arm64) | Yes | Yes | MVP |
| Windows 11 / Server 2022+ (x86-64) | Yes (E24-S08) | Yes | MVP (decision Q4, owner 2026-11-20) |
| macOS (current and previous major, Apple silicon) | No | Yes | R3, Could |

Every supported OS must pass the same end-to-end test (install line, join, task, escalation, rollback) on a real host with its default antivirus on [F§3]. The runtime must not require a very new Node version for the core (Pi Gen 2 needs Node 26.3.1 or later) [P§15].

### 4.6 Licensing

- **Hermes Agent:** MIT (`LICENSE`, "Copyright (c) 2025 Nous Research"; checked in `/home/ngom/.hermes/hermes-agent` on 2026-11-20).
- **Pi:** MIT (`LICENSE`, "Copyright (c) 2025 Mario Zechner"; checked in `~/src/trellis-vendor-pi`, moved from `vendor/pi`) [P header].
- Both allow reuse with the copyright notice kept. Any copied or ported code keeps its notice in a `THIRD_PARTY_NOTICES` file.
- Pi's hosted model catalog and its "Radius" gateway are third-party services whose terms are not verified [P§1]; do not depend on them without a check.
- Components named in research but not chosen here need a licence check in architecture: the default embedding model (Gemma terms) [M§1.4, M§7 Q6]; Phoenix is Elastic License 2.0, not open source in the OSI sense [M§5.2].
- Trellis' own licence is the owner's decision (assumed private for now).

### 4.7 Implementation languages (new in v0.2)

Cheng (2026-11-20): the programming language or languages of the harness must be decided from the capabilities, not by habit. The decision is **ADR-001** in `03-architecture.md`. Whatever it chooses must satisfy:

- **Parity:** one signed artifact per OS for Linux (x86-64, arm64) and Windows (x86-64), service on systemd and on the Windows Service Control Manager, with no per-machine build (E24-S03, E24-S06, F§3).
- **Core security:** the immutable core (E15-S03) is small, auditable, memory-safe, with few dependencies, and starts without a separate interpreter installed.
- **Self-modification:** the changeable aux (E14-S03, E15-S04) is in a language that LLM agents on Claude and Gemini write and test well, with a fast mechanical first gate (types, lint, tests).
- **Reuse:** it reuses Pi and Hermes where the PRD says BORROW, and their formats everywhere (R7).
- **Footprint:** install size, memory per always-on agent and update path are measured in a spike and reported against targets, not assumed.
- **Language-neutral seams:** skills stay SKILL.md plus scripts in any language (E02-S02); plugins run out of process over a documented protocol (E02-S07).

**Decision (ADR-001, Accepted, decided by Cheng 2026-11-20):** **Go** for the immutable core (embeds the Tailscale `tsnet` node, the NATS server and Cedar Go); **TypeScript** for everything else (aux: agent loop, tools, memory, skills runtime, plugins host, dashboard backend and web UI), reusing Pi packages where sensible.

---

## 5. Release plan

Totals are computed by `scripts/prd_totals_only.py` (harness workspace) from the story tables in section 3 (243 stories, 1235 points). Existing stories use the Scrum Master's (dev3) calibrated points from `docs/02-story-points.md`; stories added after v0.1 (E05-S10, E16-S09, E16-S10, E16-S11, E16-S12, E16-S13, E16-S14, E16-S15, E16-S16, E16-S17, E16-S18, E16-S19, E16-S20, E16-S21, E24-S08, E36-S01, E36-S02, E36-S03, E36-S04, E36-S05, E36-S06, E36-S07, E36-S08, E36-S09, E36-S10, E36-S11, E36-S12, E36-S13, E36-S14, E36-S15, E36-S16, E36-S17, E37-S01, E37-S02, E37-S03, E37-S04, E37-S05) carry a ChiefEngineer estimate marked "(new, CE estimate)" or "(new, owner request)" and still need dev3 calibration. At an assumed 48 points per one-week sprint (unmeasured; re-baseline after sprint 2) that is about 16 sprints for MVP, 8 for R2 and 3 for R3.

| Release | Theme | Epics with stories in it | Stories | Points |
|---|---|---|---|---|
| **MVP** | A secure Linux and Windows fleet: one overlord (Linux or Windows), Linux and Windows minions, unprivileged agents, ledger and context, fleet channel, fleet memory, T1 self-improvement (skills), core/aux split with rollback, basic observability, graduated trust modes (Advisor, Operator, Supervisor) with an audit-ready mission ledger | E01, E02, E03, E04, E05, E06, E07, E08, E09, E10, E11, E12, E13, E14, E15, E17, E18, E19, E20, E21, E22, E23, E24, E25, E26, E27, E28, E29, E30, E31, E32, E34, E36, E37 | 137 | 736 |
| **R2** | T2 aux-code self-change with gate pack and staged rollout, embedded web apps, out-of-process plugins, workflows, fleet memory consolidation, multi-user, phone approvals, catalog, App Canvas (live view, overlay, replay, takeover, board), agent side panel and optional Trellis browser extension, any-screen control (vision and virtual-desktop fallback on Linux and Windows, desktop consoles, camera walls) | E01, E02, E03, E04, E05, E06, E07, E08, E09, E10, E11, E12, E13, E14, E15, E16, E17, E18, E19, E21, E22, E23, E25, E26, E27, E28, E29, E30, E31, E32, E33, E34, E36 | 80 | 380 |
| **R3** | Polish and reach: macOS minions, code mode, tier-0 API read for app drivers, outside memory adapters, attestation, multi-step workflows, two-person approval, MCP server, public extension sources, history import | E01, E03, E04, E05, E07, E08, E12, E16, E20, E21, E24, E25, E28, E30, E32, E33, E34, E36 | 26 | 119 |
| **Total** | | 36 epics | 243 | 1235 |

Points per epic (MVP / R2 / R3 / total):

| Epic | MVP | R2 | R3 | Total | | Epic | MVP | R2 | R3 | Total |
|---|---|---|---|---|---|---|---|---|---|---|
| E01 CLI and web dashboard | 26 | 6 | 2 | 34 | | E19 Secrets vault and credential broker | 19 | 5 | 0 | 24 |
| E02 Built-in, extensible memory, skills and plugins | 23 | 21 | 0 | 44 | | E20 Model failover, cost budgets and run limits | 21 | 0 | 3 | 24 |
| E03 Built-in external memory: fast, scalable, persistent | 19 | 3 | 5 | 27 | | E21 Evaluation and regression gate | 5 | 19 | 5 | 29 |
| E04 Built-in tools and tool use | 21 | 5 | 8 | 34 | | E22 Audit ledger for privileged actions | 8 | 3 | 0 | 11 |
| E05 Agent profile, own OS account, workspace boundary | 60 | 3 | 11 | 74 | | E23 Backup, restore and disaster recovery | 8 | 8 | 0 | 16 |
| E06 Chat, cron jobs and model selection | 29 | 10 | 0 | 39 | | E24 Install, doctor and multi-OS packaging | 36 | 0 | 8 | 44 |
| E07 Always-on runtime, event hooks and event-driven workflows | 18 | 15 | 8 | 41 | | E25 Release and update channel | 7 | 5 | 4 | 16 |
| E08 Immutable, archived context and live-context management | 34 | 8 | 3 | 45 | | E26 Offline and degraded operation | 10 | 3 | 0 | 13 |
| E09 Fleet discovery on the local network (Tailscale) | 10 | 2 | 0 | 12 | | E27 Kill switch and emergency stop | 10 | 2 | 0 | 12 |
| E10 Safeguards and guardrails, rules editable online | 30 | 13 | 0 | 43 | | E28 Human steering and takeover | 3 | 5 | 5 | 13 |
| E11 One overlord per private network | 18 | 3 | 0 | 21 | | E29 Notifications and approval inbox | 8 | 7 | 0 | 15 |
| E12 Seamless, secure join and one fleet channel | 45 | 2 | 5 | 52 | | E30 Multi-user dashboard access and roles | 3 | 7 | 3 | 13 |
| E13 Fleet-wide memory | 15 | 21 | 0 | 36 | | E31 Fleet work queue (tasks, leases, review) | 18 | 8 | 0 | 26 |
| E14 Self-modification shared through fleet memory, approved by the overlord | 11 | 42 | 0 | 53 | | E32 MCP interoperability | 5 | 2 | 8 | 15 |
| E15 Main agent, subagents, and the core/aux split | 50 | 5 | 0 | 55 | | E33 Extension catalog and supply-chain trust | 0 | 8 | 5 | 13 |
| E16 Embedded external web app, controlled by the agent | 0 | 106 | 10 | 116 | | E34 Coexistence with and import from the current Hermes fleet | 3 | 5 | 5 | 13 |
| E17 Good UI and UX for all of the above | 25 | 8 | 0 | 33 | | E36  | 73 | 15 | 21 | 109 |
| E18 Observability at minion level and fleet level | 31 | 5 | 0 | 36 | | E37 Command governance: graduated trust modes | 34 | 0 | 0 | 34 |

Priority mix by points: MVP is 685 Must / 51 Should; R2 is 124 Must / 223 Should / 33 Could; R3 is 13 Should / 106 Could.

**MVP is large (629 points).** I recommend building it as two internal milestones, without changing any story's release label:

- **MVP-M1, one node:** core/aux split (E15-S03 to S07), ledger and context (E08), agent profile and OS user with sandbox and escalation on Linux and Windows (E05, including E05-S03 and E05-S10), tools (E04), memory and skills (E02, E03), chat, cron, models (E06), secrets (E19), budgets and limits (E20), kill switch (E27), audit (E22). Exit test: one Linux node and one Windows node each run one unprivileged agent for 7 days with no lost work.
- **MVP-M2, the fleet:** discovery, one overlord, join and channel (E09, E11, E12), guardrail publishing (E10), fleet memory push and pull (E13), work queue (E31), T1 self-change (E14-S01, S02; E21-S01), install line, doctor, Windows service and Windows overlord (E24), observability views (E18), notifications (E29), UI (E17), offline mode (E26), backup (E23). Exit test: overlord plus one Linux and one Windows minion, run once with a Linux overlord and once with a Windows overlord; join with no click; a skill learned on one minion is approved and used by the other.

If the MVP must shrink, the first candidates are MVP-Should stories (41 points) and moving E32-S01 (MCP) and E04-S05 (checkpoints) to R2.

Note: E16 (embedded web app, Cheng's capability 16) is wholly in R2 because it depends on the sandbox, secrets, audit and policy work landing first. If Cheng needs it earlier, it is the first R2 epic to pull forward. The App Canvas stories (v0.3) stay in R2 too; none belongs in MVP, because the canvas has nothing to show until E16-S01 and S02 exist. Build order inside E16: S01, S02, S03, S04, S12, S10, S09, S15, then S11, S13, S14, then S17 (side panel) and S18 (browser extension, moved to R2 by Cheng 2026-11-23). R3 tier 0 (S19, S20) needs A10 and S07; run spike S21 before deciding to reuse any api-anything format.

---

## 6. Decisions (formerly open questions)

Cheng decided on 2026-11-20: Q4 by his change 1 (Linux and Windows in MVP), every other question as recommended below. Defaults taken without asking, still standing: no hardware attestation before R3; web dashboard first, desktop shell added by Cheng 2026-11-21 (v0.4, R2); embedding model licence checked in architecture; Trellis' own code licence stays private.

| # | Question | Decision (2026-11-20) |
|---|---|---|
| Q1 | A minion must be on the tailnet before it can ask to join. Is **one pasted install line** (carrying a single-use, pre-tagged Tailscale key) acceptable as "seamless, no human approval"? [N§10 Q1] | Accepted: **Yes.** It is the only human act, the same as Squads v2 Q1 which you already accepted [F§1]. Everything after it is automatic. |
| Q2 | May the overlord hold a Tailscale API credential to **retag** joining nodes (pending to minion) automatically? It gives the overlord power over the tailnet's device tags. [N§10 Q2] | Accepted: **Yes, scoped**: an OAuth client limited to auth keys and the three Trellis tags, no ACL editing. Without it, each join needs your click in the Tailscale console, which breaks capability 12. |
| Q3 | Who approves **aux-code (T2) self-changes**: the overlord alone, or the overlord plus you for sensitive scopes? [M§7 Q1] | Accepted: **Overlord alone** for skills, prompts and low-risk aux code; **your co-signature** for changes touching permissions, network egress, secrets, observability or the approval path. Core changes only ever by your signed release. |
| Q4 | Which OSes must minions support **in MVP**? | **Linux and Windows, both in MVP**, and a Windows overlord must be possible (owner change, replaces the v0.1 recommendation "Linux only"). macOS is R3 "Could". Effect: E05-S03 and E24-S03 to MVP, new E05-S10 and E24-S08; real-host Windows tests with Defender and Bitdefender on [F§3]. |
| Q5 | May **raw transcripts** leave a minion (replicate to the overlord), or only derived lessons and summaries? [M§7 Q4] | Accepted: **Replicate events to the overlord** (one owner, private network; needed for fleet search, backup and audit), but items marked secret never leave the node and fleet *promotion* is always redacted. |
| Q6 | Should **approvals work from your phone** (Telegram)? [N§10 Q4] | Accepted: **Yes for low and medium risk**, with the same action-digest binding. High-risk items say "open the dashboard". Emergency stop also from the phone. |
| Q7 | Relationship to the **current Hermes fleet and Squads**: replace, or run beside? | Accepted: **Run beside** them first (E34-S01). Import Hermes profiles and skills in R2. Squads stays as is; no migration of Squads data. Decide replacement after MVP-M2 runs for two weeks. |
| Q8 | **Who may pull the fleet emergency stop** (E27-S02): only you, or also the overlord agent when an alert rule fires? | Accepted: **Overlord agent may pause single nodes** automatically on alert rules (crash loop, cap hit, failed rollback); **fleet-wide stop and clearing any stop stay with you** (and admins you name in R2). |

---

## 7. Risks (top 8)

| # | Risk | Impact | Mitigation |
|---|---|---|---|
| R1 | **Scope.** 34 epics, 1025 points; MVP alone is 629, now with Windows | Late MVP, half-built fleet | Two MVP milestones with exit tests (section 5); calibrate with dev3; freeze the protocol before parallel build [F§3] |
| R2 | **Self-modification escapes its gates** (an agent weakens a check, logging or the sandbox to pass) [M§3.1] | Silent loss of safety across the fleet | Gate pack, invariants and scorer outside the agent-writable surface; core refuses T3; human co-sign for sensitive scopes; staged rollout with auto-rollback (E14, E15, E21) |
| R3 | **OS isolation differs per OS** and breaks in the field (Ubuntu 24.04 can disable user namespaces; Windows antivirus blocks by exe path) [N§7.4, F§3] | Agents unconfined, or minions that cannot connect | `doctor` checks per OS, fails loud if no sandbox; real-host spikes N S1-S8 on Linux and Windows before build; Windows in MVP means Windows CI on a real host from sprint 1; stable signed install path |
| R4 | **Fleet-wide poisoning**: an injected lesson, skill or rule spreads to every minion through fleet memory | One compromise becomes many | Promotion is a proposal with redaction and review; untrusted-content tagging; catalog kill list; invalidate propagates on next pull (E10-S06, E13, E33) |
| R5 | **Overlord as single point of failure**, and message-broker data loss under power failure (Jepsen findings on NATS defaults) [N§3, N§5.2] | Fleet stalls or loses commands | Orphan mode on minions; registry as source of truth; strict sync policy; backups with epoch bump; no automatic election (E11, E23, E26) |
| R6 | **Cost runaway** from always-on agents, background lanes and self-improvement loops [M§2.2, M§3.1] | Large bills, the 146-call class of incident | Per-task caps, daily and monthly budgets with hard stop, separate cheap lanes, cost per proposal shown (E20) |
| R7 | **Upstream drift.** Pi Gen 2 is experimental and Hermes is about 1.2M LOC and fast-moving [P§0, H§0] | Borrowed designs go stale; ports break | Borrow formats and contracts, not code; no dependency on Pi Gen 2 or Hermes internals; quarterly upstream review (E25-S05) |
| R8 | **Name confusion.** The fleet already ships a VAOS Overlord (Squads) app (`~/dfac-app`, `:8849`). Cheng decided (2026-11-20) that the Trellis overlord is a different thing, keeps its name, and the app is neither renamed nor reused [F§5]. The risk left is readers and agents mixing the two in cards, health URLs and wiki pages | Work or fixes landing on the wrong system | Glossary line in this PRD; write "Trellis overlord" wherever a sentence could mean either; every Trellis identifier prefixed `trellis` (CLI, services, tags `tag:trellis-*`, app registry id); never reuse Squads ports (8790, 8791, 8849), paths or app ids; mission cards and wiki pages tagged `trellis-harness`. Reuse Squads *lessons*, not Squads code or apps |

---

## 8. Traceability: Cheng's capabilities to epics

Every one of Cheng's 18 capabilities maps to its own epic (same number) plus the added epics that it depends on.

| # | Cheng's capability (short) | Primary epic | Supporting epics |
|---|---|---|---|
| 1 | CLI and web dashboard | E01 | E17, E30 |
| 2 | Built-in, extensible memory, skills, plugins | E02 | E33, E34 |
| 3 | Fast, scalable, persistent external memory | E03 | E13, E23 |
| 4 | Built-in tools and tool use | E04 | E32, E16 |
| 5 | Agent profile, own non-admin account, workspace, admin approval outside | E05 | E19, E10, E22, E29 |
| 6 | Chat, cron jobs, model selection | E06 | E20, E29 |
| 7 | Never sleeps; event hooks; events in workflows | E07 | E18, E26, E27 |
| 8 | Immutable archived context; small live context; handovers; compression | E08 | E03, E13 |
| 9 | Find each other on the network (Tailscale) | E09 | E24 |
| 10 | Safeguards and guardrails, rules editable online | E10 | E21, E22, E27 |
| 11 | One overlord per private network | E11 | E23, E26 |
| 12 | Join by request, overlord approves, no human; one reliable channel | E12 | E31, E24, E19 |
| 13 | Fleet-wide memory | E13 | E03 |
| 14 | Self-modification shared via fleet memory, overlord approves | E14 | E21, E25, E33 |
| 15 | Main agent and subagents; small fixed core plus changeable aux | E15 | E25, E31 |
| 16 | External web app inside the harness, agent controls it | E16 | E28, E19 |
| 17 | Good UI/UX for all of the above | E17 | E01, E29, E30 |
| 18 | Observability at minion and fleet level | E18 | E22 |

Added epics and the capability they serve most: E19 → 5, 16; E20 → 6; E21 → 14; E22 → 5, 10; E23 → 11; E24 → 9, 12; E25 → 14, 15; E26 → 7, 11; E27 → 7, 10; E28 → 16, 17; E29 → 5, 6; E30 → 1, 17; E31 → 12, 15; E32 → 4; E33 → 2, 14; E34 → 2. **E36 Missions** is not a single-capability epic but the operational wrapper over the whole fleet: it makes Cheng's "one place to see and steer the fleet" (goal G7) the home screen — missions are the map, the dashboard is the supporting console. It depends on E16 (panes), E17 (shell), E28 (steering), E29 (approvals), E31 (queue) and E18 (observability). E37 (trust modes, 2026-11-25) → 10, 16, 17: how far the agents act on their own in a mission (Advisor, Operator, Supervisor) and the audit-ready record of it; it depends on E16 (pane acts and approvals), E22 (ledger), E27 (stop), E28 (take over, steer) and E36 (missions).

*End of PRD v0.6.5 (E37 trust modes added 2026-11-25 as MVP, any-screen control release 2; E36 Missions added 2026-11-23, tabbed page and side panels, mission core MVP in sprints 9-10, app-agnostic with code change to meet the mission, layout kanban + chat with side panels, the mission epic's numbers are ChiefEngineer estimates, not yet dev3-calibrated).*
