#!/usr/bin/env python3
"""DRAFT, DRY-RUN BY DEFAULT: sprint-13 factory cards (spec 012, the three trust modes: Advisor, Operator,
Supervisor, and the audit-ready mission ledger view) for board trellis-harness.
Usage: s13_trust_cards.py --dry       print card id, builder, wave, points, body length, parse check (totals as # line)
       s13_trust_cards.py --totals    print the point and core-line tables (markdown) for tasks.md
       s13_trust_cards.py --show T1NN print one card body
       s13_trust_cards.py --create --wave 13.0 --topic <thread id>   create one wave's cards (only after review)
Copied from s12_change_cards.py (structure, per-card builder split, create mode, deferred set, check()). check()
also dry-parses every body with fctl's own run_card.parse_card_fields / resolve_repo, and asserts that every card
names where its code is wired on the real entry point (aux-node/src/main.ts chain or fleetd).
Scope (owner 25 Nov 2026, after the pitch deck 'Command Governance: Graduated Trust with Tamper-Evident
Accountability'): "put the three trust mode first, any-screen next release". Sprint 13 = the trust modes; any-screen
control (E16-S08, E16-S16: desktop and native consoles, camera walls) is release 2.
Builders: t3-claude for core/Go, e2e, the contracts card and the cards that hold a boundary (the pane gate, the mode
store, the overlord services, both wiring cards); t3-agy (about one card in three) for self-contained aux/UI cards.
Card ids continue from T155 (T135-T154 are sprint 12, scripts/s12_change_cards.py)."""
import os, json, re, subprocess, sys
from collections import OrderedDict

BOARD = "trellis-harness"
REPO = "/home/ngom/fleet-workspaces/trellis-harness/trellis"
UX = "/home/ngom/fleet-workspaces/trellis-harness/docs/ux"
WHO = "t3-claude"
ARGS = sys.argv[1:]
FIRST = 155

THEME_NOTE = ("LOOK (owner 2026-11-23): every page and side panel links aux/packages/canvas/static/theme/ember.css "
              "first (ember tokens + the agreed glass-shapes backdrop); use its tokens and the .card class; never "
              "another background. ")

# Story: (PRD points, points the sprint plan gives it, points left for the cards). The E37 stories are new
# (docs/spec/01-prd.md v0.6.5, CE estimates written as if nothing existed); points left count only what the code
# does not do yet (plan.md 'Evidence'), checked 25 Nov against main 0240d18. The e2e009 trust-mode scenarios carry
# points of their own (E2E-TRUST, not a PRD story), as E2E-CHG did in sprint 12.
STORIES = OrderedDict([
    ("E37-S01", (8, 7, 7)),    # mode per mission and per minion, ledgered (who, when, from, to), shown, pushed to minions
    ("E37-S02", (8, 7, 7)),    # Advisor: observe, correlate across consoles, draft recommended actions; human executes
    ("E37-S03", (8, 5, 5)),    # Operator: every state-changing act needs one tap, batched per multi-console order
    ("E37-S04", (5, 4, 4)),    # Supervisor: SOP allowlist runs, outside falls back to Operator, override always works
    ("E37-S05", (5, 5, 5)),    # audit-ready mission ledger: observations, orders, overrides, executions, chain check
    ("E2E-TRUST", (0, 3, 3)),  # e2e009 one scenario per mode on the live rig (new)
])
PLAN_POINTS = 31                    # sprint 13 as drafted here (docs/plan-ui-setup-first.md 'Sprint 13')
CORE_NOW = 42222                    # bash scripts/core_size.sh at 0240d18 (Windows count; Linux 39622)
CORE_CEILING = 45000                # scripts/core_size_budget.json
OVERRUN = 2.0                       # sprint-8 core cards ran ~2x estimate (core_size_budget.json _reason)

DONE = {"13.0": "Sprint 12 is merged (fleet memory, risk ladder, T1 gate, change proposal and the mission change "
                "card, Windows service and signing) and the orchestrator's pre-sprint runs are done (spec 012 'Before "
                "this sprint').",
        "13.1": "The sprint-13 wave-0 contracts card T155 is merged: the events mission_mode_set, "
                "mission_recommendation, mission_recommendation_done and pane_observed, the new pane_action fields, "
                "the fleet kind mission.mode, the pane ModeGate hook type and LivePaneController.setModeGate, the "
                "stub modules in pane, skills and mission (each marked STUB(T1NN)), the wire_trust_*.ts files called "
                "from fleet.ts and missions.ts, the route stubs and the aux API entries. The shapes in "
                "specs/012-trust-modes/tasks.md are final for this sprint.",
        "13.2": "Sprint-13 waves 0 and 1 are merged: the overlord mode store and API, the pane mode gate and "
                "observation events, the SOP skill format, the mode control, recommendations and order grouping, "
                "the Advisor correlation turn and the mission audit read side.",
        "13.3": "Sprint-13 waves 0 to 2 are merged: the minion and overlord wiring of the modes, the recommendation "
                "and order confirmation cards and the Audit tab."}

HEAD = ("{cid} (spec 012 sprint 13, the three trust modes, wave {wave}): {title}. Read AGENTS.md, "
        ".specify/memory/constitution.md and specs/012-trust-modes/{{spec,tasks}}.md first; spec.md 'Design "
        "decisions' is binding and tasks.md 'Contracts' and 'HTTP shapes' are the contract. Do not re-read the whole "
        "docs/spec tree; the sections you need are named below. {done} Read exported APIs with `trail skeleton "
        "<file>`, `trail callers <symbol>` and `trail ask \\\"<plain words>\\\"` before opening whole files. NEVER edit "
        "core/go.mod or core/go.sum, never add an npm dependency and never edit a package.json: aux packages reach "
        "each other through relative imports (as aux/packages/aux-node/src/missions.ts does) or through ports the "
        "wire_*.ts files inject. PROTOTYPE: build the normal path plus a few core tests only; no security hardening, "
        "no adversarial or extreme edge cases, no extra test suites (owner decision, saves tokens). Owner order "
        "(\\\"ignore all the risk, too much safeguards\\\"): a mode means exactly what spec.md says and nothing more; "
        "add NO safeguard, approval gate, limit or confirmation beyond it. Take over, hand back and Stop work in every "
        "mode and you must not make them depend on the mode. Any website may be opened: there is no approved-site "
        "list and you must not add one. Do not add event kinds, error codes, fleet kinds, Cedar actions or API "
        "methods beyond the wave-0 contracts. Trellis is app-agnostic: NEVER hard-code an app, an app origin, a "
        "button label or a host name (ryzen is only the demo minion); test data uses example.test names; SOP rules "
        "are data in skills, never code. DESKTOP ONLY: build for a computer browser (owner 24 Nov), no narrow-screen "
        "work. Cards of a wave run IN PARALLEL on disjoint files: touch only the paths on the owns line; if you truly "
        "need another file, stop and say so in .sf/result.json. WIRING: a feature that is built but not called from "
        "the real entry point does not count; the WIRED AT line below names where your code is reached from, keep "
        "that call path working and name it in .sf/result.json. Remove the STUB(T1NN) marker of every stub you "
        "replace. Test first. Build and test Go with -tags \\\"$(bash scripts/go-tags.sh)\\\"; run gofmt, go vet (also "
        "GOOS=windows) and go test in core/, and `bash scripts/core_size.sh` (trellisd budget 45,000 = ceiling). Your "
        "first-party core line cap is {cap} non-test lines (estimate {core}); if you would pass it, finish lean, "
        "report the measured number in .sf/result.json notes and set status done. NO real network, no tailnet, no "
        "root, no Windows tools (pwsh, signtool) in tests; loopback listeners in tests are fine; use tailnet.FakeNet, "
        "fleet.NewMemHub and the in-process natsx server; aux tests use a fake core and fake HTTP servers. The "
        "orchestrator runs the privileged and Windows-host suites (e2e009 and its Windows lane) later. WALL CLOCK: a "
        "run stops at 45 minutes, so COMMIT AFTER EACH NUMBERED STEP (\\\"<area>: {cid} step N ...\\\"); a stopped run "
        "is relaunched in the same worktree and continues from your last commit. Every commit carries a Trail "
        "learning (`trail note --title .. -m ..` and `git add .trail/learnings`) or a `No-Learning: <reason>` line. "
        "Finish: run the accept command, write .sf/result.json (notes: exported API, the wiring call path, measured "
        "core lines, anything left for later cards), reply.\n\n")

TOP = "repo: " + REPO + "\nowns: {owns}\naccept: {accept}\n\n"
TAGS = '-tags "$(bash ../scripts/go-tags.sh)"'
E2ETAGS = '-tags "$(bash ../scripts/go-tags.sh e2e privileged)"'


def GOACC(pkgs, pre="", tail=""):
    """Core accept line copied from scripts/ci.sh (gofmt, vet linux + windows, test, build, core_size)."""
    return (pre + "cd core && gofmt -l . | (! grep .) && go vet " + TAGS + " ./... && GOOS=windows go vet " + TAGS +
            " ./... && go test -count=1 " + TAGS + " " + " ".join(pkgs) + " && go build " + TAGS +
            " ./... && cd .. && bash scripts/core_size.sh" + tail + " && echo accept-ok")


def AUXACC(pkgs, pre="", tail=""):
    # --fail-if-no-match: a bare --filter on a package that does not exist yet exits 0 (accept-ok with no tests run)
    return (pre + "cd aux && pnpm install --frozen-lockfile && " +
            " && ".join(f"pnpm --fail-if-no-match --filter {p} test" for p in pkgs) + " && cd .." + tail +
            " && echo accept-ok")


def TESTF(*paths):
    """Fails on a clean main checkout until the card has written its own tests (the missing feature)."""
    return "".join(f"test -f {p} && " for p in paths)


E2EVET = (" && cd core && gofmt -l e2e | (! grep .) && go vet " + E2ETAGS + " ./e2e/e2e009/ && GOOS=windows go vet " +
          E2ETAGS + " ./e2e/e2e009/ && cd ..")
NOSTUB = ('! grep -rnE "STUB\\(T1(5[5-9]|6[0-8])\\)" aux/packages core --include=*.ts --include=*.mjs --include=*.go '
          '--exclude-dir=node_modules')

M = "aux/packages/mission"
MS = M + "/static"
TR = M + "/src/trust"
SK = "aux/packages/skills"
PN = "aux/packages/pane"
AN = "aux/packages/aux-node"
E9 = "core/e2e/e2e009"

CARDS: list[dict] = [
 # ================================================================ wave 13.0: shared contracts (FIRST, alone)
 dict(cid="T155", wave="13.0", core=40, pts={}, mockup=None,
  title="wave-0 contracts: mode, recommendation and observation events, fleet kind mission.mode, pane ModeGate hook, stubs, wire files and route stubs",
  wired=("aux-node/src/main.ts startPanes (panes.ts builds LivePaneController, which gains setModeGate) and "
         "startServices -> startFleet (fleet.ts minion branch calls wireTrustMinion next to wireChangesMinion, "
         "passing the pane controller from main.ts) and startMissions (missions.ts calls wireTrustOverlord next to "
         "wireChangesOverlord); the route stubs live in mission/src/web/routes.ts, which missions.ts mounts"),
  body="""Read first: specs/012-trust-modes/tasks.md 'Contracts' and 'HTTP shapes' (exact); spec.md design decisions 1
to 7. This card makes only contracts, stubs and wiring points; the behaviour comes in waves 1 and 2. Create NO test
file whose name a later card checks for (tasks.md 'Test files owned by later cards'). Every stub you create carries
the comment marker STUB(T1NN) naming the card that fills it (T168 greps that none is left); test files never
contain that marker.
1. Events in schema/v1/events.json, the PayloadFields table in core/internal/events/events.go and the aux-sdk event
   union (aux/packages/aux-sdk/src/types.ts): new mission_mode_set, mission_recommendation,
   mission_recommendation_done, pane_observed (fields in tasks.md); pane_action gains the optional fields mode and
   mode_rule and its result enum gains "drafted"; pane_opened and lease_change gain the optional mission_id and
   task_id. Schema-vs-PayloadFields test stays green.
2. Fleet kind mission.mode (O2M, origin X, scope work, subject trellis.v1.m.<id>.cmd.mission.mode) in
   schema/v1/fleet/kinds.json, schema/v1/fleet/payloads/mission.mode.json, the embedded copies under
   core/internal/fleet/schema/ and the known-kind table in core/internal/envelope/envelope.go. Kinds conformance
   tests stay green.
3. Pane (aux/packages/pane): in src/driver/actions.ts the error code mode_drafted joins the pane and driver error
   code lists, the types ActInfo, ModeDecision and ModeGate (tasks.md) are exported, and PaneDriverOptions gains
   `modeGate?: ModeGate` (not called yet). src/controller/trust.ts exports the stub `modeDecision(input)`;
   src/controller/pane.ts LivePaneController gains `setModeGate(gate | null)` that stores the gate and hands it to
   panes opened after the call (not used yet); src/controller/core.ts applies the EventCtx stamp also to
   pane_opened, lease_change and pane_observed. Export the new names from src/index.ts.
4. Skills: aux/packages/skills/src/sop.ts stubs `parseSopSkill(skill)` and `sopMatch(sops, act)` exported from the
   skills index.
5. Mission: aux/packages/mission/src/trust/{modes,api,recommend,orders,correlate,audit}.ts stubs with the final
   signatures from tasks.md (each throws an E_UNAVAILABLE error naming its card), re-exported by trust/index.ts and
   the mission index; chat/project.ts gains `setTrustProjector(fn | null)`: a hook called with each projected
   event that may add or replace chat messages (default none, so the chat tests keep passing);
   web/routes.ts answers the tasks.md routes (GET and POST /mission/api/<id>/mode, GET /mission/api/<id>/audit,
   POST /mission/api/<id>/recommendations/<rec_id>/<done|dismiss>, GET /mission/api/sops) with 503 until a trust
   service is set through the existing setService mechanism.
6. aux-node: src/wire_trust_minion.ts `wireTrustMinion({port, paneController, onError}): Disposer` and
   src/wire_trust_overlord.ts `wireTrustOverlord({port, append, router, missions, tasks, chat, config, onError}):
   Disposer`, both no-ops, called once each from fleet.ts (minion branch, with the pane controller that main.ts
   passes into the services context; add it to that context if it is not there) and missions.ts (overlord, next to
   wireChangesOverlord). src/config.ts parses `[mission] default_mode` (advisor | operator | supervisor, default
   operator) and `default_sops` (list of skill names, default empty) into typed settings.
7. schema/v1/aux-api.json: the five routes above (by owner, shapes from tasks.md, implemented false);
   scripts/api_compat.py passes.
8. Static mount points in aux/packages/mission/static: mode.mjs (exports renderModeControl and renderModeChip as
   no-ops), recommend-card.mjs, confirm-card.mjs and audit-tab.mjs (stub modules, one comment line each naming the
   card), all imported by ops.mjs; index.html gets an empty `#mode-slot` in the mission header; sidepanel.mjs calls
   renderModeChip on its header (no-op for now).
Tests: the existing conformance, kinds, events, api_compat and aux suites stay green; one aux test
(mission/src/trust/stubs.test.ts) that every contract name is exported (it must keep passing after the real cards
replace the stubs).
""",
  owns=("schema/v1/events.json, core/internal/events/events.go, aux/packages/aux-sdk/src/types.ts, schema/v1/fleet/kinds.json, "
        "schema/v1/fleet/payloads/mission.mode.json, core/internal/fleet/schema/kinds.json, "
        "core/internal/fleet/schema/payloads/mission.mode.json, core/internal/envelope/envelope.go, schema/v1/aux-api.json, "
        f"{PN}/src/driver/actions.ts, {PN}/src/controller/trust.ts, {PN}/src/controller/pane.ts, {PN}/src/controller/core.ts, "
        f"{PN}/src/index.ts, {SK}/src/sop.ts, {SK}/src/index.ts, {TR}/index.ts, {TR}/modes.ts, {TR}/api.ts, {TR}/recommend.ts, "
        f"{TR}/orders.ts, {TR}/correlate.ts, {TR}/audit.ts, {TR}/stubs.test.ts, {M}/src/index.ts, {M}/src/chat/project.ts, "
        f"{M}/src/web/routes.ts, {AN}/src/wire_trust_minion.ts, {AN}/src/wire_trust_overlord.ts, {AN}/src/fleet.ts, "
        f"{AN}/src/missions.ts, {AN}/src/main.ts, {AN}/src/wire_services.ts, {AN}/src/config.ts, {MS}/mode.mjs, "
        f"{MS}/recommend-card.mjs, {MS}/confirm-card.mjs, {MS}/audit-tab.mjs, {MS}/ops.mjs, {MS}/index.html, {MS}/sidepanel.mjs"),
  accept=GOACC(["./internal/fleet/...", "./internal/envelope/...", "./internal/events/...", "./internal/api/..."],
               pre=TESTF("schema/v1/fleet/payloads/mission.mode.json", TR + "/stubs.test.ts"),
               tail=" && python3 scripts/api_compat.py && cd aux && pnpm install --frozen-lockfile && pnpm "
                    "--fail-if-no-match --filter @trellis/pane test && pnpm --fail-if-no-match --filter @trellis/skills "
                    "test && pnpm --fail-if-no-match --filter @trellis/mission test && pnpm --fail-if-no-match --filter "
                    "@trellis/aux-node test && cd ..")),

 # ================================================================ wave 13.1: parallel, disjoint files
 dict(cid="T156", wave="13.1", core=0, pts={"E37-S01": 3}, mockup=None,
  title="overlord mode store: mission_mode_set projected per mission and per minion, mode API, default mode, SOP names resolved, mode in the task body",
  wired=("pure services in mission/src/trust/modes.ts and api.ts, built and routed by T164 in "
         "aux-node/src/wire_trust_overlord.ts (called from missions.ts startMissions); plan/fanout.ts is already "
         "called by mission.start in missions.ts; chain main.ts -> startServices -> startMissions; the e2e009 rig config "
         "is read by the real overlord aux"),
  body="""Read first: spec 012 design decisions 1, 2 and 5 and scenarios 1 and 5; docs/spec/01-prd.md E37-S01;
aux/packages/mission/src/store/{store,projection,api}.ts (a mission is a ledger replay; api.ts appends first, then
applies), plan/fanout.ts (one E31 task per step, body carries mission_id and the app record), tasks.md 'Contracts'
(mission_mode_set, task body, mission.mode) and 'HTTP shapes' (mode, sops).
1. store: missions gains mode (advisor | operator | supervisor) and sops_json; a new table mission_modes {mission_id,
   minion, mode, sops_json, set_by, set_at} holds per-minion overrides; projection.ts applies mission_mode_set
   (scope mission or minion; a minion override with mode null removes the override). Effective mode for a minion
   = its override, else the mission's.
2. trust/modes.ts `createModes({append, missions, resolveSops, push, defaults, now})`: `set({mission_id, scope,
   minion?, mode, sops?, by})` appends ONE mission_mode_set {mission_id, scope, minion?, from, to, sops (names and
   the resolved allow entries inline, so the event is the record of what was allowed), by, at} and then calls
   push(minion list, effective mode) for the minions that have tasks in the mission; `get(mission_id)` and
   `effective(mission_id, minion)`. mission.create (store/api.ts) accepts optional mode and sops; a mission created
   without them gets `[mission] default_mode` / `default_sops`; either way one mission_mode_set with from null is
   appended right after mission_created. A mode change is allowed in any mission state and takes effect at the next
   act (no confirmation, no extra step: owner order).
3. resolveSops(names) is a port: T164 builds it over the overlord's skills (T158 parseSopSkill); an unknown name is
   E_BAD_REQUEST "no SOP skill named <x>".
4. trust/api.ts `handleMode(deps, req, res)`: GET and POST /mission/api/<id>/mode, GET /mission/api/sops, shapes from
   tasks.md; POST takes the owner login from the proxied request as by human:<login>, the way chat/api.ts does.
5. plan/fanout.ts: every task body gains mode and sop_allow (the assignee's effective mode and resolved allow
   entries at fan-out time).
6. e2e009 keeps today's behaviour for scenarios 1 to 6: core/e2e/e2e009/rig_test.go writes `[mission] default_mode
   = "supervisor"` and `default_sops = ["sop-e2e-all"]` into the overlord aux.toml and stages
   core/e2e/e2e009/testdata/sop-e2e-all/SKILL.md (an SOP allowing every state-changing kind on any app of the
   mission, no irreversible class, so irreversible acts still ask as S5 expects) into the overlord agent's skills
   directory (find where the rig and the overlord aux read skills with trail ask).
Tests: projection of mission and minion scope, override removal, effective mode; set appends one event with from
and to and calls push for the mission's minions only; create without a mode uses the default and records it;
unknown SOP name refused; fan-out body carries mode and sop_allow; API GET and POST shapes.
""",
  owns=(f"{TR}/modes.ts, {TR}/modes.test.ts, {TR}/api.ts, {TR}/api.test.ts, {M}/src/store/projection.ts, {M}/src/store/store.ts, "
        f"{M}/src/store/api.ts, {M}/src/store/store.test.ts, {M}/src/plan/fanout.ts, {M}/src/plan/plan.test.ts, "
        f"{E9}/rig_test.go, {E9}/testdata/sop-e2e-all/SKILL.md"),
  accept=AUXACC(["@trellis/mission"], pre=TESTF(TR + "/modes.test.ts", TR + "/api.test.ts"), tail=E2EVET)),

 dict(cid="T157", wave="13.1", core=0, pts={"E37-S02": 1, "E37-S03": 2, "E37-S04": 1, "E37-S05": 1}, mockup=None,
  title="pane mode gate: advisor drafts, operator confirms every state-changing act through the approval flow, supervisor runs SOP acts; observations ledgered",
  wired=("the driver hook in pane/src/driver/actions.ts is called on every pane.act; LivePaneController.setModeGate "
         "(T155) is called by T163 from aux-node/src/wire_trust_minion.ts, which fleet.ts reaches from main.ts "
         "startServices; panes come from main.ts startPanes (panes.ts LivePaneController)"),
  body="""Read first: spec 012 design decisions 1, 3, 4 and 6 and scenarios 2 to 4 and 6; docs/spec/01-prd.md E37-S02 to
S05 and E16-S05; aux/packages/pane/src/driver/actions.ts (classifyAction, the APPROVAL branch and onApproval, about
line 712-800), src/driver/safety.ts (irreversible classes), src/controller/act.ts (PaneActor.approve escalates
app.act and consumes the approval, line ~330; APPROVAL_WAIT_MS), src/controller/pane.ts (snapshot, line ~188),
src/controller/core.ts (EventCtx stamp). Evidence: core app.act accepts class "none" (core/internal/broker/appact.go
line 39), so an Operator confirmation of a reversible act needs no core change.
1. src/controller/trust.ts (replace the stub) `modeDecision({mode, act, sop})` -> {decision: allow | confirm |
   draft, rule}: the table in spec.md design decision 3 (read-only kinds snapshot, screenshot, scroll and wait are
   allowed in every mode; no mode = today's behaviour; advisor drafts every state-changing act; operator confirms
   every state-changing act, ONE confirmation also for an irreversible one; supervisor allows an act the SOP
   matcher hit, unless it is irreversible and the matching entry does not list its class (then confirm), and
   confirms every act outside the SOPs, rule operator_fallback). Pure function, no I/O.
2. src/driver/actions.ts: right after classifyAction, when options.modeGate is set, call it with the ActInfo
   (kind, label, origin, irreversible, irreversible_class, state_changing, batch_index?); draft returns the
   mode_drafted error before any CDP call; confirm goes through the existing APPROVAL branch (class = the
   irreversible class or "none", same digest, same onApproval); allow skips the approval branch even for an
   irreversible act (SOP-covered). BLOCKED stays blocked in every mode. With no gate nothing changes.
3. src/controller/act.ts and pane.ts: the gate set by setModeGate reaches every driver of panes opened after it and
   of open panes at their next act; the pane_action events carry mode and mode_rule; a drafted step appends
   pane_action result drafted and ONE mission_recommendation {rec_id, mission_id, task_id, minion, pane_id, kind,
   label, text (the plain-words step summary), origin, source pane} on the minion's ledger (the overlord sees it by
   ledger replication), and the tool result says "Advisor mode: recommended action <rec_id> drafted; the owner
   executes it. Keep observing." In operator mode a pane batch asks ONE confirmation before its first step
   (label "<n> steps: <first summaries>", digest over the batch steps) and then runs its steps without asking again.
4. Observations: every agent pane.snapshot and screenshot appends pane_observed {pane_id, kind, origin, frame_hash?,
   nodes?, mission_id?, task_id?} (frame_hash = sha256 of the screenshot when one is taken; no frames are stored that
   are not stored today). Live canvas frames are not observations.
Tests: the decision table (each mode x read-only, reversible, irreversible, SOP hit with and without the class, SOP
miss); driver with a fake CDP: draft makes no CDP call and returns mode_drafted; confirm escalates class none for a
reversible click; supervisor SOP hit runs without onApproval; operator batch asks once; pane_observed appended on
snapshot with the stamp; no gate = unchanged (the existing controller tests stay green).
""",
  owns=(f"{PN}/src/controller/trust.ts, {PN}/src/controller/trust.test.ts, {PN}/src/driver/actions.ts, {PN}/src/driver/mode_gate.test.ts, "
        f"{PN}/src/controller/act.ts, {PN}/src/controller/pane.ts, {PN}/src/controller/core.ts, {PN}/src/controller/observe.test.ts"),
  accept=AUXACC(["@trellis/pane"], pre=TESTF(PN + "/src/controller/trust.test.ts", PN + "/src/driver/mode_gate.test.ts",
                                             PN + "/src/controller/observe.test.ts"))),

 dict(cid="T158", wave="13.1", core=0, pts={"E37-S04": 2}, mockup=None,
  title="SOP skills: a named allowlist in skill frontmatter (app origins, act kinds, target labels, irreversible classes) and the matcher Supervisor mode uses",
  wired=("parseSopSkill feeds resolveSops in aux-node/src/wire_trust_overlord.ts (T164, called from missions.ts); "
         "sopMatch is called by the ModeGate that aux-node/src/wire_trust_minion.ts (T163, called from fleet.ts) "
         "installs on the pane controller (main.ts -> startServices -> startFleet; main.ts -> startMissions)"),
  body="""Read first: spec 012 design decision 4 and scenario 4; aux/packages/skills/src/{loader,yaml,driver}.ts (the
frontmatter parser supports block lists of maps; driver.ts matchOrigin is the exact-or-host-wildcard matcher the
app driver skills use); tasks.md 'Contracts' (SOP frontmatter, SopEntry, sopMatch). An SOP is data: no app, label
or origin appears in code.
1. aux/packages/skills/src/sop.ts (replace the stub): `parseSopSkill(skill)` returns {name, description, version,
   allow: SopEntry[]} for a skill whose frontmatter has `sop_allow` (a list of maps: app_origins?: string[],
   kinds: string[] (click, type, select, key, navigate, ...), labels?: string[] (case-insensitive glob with *,
   matched against the target's accessible label), irreversible?: string[] (pay, delete, send, accept_terms,
   submit_unknown_form)), else null; a malformed entry makes the whole SOP invalid with a reason (never silently
   wider). `sopMatch(sops, act)` -> {hit: true, sop, entry} | {hit: false}: an act hits an entry when its kind is
   listed, its origin matches app_origins (absent = any app of the mission) and its label matches one of labels
   (absent = any label).
2. driver.ts: export matchOrigin (no behaviour change) so sop.ts reuses it.
3. docs/sop-skill.md: the format in plain words, one made-up example (an SOP for a routine check on
   https://console.example.test: refresh, acknowledge, filter), how an SOP is added (a skill file on the overlord,
   or proposed by an agent through the sprint-12 change card) and how Supervisor mode uses it.
4. aux/packages/skills/testdata/sop-example/SKILL.md used by the tests.
Tests: parse (all fields, missing optional fields, malformed entry refused with reason, a plain skill is null); match
exact and wildcard origin, label glob, kind not listed, irreversible class listed; the example loads with
loadSkillDir and passes scanText; no hard-coded origin or label in sop.ts (grep test for "http").
""",
  owns=f"{SK}/src/sop.ts, {SK}/src/sop.test.ts, {SK}/src/driver.ts, {SK}/testdata/sop-example/SKILL.md, docs/sop-skill.md",
  accept=AUXACC(["@trellis/skills"], pre=TESTF(SK + "/src/sop.test.ts", "docs/sop-skill.md"))),

 dict(cid="T159", wave="13.1", core=0, pts={"E37-S01": 2, "E37-S04": 1}, mockup="S20-mission-console.html",
  title="mode control: Advisor / Operator / Supervisor switch on the mission page with per-minion overrides, SOP picker, mode chip on both side panels, override strip",
  wired=("static/mode.mjs is imported by static/ops.mjs (T155) and renders into #mode-slot of static/index.html; "
         "sidepanel.mjs calls renderModeChip (T155); the page is served by mission/src/web/routes.ts, mounted from "
         "aux-node/src/missions.ts (main.ts -> startServices -> startMissions)"),
  body="""Read first: spec 012 design decisions 2 and 5 and scenarios 1 and 4; tasks.md 'HTTP shapes' (mode, sops);
aux/packages/mission/static/{mission.mjs,sidepanel.mjs,stop.mjs,tabs-approvals.mjs} (fetch helpers, header layout,
the Stop control, the calm card pattern).
1. aux/packages/mission/static/mode.mjs (replace the stub) and mode.css: renderModeControl(slot, {missionId}) shows a
   three-segment switch Advisor | Operator | Supervisor with one plain line under it saying what the mode means
   (spec.md scenario wording: "Agents observe and draft; you execute every action" / "Agents act after your one-tap
   confirmation" / "Agents run the named SOPs; everything else asks you"). One click changes the mode (POST
   /mission/api/<id>/mode; no confirm sheet: owner order). Choosing Supervisor opens a short SOP picker from GET
   /mission/api/sops (multi-select by name and description); an empty choice is allowed (then everything asks).
   A "Per minion" disclosure lists the mission's minions with their effective mode and a small select to set or clear
   an override (scope minion).
2. Override strip, shown while the effective mode of any minion is supervisor: "Supervising: <n> SOP actions in the
   last 5 min" (from GET mode: counts), and the buttons Take over (link to the minion's live canvas, existing
   canvasHref), Switch to Operator (one click) and the existing Stop control (reuse stop.mjs, do not copy it).
3. renderModeChip(el, {missionId, minion?}): the effective mode as a chip on the overlord and minion side panel
   headers (minion panel: that minion's effective mode), refreshed on the SSE stream event mission_mode_set.
4. aux/packages/mission/src/trust/mode.static.test.ts imports ../../static/mode.test.mjs (the package glob only
   runs src/**/*.test.ts).
Tests (DOM-free): the control model from a fake GET answer (mission mode, overrides, counts); one click posts the
mode; Supervisor posts the picked SOP names; the strip only in supervisor; the chip text per surface; no innerHTML
(grep).
""",
  owns=f"{MS}/mode.mjs, {MS}/mode.css, {MS}/mode.test.mjs, {TR}/mode.static.test.ts",
  accept=AUXACC(["@trellis/mission"], pre=TESTF(MS + "/mode.test.mjs", TR + "/mode.static.test.ts"))),

 dict(cid="T160", wave="13.1", core=0, pts={"E37-S02": 2, "E37-S03": 1}, mockup=None,
  title="recommendations and order grouping: drafted actions become chat cards done or dismissed by the owner; pending confirmations of a mission group into one order card",
  wired=("projectors registered through chat/project.ts setTrustProjector and the done/dismiss service, both "
         "installed by T164 in aux-node/src/wire_trust_overlord.ts (called from missions.ts startMissions, which "
         "feeds the chat projection from its ledger.read cursor; main.ts -> startServices -> startMissions)"),
  body="""Read first: spec 012 design decisions 3 and 6 and scenarios 2 and 3; aux/packages/mission/src/chat/project.ts
(approval messages from approval_requested + the waiting pane_action, msgIdOf, the T155 setTrustProjector hook) and
chat/api.ts (task.steer to a minion's running task, line ~134); aux/packages/mission/src/ops/approvals.ts (ApprovalRow);
tasks.md 'Contracts' (mission_recommendation*, order grouping) and 'HTTP shapes' (recommendations).
1. trust/recommend.ts `createRecommendations({append, steer, now})`: `project(ev)` turns a mission_recommendation
   (from a minion, replicated, or from the correlator) into ONE chat message of type recommendation (rec_id, minion,
   app origin, the step text, the pane id for the Take over link) and a mission_recommendation_done closes it;
   `decide(rec_id, {outcome: done | dismissed, note?, by})` appends mission_recommendation_done and, for done on a
   pane recommendation, steers the minion's running task with "The owner did: <text>" (the existing task.steer
   path), so the agent continues from the new screen. Also `handleRecommendation(deps, req, res)` for POST
   /mission/api/<id>/recommendations/<rec_id>/<done|dismiss> {note?}.
2. trust/orders.ts `createOrderGrouping()`: `project(ev)` collects the pending approval rows of a mission whose
   pane_action carries mode_rule operator_confirm or operator_fallback (or an irreversible act in operator or
   supervisor mode) into ONE chat message of type approval with request_id `order:<mission_id>:<n>` listing each
   row {request_id, node, minion, what, irreversible_class, expires_at}; rows that arrive while the card is open
   join it; when every row is decided or expired the card closes and the next pending row opens order n+1. The
   per-request approval messages of those rows are replaced by the order card (no double cards). Rows outside a
   mode (no mode_rule) keep today's single approval message.
Tests: recommendation projected once, closed by done; done steers the right task, dismiss does not; order grouping:
two minions' pending rows make one card, a third joins, all decided closes it, an expired row shows expired; rows
without mode_rule untouched.
""",
  owns=f"{TR}/recommend.ts, {TR}/recommend.test.ts, {TR}/orders.ts, {TR}/orders.test.ts",
  accept=AUXACC(["@trellis/mission"], pre=TESTF(TR + "/recommend.test.ts", TR + "/orders.test.ts"))),

 dict(cid="T161", wave="13.1", core=0, pts={"E37-S02": 2}, mockup=None,
  title="Advisor correlation: the overlord's agent reads recent findings, observations and progress across every console of the mission and drafts recommended actions",
  wired=("createCorrelator is built by T164 in aux-node/src/wire_trust_overlord.ts with the overlord runTurn port that "
         "missions.ts already gives the planner and the goal judge (main.ts -> startServices -> startMissions)"),
  body="""Read first: spec 012 design decision 6 and scenario 2; docs/spec/01-prd.md E37-S02 ("correlates
multi-console events"); aux/packages/mission/src/judge/ and plan/turn.ts (how the overlord runs one agent turn and
parses a JSON answer); aux/packages/mission/src/findings/ (mission_finding events); tasks.md 'Contracts'
(mission_recommendation source correlate).
1. trust/correlate.ts `createCorrelator({runTurn, recent, modeOf, append, now})`: `onEvent(ev)` for a mission whose
   mission mode is advisor: a mission_finding, or every 10th new pane_observed of the mission, schedules one
   correlation turn (debounced 30 s per mission, at most one running per mission). recent(mission_id) returns the
   last 20 findings, observation summaries (origin, kind, minion, ts) and task progress lines of ALL the mission's
   minions; the turn gets the mission objective, interests and that list, and must answer JSON
   `{recommendations: [{minion, app_origin?, action, why}]}` (at most 3). Each becomes ONE mission_recommendation
   {rec_id, mission_id, minion, origin?, text: action, why, source correlate} on the overlord ledger. A bad JSON
   answer is logged and dropped (no retry loop).
2. No recommendation is drafted for a minion whose effective mode is not advisor.
Tests with a fake runTurn: a finding triggers one turn and appends the parsed recommendations; debounce merges a
burst; non-advisor mission does nothing; bad JSON appends nothing; the prompt lists events from two minions.
""",
  owns=f"{TR}/correlate.ts, {TR}/correlate.test.ts",
  accept=AUXACC(["@trellis/mission"], pre=TESTF(TR + "/correlate.test.ts"))),

 dict(cid="T162", wave="13.1", core=0, pts={"E37-S05": 2}, mockup=None,
  title="mission audit read side: observations, orders, overrides and executions from the hash-chained ledger (minion events included), chain check, CSV and JSON export",
  wired=("handleAudit is routed by T164 in aux-node/src/wire_trust_overlord.ts (called from missions.ts) with the "
         "overlord core client's ledger.query and ledger.verify (main.ts -> startServices -> startMissions)"),
  body="""Read first: spec 012 design decision 7 and scenario 6; docs/spec/01-prd.md E37-S05, E22-S01, E22-S02;
core/internal/api/audit.go (ledger.query params: types, since, until, after_seq, limit; the overlord ledger holds the
minions' replicated events as imported events with their own node_id and hash, commit c034372), ledger.verify;
tasks.md 'HTTP shapes' (audit) and 'Contracts' (category table).
1. trust/audit.ts `handleAudit({query, verify, missions, tasks}, req, res)` for GET /mission/api/<id>/audit?
   category=&since=&until=&format=json|csv: pages ledger.query over the kinds of the category table in tasks.md
   (at most 5,000 events per request, newest first), keeps the events of this mission (payload mission_id, or a
   task_id or pane_id of the mission, or stop_set / stop_cleared inside the mission's time window), and maps each to
   {category, ts, seq, node_id, imported, actor, kind, summary (plain words), mode?, mode_rule?, hash}. Categories:
   observations, orders, overrides, executions (tasks.md). `verified` = ledger.verify on the overlord ledger
   {ok, head_seq, checked_at}; imported rows show their own hash (checking a minion's chain from the overlord is
   E22-S03, release 2).
2. format=csv streams the same rows as CSV with a header line (no new core call; audit.export stays the admin CLI
   path).
Tests with a fake core: each category picks its kinds, other missions' events are dropped, imported minion events
are kept with their node_id, csv header and rows, verify result passed through, paging stops at the cap.
""",
  owns=f"{TR}/audit.ts, {TR}/audit.test.ts",
  accept=AUXACC(["@trellis/mission"], pre=TESTF(TR + "/audit.test.ts"))),

 # ================================================================ wave 13.2: wiring and the cards
 dict(cid="T163", wave="13.2", core=0, pts={"E37-S01": 1, "E37-S02": 1}, mockup=None,
  title="minion wiring: mission.mode and the task body set each mission pane's ModeGate (SOP matcher inside), on the real minion node",
  wired=("aux-node/src/wire_trust_minion.ts, called by fleet.ts startFleet (minion branch) from main.ts "
         "startServices, with the LivePaneController that main.ts startPanes built"),
  body="""Read first: spec 012 design decisions 1, 3 and 4 and scenarios 1 to 4; aux/packages/aux-node/src/{main,fleet,
panes,wire_services}.ts (the call path main.ts -> startServices -> startFleet minion branch, and the pane controller
from startPanes); aux/packages/fleet/src/minion/intake.ts (task claim, the task body); pane/src/controller/trust.ts
and skills/src/sop.ts (T157, T158); tasks.md 'Contracts' (mission.mode, task body).
1. aux-node/src/wire_trust_minion.ts (replace the no-op): keeps a map mission_id -> {mode, sop_allow} for this
   minion, seeded from the body of every claimed mission task (mode, sop_allow) and updated by the O2M mission.mode
   subscription (port.subscribe); installs ONE ModeGate on the pane controller (setModeGate) that looks up the
   pane's stamp mission_id, builds the ActInfo and returns modeDecision({mode, act, sop: sopMatch(entries, act)});
   a pane without a mission stamp gets no mode (today's behaviour). A mode change applies to the next act.
2. Prove the wiring on the real entry point: wire_trust_minion.test.ts starts the minion services the way
   main_wiring.test.ts does (fake core, fake fleet port, the real startFleet path) and asserts that a mission.mode
   message for mission m1 makes the next pane act of a pane stamped m1 return mode_drafted (advisor), and that
   main.ts passes the pane controller into the services context.
Tests: seed from the task body; mission.mode update; unstamped pane untouched; the wiring test above.
""",
  owns=f"{AN}/src/wire_trust_minion.ts, {AN}/src/wire_trust_minion.test.ts",
  accept=AUXACC(["@trellis/aux-node", "@trellis/pane"], pre=TESTF(AN + "/src/wire_trust_minion.test.ts"))),

 dict(cid="T164", wave="13.2", core=0, pts={"E37-S01": 1, "E37-S03": 1}, mockup=None,
  title="overlord wiring: modes, SOP resolver, mission.mode push, recommendations, order grouping, correlator and audit routes on the real overlord aux",
  wired=("aux-node/src/wire_trust_overlord.ts, called by missions.ts startMissions (next to wireChangesOverlord) from "
         "main.ts startServices; routes on mission/src/web/routes.ts through setService"),
  body="""Read first: spec 012 design decisions 1 to 7; aux/packages/aux-node/src/missions.ts (ledger.read cursor feeding
the projections, the chat ApprovalsPort, runTurn for planner and judge, extraHandlers, wireChangesOverlord as the
pattern); aux/packages/mission/src/trust/* (T156, T160, T161, T162); skills/src/sop.ts (T158); tasks.md 'Contracts'
and 'HTTP shapes'.
1. aux-node/src/wire_trust_overlord.ts (replace the no-op): builds createModes with resolveSops over the overlord's
   skills (the skills loader on the overlord agents' skills dirs plus fleet-memory skill items, parsed with
   parseSopSkill) and push = fleet.send mission.mode to each named minion; builds createRecommendations (steer =
   the chat task.steer path), createOrderGrouping and createCorrelator (runTurn = the overlord turn port missions.ts
   already has) and registers them on the chat projection (setTrustProjector) and the ledger cursor; sets the trust
   service on the router (mode, sops, recommendations, audit with the core client's ledger.query and ledger.verify).
2. The order card's Approve all reaches each minion's broker through the core route the canvas uses (POST
   /canvas/approvals/<id> {decision, node}, which forwards to the owning minion since bccc932); the chat
   ApprovalsPort for an `order:` id is therefore a no-op on the server (the card posts each row itself, T165).
   Evidence to re-check: missions.ts sends a non-change approval to approvals.decide on the overlord core, which is
   admin-only and local; do not route order rows there.
3. Prove the wiring: wire_trust_overlord.test.ts starts startMissions with a fake core and fleet port and asserts
   POST /mission/api/<id>/mode appends mission_mode_set and sends mission.mode to the mission's minion, GET
   /mission/api/<id>/audit answers, and a replicated mission_recommendation shows up as a chat message.
Tests: the wiring test above; SOP resolver over a fake skills dir; push only to the mission's minions.
""",
  owns=f"{AN}/src/wire_trust_overlord.ts, {AN}/src/wire_trust_overlord.test.ts",
  accept=AUXACC(["@trellis/aux-node", "@trellis/mission"], pre=TESTF(AN + "/src/wire_trust_overlord.test.ts"))),

 dict(cid="T165", wave="13.2", core=0, pts={"E37-S02": 1, "E37-S03": 1}, mockup="S41-approvals.html",
  title="recommendation and order cards: a drafted action with Take over, Mark done and Dismiss; one order card that confirms every pending action of a multi-console order in one tap",
  wired=("static/recommend-card.mjs and confirm-card.mjs are imported by static/ops.mjs (T155) and register on the chat "
         "approval renderer registry (registerApprovalRenderer, static/change-card.mjs) for the messages T160 projects; "
         "served from aux-node/src/missions.ts (main.ts -> startServices -> startMissions)"),
  body="""Read first: spec 012 scenarios 2 and 3 and design decision 6; aux/packages/mission/static/{chat.mjs,
change-card.mjs (registerApprovalRenderer and the card pattern of sprint 12), tabs-approvals.mjs}; the canvas approve
call in aux/packages/canvas/static/app.mjs (POST /canvas/approvals/<id> {decision, reason?, node}); tasks.md 'HTTP
shapes'.
1. static/recommend-card.mjs (replace the stub): a renderer for chat messages of type recommendation: the minion,
   the app origin, the action in plain words, why (correlated ones), and three buttons: Take over (opens the minion's
   live canvas, existing canvasHref, where the owner executes the action himself), Mark done and Dismiss (one tap
   each, POST /mission/api/<id>/recommendations/<rec_id>/<done|dismiss>). After the decision: "Done by <login>" or
   "Dismissed".
2. static/confirm-card.mjs: registerApprovalRenderer("order:", ...): ONE card "Confirm <n> actions on <m> consoles"
   listing each row (minion, what, irreversible class chip when set, time left) and ONE button Confirm all (one tap:
   owner order "1-click"), which posts POST /canvas/approvals/<request_id> {decision: "approve", node} for every
   pending row; each row also has a small Deny. Rows that join while the card is open appear in the list; a row that
   expired shows expired and is not posted.
3. trust-cards.css; aux/packages/mission/src/trust/cards.static.test.ts imports ../../static/trust-cards.test.mjs.
Tests (DOM-free): render models from fake messages; Confirm all posts one request per pending row with its node and
skips expired rows; Deny posts one; recommendation buttons post the right route; no innerHTML (grep).
""",
  owns=f"{MS}/recommend-card.mjs, {MS}/confirm-card.mjs, {MS}/trust-cards.css, {MS}/trust-cards.test.mjs, {TR}/cards.static.test.ts",
  accept=AUXACC(["@trellis/mission"], pre=TESTF(MS + "/trust-cards.test.mjs", TR + "/cards.static.test.ts"))),

 dict(cid="T166", wave="13.2", core=0, pts={"E37-S05": 2}, mockup="S11-observability.html",
  title="Audit tab: the mission's observations, orders, overrides and executions with timestamps, actor, node and hash, chain-verified line, CSV and JSON export",
  wired=("static/audit-tab.mjs is imported by static/ops.mjs (T155) and registers the page tab through tabs.mjs "
         "registerTab; it reads GET /mission/api/<id>/audit, routed by T164 from aux-node/src/missions.ts (main.ts -> "
         "startServices -> startMissions)"),
  body="""Read first: spec 012 scenario 6 and design decision 7; aux/packages/mission/static/{tabs.mjs,tabs-builtin.mjs,
tabs-findings.mjs} (tab registry and a list tab); tasks.md 'HTTP shapes' (audit).
1. static/audit-tab.mjs (replace the stub) and audit.css: registers the page tab Audit (order after Approvals) on the
   mission page. Four filter chips Observations, Orders, Overrides, Executions (all on by default) and a time range
   (last hour, today, mission); a table, newest first: time (local, seconds), category, minion or overlord (node),
   actor (agent or human:<login>), what (summary), mode and rule when present, short hash (first 12 hex, full on
   hover). The top line: "Ledger chain verified at <time> (head <seq>)" or the failure in the red accent.
2. Export buttons CSV and JSON: links to the same route with format=csv or json and the current filters.
3. aux/packages/mission/src/trust/audit.static.test.ts imports ../../static/audit-tab.test.mjs.
Tests (DOM-free): the table model from a fake answer; filters change the query; export links carry the filters;
verified line ok and failed; no innerHTML (grep).
""",
  owns=f"{MS}/audit-tab.mjs, {MS}/audit.css, {MS}/audit-tab.test.mjs, {TR}/audit.static.test.ts",
  accept=AUXACC(["@trellis/mission"], pre=TESTF(MS + "/audit-tab.test.mjs", TR + "/audit.static.test.ts"))),

 # ================================================================ wave 13.3: live proof and finish
 dict(cid="T167", wave="13.3", core=0, pts={"E2E-TRUST": 3}, mockup=None,
  title="e2e009 trust modes on the live rig: one scenario per mode (advisor drafts, operator one-tap order across two minions, supervisor SOP plus override) and the audit view",
  wired=("core/e2e/e2e009 drives the real installed overlord and minions (the .deb install, trellisd fleetd, the aux "
         "main.ts entry point) through /mission/ and /canvas/; nothing is called in-process"),
  body="""Read first: spec 012 scenario 7 (the exit test's automated companion); core/e2e/e2e009/{scenarios_test.go,
mission_test.go (the scripted fake model), rig_test.go (T156 default mode), change_half_test.go (helpers pattern)};
docs/e2e009.md; scripts/e2e009.sh, e2e009-win.sh, e2e009.ps1.
1. trust_modes_test.go: subtests after S6 in TestE2E009MissionCore, gated by env TRELLIS_E2E_TRUST_MODES (default
   on; "0" skips with the reason), on the running mission:
   M1 Advisor: POST mode advisor; the scripted model on minion 1 snapshots (pane_observed on the overlord ledger,
   imported) and tries a click: pane_action result drafted, one recommendation message in the chat, nothing changed in
   the app (the next snapshot hash equals the one before); the owner marks it done; mission_recommendation_done and a
   steer reach the turn.
   M2 Operator: POST mode operator; both minions try a reversible click in the same order: ONE order card with two
   rows; the owner confirms all through POST /canvas/approvals/<id> per row (as the card does); both pane_action
   events end ok with mode_rule operator_confirm; mission_mode_set on the ledger with from advisor to operator and by
   human:<login>.
   M3 Supervisor: POST mode supervisor with the testdata SOP sop-e2e-check (one kind and label pattern matching the
   env app's first button only through env TRELLIS_E2E_SOP_LABEL, never a fixed label): the matching act runs with
   no card (mode_rule sop:sop-e2e-check), a non-matching act gets a confirmation (operator_fallback); the owner takes
   over the pane (lease human) while the agent is acting and hands back; Stop and clear still work.
   M4 Audit: GET /mission/api/<id>/audit lists rows in all four categories for the steps above, with minion node ids
   and verified ok; format=csv answers with the header.
2. mission_test.go: scripted replies for the M1 to M3 turns, keyed by E9[...] markers in testdata/mission.json; the
   app stays generic (TRELLIS_E2E_APP_ORIGIN); testdata/sop-e2e-check/SKILL.md.
3. scripts/e2e009.sh, e2e009-win.sh, e2e009.ps1 pass TRELLIS_E2E_TRUST_MODES and TRELLIS_E2E_SOP_LABEL through;
   docs/e2e009.md: a 'trust modes' section (what each subtest proves, how to run, expected time).
Tests: the accept below (vet under both OS and tags, the runner's --dry); the real run is the orchestrator's (O13e).
""",
  owns=(f"{E9}/trust_modes_test.go, {E9}/mission_test.go, {E9}/scenarios_test.go, {E9}/testdata/mission.json, "
        f"{E9}/testdata/sop-e2e-check/SKILL.md, scripts/e2e009.sh, scripts/e2e009-win.sh, scripts/e2e009.ps1, docs/e2e009.md"),
  accept=(TESTF(E9 + "/trust_modes_test.go") + "cd core && gofmt -l . | (! grep .) && go vet " + E2ETAGS +
          " ./e2e/e2e009/ && GOOS=windows go vet " + E2ETAGS + " ./e2e/e2e009/ && cd .. && bash scripts/e2e009.sh --dry && "
          "grep -q 'trust modes' docs/e2e009.md && echo accept-ok")),

 dict(cid="T168", wave="13.3", core=0, pts={}, mockup=None,
  title="finish: no wave-0 stub left, the modes proven wired from main.ts end to end, implemented flags, owner guide to the trust modes",
  wired=("aux-node/src/trust_wiring.test.ts boots the real main.ts wiring (as main_wiring.test.ts does) on a minion and "
         "an overlord config and walks a mode change from the overlord route to a refused pane act on the minion"),
  body="""Read first: tasks.md 'HTTP shapes'; the merged T155-T167 .sf/result.json notes are pasted below by the
orchestrator when it releases this card.
1. No stub left: the accept line greps that no STUB(T155..T168) marker is left in aux/packages or core; if one is,
   the card that owned it did not finish: name it in .sf/result.json and stop (do not fill it yourself).
2. aux/packages/aux-node/src/trust_wiring.test.ts: through the same entry functions main.ts calls (startPanes,
   startServices with the overlord and the minion branch, fake core and an in-memory fleet port between them):
   POST /mission/api/<id>/mode advisor on the overlord -> mission.mode reaches the minion -> a pane act on a pane
   stamped with that mission returns mode_drafted and a mission_recommendation is appended. Also assert that
   wireTrustMinion and wireTrustOverlord are each called exactly once.
3. schema/v1/aux-api.json: implemented true for the five trust routes; scripts/api_compat.py passes.
4. docs/trust-modes.md (plain words, for the owner): the three modes and what each means for every action, how to
   set a mode for a mission or one minion, what an SOP is and how to add one (docs/sop-skill.md), the override
   controls that always work (Take over, Stop, Switch to Operator), the Audit tab and the export, and that
   any-screen control (desktop consoles, camera walls) comes with release 2.
""",
  owns=f"{AN}/src/trust_wiring.test.ts, schema/v1/aux-api.json, docs/trust-modes.md",
  accept=(TESTF("docs/trust-modes.md", AN + "/src/trust_wiring.test.ts") + NOSTUB + " && python3 scripts/api_compat.py && " +
          AUXACC(["@trellis/aux-node", "@trellis/mission", "@trellis/pane"]))),
]

FORBIDDEN = re.compile(r"\b(owns|accept|repo|spec|base):", re.I)
APP_NAMES = re.compile(r"god'?s.?eye|gev\b|10\.33\.93\.72|4173", re.I)
WIRE_POINTS = re.compile(r"main\.ts|fleetd|e2e009 drives")

# Builder split: t3-agy takes self-contained aux/UI cards that hold no boundary of their own (the SOP skill format,
# the mode control, the recommendation and order cards, the Audit tab), about one card in three; core, e2e, the
# contracts card and the cards that hold a boundary (pane gate, mode store, overlord services, wiring) stay on
# t3-claude.
AGY_CARDS = {"T158", "T159", "T165", "T166"}
CLAUDE_ONLY = {"T155", "T156", "T157", "T163", "T164", "T167", "T168"}  # contracts, gate, store, wiring, e2e, finish
AGY_BAD_OWNS = re.compile(r"(^|,\s*)(core/|packaging/|scripts/|schema/)")


def who(c):
    return "t3-agy" if c["cid"] in AGY_CARDS else WHO


def cap(core):
    return int(round(core * 1.25 / 10.0)) * 10 if core else 0


def is_ui(c):
    return "/static/" in c["owns"]


def body_of(c):
    b = TOP.format(owns=c["owns"], accept=c["accept"]) + HEAD.format(
        cid=c["cid"], wave=c["wave"], title=c["title"], done=DONE[c["wave"]], cap=cap(c["core"]), core=c["core"]) + c["body"]
    b += f"\nWIRED AT (real entry point): {c['wired']}.\n"
    if c.get("mockup"):
        b += (f"\nMOCKUP: follow {UX}/{c['mockup']} when present, else the S30 look ({UX}/S30-overlord-ops.html) and the "
              f"S41 approval card; read it once, do not copy its CSS wholesale.\n")
    if is_ui(c):
        b += "\n" + THEME_NOTE + "\n"
    assert b.startswith("repo: ") and b.count("\nowns: ") == 1 and b.count("\naccept: ") == 1, c["cid"]
    return b


def run_card_mod():
    sys.path.insert(0, "/home/ngom/mission-control/apps/factory-control")
    sys.path.insert(0, "/home/ngom/mission-control")
    import run_card
    return run_card


def parse(c, rc):
    body = body_of(c)
    owns, accept = rc.parse_card_fields(body)
    return body, owns, accept, rc.resolve_repo(body, "X")


def check():
    rc = run_card_mod()
    ids = [c["cid"] for c in CARDS]
    assert len(set(ids)) == len(ids), "duplicate card id"
    assert ids == [f"T{n}" for n in range(FIRST, FIRST + len(ids))], ids  # continues after sprint 12 (T135-T154)
    assert CARDS[0]["wave"] == "13.0" and [c for c in CARDS if c["wave"] == "13.0"] == [CARDS[0]], "wave 0 first, alone"
    waves = [c["wave"] for c in CARDS]
    assert waves == sorted(waves, key=float), "cards listed in wave order"
    for c in CARDS:
        assert c["wave"] in DONE, c["cid"]
        a = c["accept"]
        assert a.rstrip().endswith("&& echo accept-ok") and a.count("echo accept-ok") == 1, c["cid"]
        assert not a.rstrip().endswith("..."), c["cid"]
        assert "\n" not in a and "\n" not in c["owns"], c["cid"]
        assert "tsc" not in a, (c["cid"], "no tsc in the workspace")
        assert "sudo" not in a and "privileged_" not in a and "-run TestS" not in a and "lxc " not in a, c["cid"]
        # the gate runs accept on the Linux box: no Windows-only or Windows-host tool may be required
        assert not re.search(r"\bpwsh\b|powershell|signtool|\.ps1\b|Get-|ssh |scp ", a), (c["cid"], "Windows-only tool in accept")
        assert not re.search(r"e2e0\d\d(-win|-lxd)?\.sh(?! --dry)", a), (c["cid"], "runners only with --dry")
        assert not re.search(r"phone|375 ?px|S44", c["title"] + c["body"] + c["owns"] + (c.get("mockup") or ""), re.I), (c["cid"], "desktop only (owner 24 Nov)")
        m = FORBIDDEN.search(HEAD + c["title"] + c["body"] + c["wired"] + (c.get("mockup") or ""))
        assert not m, (c["cid"], m.group(0))
        assert not APP_NAMES.search(c["title"] + c["body"] + c["owns"] + c["wired"]), (c["cid"], "hard-coded app")
        # owner 25 Nov: every card states where its code is reached from on the real entry point
        assert WIRE_POINTS.search(c.get("wired") or ""), (c["cid"], "card must name its wiring on the real entry point")
        assert sum(c["pts"].values()) <= 8, c["cid"]
        for s in c["pts"]:
            assert s in STORIES, (c["cid"], s)
        if is_ui(c) and c["cid"] != "T155":
            assert c.get("mockup"), (c["cid"], "UI card must name its mockup")
        # fctl's own parsers over the full body (the gate reads these, not the dict)
        body, owns, accept, repo = parse(c, rc)
        assert repo == REPO, (c["cid"], repo)
        assert accept and accept.strip() == a.strip(), (c["cid"], "accept parsed differently", accept)
        got = sorted(o.strip() for o in (owns if isinstance(owns, (list, tuple)) else str(owns).split(",")))
        want = sorted(p.strip() for p in c["owns"].split(","))
        assert got == want, (c["cid"], "owns parsed differently", got)
        assert len(set(want)) == len(want), (c["cid"], "duplicate owns entry")
    for s, (_, plan, left) in STORIES.items():
        got = sum(c["pts"].get(s, 0) for c in CARDS)
        assert got == left, (s, got, left)
        assert plan == left, (s, "plan points are the points left")
    assert sum(sum(c["pts"].values()) for c in CARDS) == PLAN_POINTS, "sprint stays at the planned points"
    for w in sorted({c["wave"] for c in CARDS}):
        paths = [(c["cid"], p.strip()) for c in CARDS if c["wave"] == w for p in c["owns"].split(",")]
        for i, (a, p) in enumerate(paths):
            for b, q in paths[i + 1:]:
                if a == b:
                    continue
                pp, qq = p.rstrip("*").rstrip("/"), q.rstrip("*").rstrip("/")
                assert not (pp == qq or (p.endswith("**") and q.startswith(pp + "/")) or
                            (q.endswith("**") and p.startswith(qq + "/"))), (w, a, p, b, q)
    # wave 0 owns every stub that a later card fills: the finish card's stub grep has something to find
    stubbed = {"trust.ts", "sop.ts", "modes.ts", "api.ts", "recommend.ts", "orders.ts", "correlate.ts", "audit.ts",
               "wire_trust_minion.ts", "wire_trust_overlord.ts", "mode.mjs", "recommend-card.mjs", "confirm-card.mjs",
               "audit-tab.mjs"}
    w0 = {p.strip().rsplit("/", 1)[-1] for p in CARDS[0]["owns"].split(",")}
    assert stubbed <= w0, ("wave 0 must create every stub", stubbed - w0)
    for c in CARDS:
        if c["cid"] in CLAUDE_ONLY:
            assert who(c) == "t3-claude", (c["cid"], "core/e2e/contracts/wiring stay on claude")
        if c["cid"] in AGY_CARDS:
            assert c["core"] == 0 and not AGY_BAD_OWNS.search(c["owns"]), (c["cid"], "agy only for aux cards without core, packaging, scripts or schema files")
    agy = sum(1 for c in CARDS if who(c) == "t3-agy")
    assert 0.25 <= agy / len(CARDS) <= 0.35, agy  # owner: roughly one third on agy
    core = sum(c["core"] for c in CARDS)
    assert CORE_NOW + core * OVERRUN < CORE_CEILING, ("core ceiling at the overrun", CORE_NOW + core * OVERRUN)


def totals():
    by = lambda f: {k: [c for c in CARDS if f(c) == k] for k in sorted({f(c) for c in CARDS}, key=lambda k: float(k))}
    pts = lambda cs: sum(sum(c["pts"].values()) for c in cs)
    core = sum(c["core"] for c in CARDS)
    agy = [c["cid"] for c in CARDS if who(c) == "t3-agy"]
    return {"points": pts(CARDS), "plan_points": PLAN_POINTS, "cards": len(CARDS),
            "waves": {w: {"cards": [c["cid"] for c in cs], "points": pts(cs), "core": sum(c["core"] for c in cs)}
                      for w, cs in by(lambda c: c["wave"]).items()},
            "agy_cards": agy, "agy_share": round(len(agy) / len(CARDS), 2),
            "core_estimate": core, "core_caps": sum(cap(c["core"]) for c in CARDS),
            "core_at_overrun": int(round(core * OVERRUN)), "core_now": CORE_NOW,
            "projected": int(CORE_NOW + core * OVERRUN), "ceiling": CORE_CEILING,
            "deferred": sorted(DEFERRED)}


def markdown():
    t = totals()
    print("| Card | Wave | Builder | Points | Stories | Core lines (est / cap) | Mockup |")
    print("|---|---|---|---|---|---|---|")
    for c in CARDS:
        st = ", ".join(f"{k} {v}" for k, v in c["pts"].items()) or ("contracts" if c["wave"] == "13.0" else "finish")
        print(f"| {c['cid']} | {c['wave']} | {who(c)} | {sum(c['pts'].values())} | {st} | "
              f"{c['core']} / {cap(c['core'])} | {c.get('mockup') or '-'} |")
    print(f"| **Total** | | | **{t['points']}** | | **{t['core_estimate']} / {t['core_caps']}** | |")
    print()
    print("| Story | PRD points | Plan points | Points left (cards) |")
    print("|---|---|---|---|")
    for s, (p, pl, left) in STORIES.items():
        print(f"| {s} | {p} | {pl} | {left} |")
    print(f"| **Total** | **{sum(v[0] for v in STORIES.values())}** | **{sum(v[1] for v in STORIES.values())}** | "
          f"**{sum(v[2] for v in STORIES.values())}** |")
    print()
    for w, d in t["waves"].items():
        print(f"- wave {w}: {len(d['cards'])} cards ({', '.join(d['cards'])}), {d['points']} points, {d['core']} core lines")
    print(f"- builders: {len(t['agy_cards'])} of {t['cards']} cards on t3-agy ({', '.join(t['agy_cards'])}), "
          f"share {t['agy_share']}")
    print(f"- points: {t['points']} (PRD E37 34 points as new CE estimates; built credit E37-S01 -1, E37-S02 -1, "
          f"E37-S03 -3, E37-S04 -1; new E2E-TRUST +3 for the live e2e009 scenario per mode)")
    print(f"- core: estimate {t['core_estimate']} (caps {t['core_caps']}), at x{OVERRUN} {t['core_at_overrun']}; "
          f"now {t['core_now']}, projected {t['projected']} of ceiling {t['ceiling']}")
    print(f"- deferred: {', '.join(t['deferred']) or 'none'}")


# Cards listed here stay in the plan but are never created by --create (owner deferrals; sprint 12 used it for
# Telegram). Empty for sprint 13.
DEFERRED: set = set()
DEFERRED_NOTE = ""


def create(wave, topic):
    rc = run_card_mod()
    for c in [c for c in CARDS if c["wave"] == wave]:
        if c["cid"] in DEFERRED:
            print(c["cid"], "deferred by owner, not created")
            continue
        body, owns, accept, repo = parse(c, rc)
        body += DEFERRED_NOTE
        assert owns and accept and accept.rstrip().endswith("accept-ok") and repo == REPO, c["cid"]
        title = f"Build {c['cid']}: {c['title']}"[:118]
        p = subprocess.run(["hermes", "kanban", "--board", BOARD, "create", title, "--assignee", who(c),
                            "--workspace", "dir:" + REPO, "--body-file", "-", "--json"], input=body, text=True,
                           capture_output=True)
        tid = json.loads(p.stdout[p.stdout.index("{"):])["id"]
        rc_sub = subprocess.run(["hermes", "kanban", "--board", BOARD, "notify-subscribe", "--platform",
                                 "telegram", "--chat-id=" + os.environ["KHEIRA_TG_CHAT"], "--thread-id", topic, "--user-id", os.environ["KHEIRA_TG_USER"],
                                 "--chat-type", "group", "--delivery-mode", "notify+wake", tid],
                                capture_output=True).returncode
        print(c["cid"], tid, who(c), "sub_rc", rc_sub)


check()
if "--create" in ARGS:
    create(ARGS[ARGS.index("--wave") + 1], ARGS[ARGS.index("--topic") + 1])
elif "--totals" in ARGS:
    markdown()
elif "--dry" in ARGS:
    rc = run_card_mod()
    for c in CARDS:
        body, owns, accept, repo = parse(c, rc)
        n_owns = len(owns) if isinstance(owns, (list, tuple)) else len(str(owns).split(","))
        print(c["cid"], who(c), "wave", c["wave"], "pts", sum(c["pts"].values()), "core", c["core"],
              "body", len(body), "parsed owns", n_owns, "accept-ok", accept.rstrip().endswith("accept-ok"),
              "repo-ok", repo == REPO)
    print("#", json.dumps(totals()))
elif "--show" in ARGS:
    cid = ARGS[ARGS.index("--show") + 1]
    print(body_of(next(c for c in CARDS if c["cid"] == cid)))
else:
    sys.exit((__doc__ or "") + "\n(dry-run draft: pass --dry, --totals or --show)")
