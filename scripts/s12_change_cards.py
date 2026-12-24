#!/usr/bin/env python3
"""DRAFT, DRY-RUN BY DEFAULT: sprint-12 factory cards (spec 011, the mission changes its own code, Windows made
permanent, Telegram push) for board trellis-harness.
Usage: s12_change_cards.py --dry       print card id, builder, wave, points, body length, parse check (totals as # line)
       s12_change_cards.py --totals    print the point and core-line tables (markdown) for tasks.md
       s12_change_cards.py --show T1NN print one card body
       s12_change_cards.py --create --wave 12.0 --topic <thread id>   create one wave's cards (only after review)
Copied from s11_ops_cards.py (structure, per-card builder split, create mode, check()). check() also dry-parses
every body with fctl's own run_card.parse_card_fields / resolve_repo.
Scope (owner, docs/plan-ui-setup-first.md section 'Sprint 12', approved): the mission can change code to meet the
goal (a mission needing a new app driver ends with one approve card and the mission continuing), the fleet memory
it needs, Windows made permanent (service, signed, Defender on), Telegram push for alerts and approvals.
Builders: t3-claude for core/Go, Windows, e2e and the cards that hold a boundary; t3-agy (about one card in three)
for self-contained aux/UI cards. Card ids continue from T135 (T121-T134 are sprint 11)."""
import os, json, re, subprocess, sys
from collections import OrderedDict

BOARD = "trellis-harness"
REPO = "/home/ngom/fleet-workspaces/trellis-harness/trellis"
UX = "/home/ngom/fleet-workspaces/trellis-harness/docs/ux"
WHO = "t3-claude"
ARGS = sys.argv[1:]
FIRST = 135

THEME_NOTE = ("LOOK (owner 2026-11-23): every page and side panel links aux/packages/canvas/static/theme/ember.css "
              "first (ember tokens + the agreed glass-shapes backdrop); use its tokens and the .card class; never "
              "another background. ")

# Story: (PRD points, points the sprint plan gives it, points left for the cards). Counted only for what the code
# does not do yet (plan.md 'Recounts'), re-checked 25 Nov against main 1f591a5. Two stories re-estimated down on
# evidence (E13-S03 5 -> 4, E36-S16 3 -> 2), and the skipped e2e009 scenario 6 change half carries 2 points of its
# own (E2E-CHG, new): the sprint stays at the approved 50.
STORIES = OrderedDict([
    ("E13-S02", (5, 5, 5)),    # fleet memory: propose a lesson (redaction, proposal event, overlord accept/reject)
    ("E13-S03", (5, 5, 4)),    # fleet memory: pull curated memory (scope weight and fleet_version already built)
    ("E14-S01", (3, 3, 3)),    # risk ladder
    ("E21-S01", (5, 5, 5)),    # T1 gate
    ("E14-S02", (8, 8, 8)),    # T1 change proposal, overlord record, adoption by pull
    ("E16-S07", (3, 3, 3)),    # app drivers as skills
    ("E36-S16", (3, 3, 2)),    # mission detects a capability gap (blocked capability_gap path already built)
    ("E36-S17", (5, 5, 5)),    # mission change approve card + rollout
    ("E24-S03", (13, 8, 8)),   # Windows: service, signed stable path, Defender-on proof (rest)
    ("E29-S01", (5, 5, 5)),    # Telegram push for alerts and approvals, quiet hours
    ("E2E-CHG", (0, 0, 2)),    # e2e009 scenario 6 change half switched on, Linux and Windows minion (new)
])
PLAN_POINTS = 50                    # approved plan, sprint 12
CORE_NOW = 41476                    # bash scripts/core_size.sh at 1f591a5 (Windows count; Linux 38926)
CORE_CEILING = 45000                # scripts/core_size_budget.json
OVERRUN = 2.0                       # sprint-8 core cards ran ~2x estimate (core_size_budget.json _reason)

DONE = {"12.0": "Sprint 11 is merged (setup, Machines, Approvals, Stop, doctor, Windows pane launch, the Windows e2e "
                "lane) and the orchestrator's pre-sprint runs are done (spec 011 'Before this sprint').",
        "12.1": "The sprint-12 wave-0 contracts card T135 is merged: the fleet kinds memory.propose, memory.pull, "
                "memory.items and change.propose, the events mission_capability_gap, mission_change, memory_proposed, "
                "memory_decided and gate_report, the core hooks (api Gate, fleetd change guard, serve_gate.go), the "
                "aux stub modules in skills, memory, fleet, mission and the wire_*.ts files in aux-node, and the "
                "aux API entries. The shapes in specs/011-mission-changes-code/tasks.md are final for this sprint.",
        "12.2": "Sprint-12 waves 0 and 1 are merged: the risk ladder, the gate (core and aux), fleet memory on both "
                "sides, the app driver skill format, the Telegram notifier, the Windows service installer and the "
                "signed release.",
        "12.3": "Sprint-12 waves 0 to 2 are merged: the change proposal path, the overlord change record, adoption by "
                "pull, the gap detection, the mission change card and rollout, and the Telegram wiring."}

HEAD = ("{cid} (spec 011 sprint 12, the mission changes its own code, wave {wave}): {title}. Read AGENTS.md, "
        ".specify/memory/constitution.md and specs/011-mission-changes-code/{{spec,tasks}}.md first; spec.md 'Design "
        "decisions' is binding and tasks.md 'Contracts' and 'HTTP shapes' are the contract. Do not re-read the whole "
        "docs/spec tree; the sections you need are named below. {done} Read exported APIs with `trail skeleton "
        "<file>`, `trail callers <symbol>` and `trail ask \\\"<plain words>\\\"` before opening whole files. NEVER edit "
        "core/go.mod or core/go.sum, never add an npm dependency and never edit a package.json: aux packages reach "
        "each other through relative imports (as aux/packages/aux-node/src/missions.ts does) or through ports the "
        "wire_*.ts files inject. PROTOTYPE: build the normal path plus a few core tests only; no security hardening, "
        "no adversarial or extreme edge cases, no extra test suites (owner decision, saves tokens). Owner order "
        "(\\\"ignore all the risk, too much safeguards\\\"): add NO safeguard, approval gate, limit or confirmation "
        "that the story text in specs/011-mission-changes-code/spec.md does not name. Any website may be opened: "
        "there is no approved-site list and you must not add one. Do not add event kinds, error codes, fleet kinds, "
        "Cedar actions or API methods beyond the wave-0 contracts. Trellis is adaptive: NEVER hard-code an app, an "
        "app origin or a host name (ryzen is only the demo minion); test data uses example.test names. DESKTOP ONLY: "
        "build for a computer browser (owner 24 Nov), no narrow-screen work. Cards of a wave run IN PARALLEL on "
        "disjoint files: touch only the paths on the owns line; if you truly need another file, stop and say so in "
        ".sf/result.json. Test first. Build and test Go with -tags \\\"$(bash scripts/go-tags.sh)\\\"; run gofmt, go "
        "vet (also GOOS=windows) and go test in core/, and `bash scripts/core_size.sh` (trellisd budget 45,000 = "
        "ceiling). Your first-party core line cap is {cap} non-test lines (estimate {core}); if you would pass it, "
        "finish lean, report the measured number in .sf/result.json notes and set status done. NO real network, no "
        "tailnet, no root, no Windows tools (pwsh, signtool) in tests; loopback listeners in tests are fine; use "
        "tailnet.FakeNet, fleet.NewMemHub and the in-process natsx server; aux tests use a fake core and fake HTTP "
        "servers. The orchestrator runs the privileged and Windows-host suites (e2e009, scripts/priv-win-sys.sh and "
        "the winperm run on ryzen) later. WALL CLOCK: a run stops at 45 minutes, so COMMIT AFTER EACH NUMBERED STEP "
        "(\\\"<area>: {cid} step N ...\\\"); a stopped run is relaunched in the same worktree and continues from your "
        "last commit. Finish: run the accept command, write .sf/result.json (notes: exported API, measured core "
        "lines, anything left for later cards), reply.\n\n")

TOP = "repo: " + REPO + "\nowns: {owns}\naccept: {accept}\n\n"
TAGS = '-tags "$(bash ../scripts/go-tags.sh)"'
E2ETAGS = '-tags "$(bash ../scripts/go-tags.sh e2e privileged)"'


def GOACC(pkgs, pre="", tail=""):
    """Core accept line copied from scripts/ci.sh (gofmt, vet linux + windows, test, build, core_size)."""
    return (pre + "cd core && gofmt -l . | (! grep .) && go vet " + TAGS + " ./... && GOOS=windows go vet " + TAGS +
            " ./... && go test -count=1 " + TAGS + " " + " ".join(pkgs) + " && go build " + TAGS +
            " ./... && cd .. && bash scripts/core_size.sh" + tail + " && echo accept-ok")


def AUXACC(pkgs, pre=""):
    # --fail-if-no-match: a bare --filter on a package that does not exist yet exits 0 (accept-ok with no tests run)
    return (pre + "cd aux && pnpm install --frozen-lockfile && " +
            " && ".join(f"pnpm --fail-if-no-match --filter {p} test" for p in pkgs) + " && echo accept-ok")


def TESTF(*paths):
    """Fails on a clean main checkout until the card has written its own tests (the missing feature)."""
    return "".join(f"test -f {p} && " for p in paths)


M = "aux/packages/mission"
MS = M + "/static"
SK = "aux/packages/skills"
MEM = "aux/packages/memory"
FL = "aux/packages/fleet"
AN = "aux/packages/aux-node"
SH = "core/internal/fleetd"
TD = "core/cmd/trellisd"

CARDS: list[dict] = [
 # ================================================================ wave 12.0: shared contracts (FIRST, alone)
 dict(cid="T135", wave="12.0", core=90, pts={}, mockup=None,
  title="wave-0 contracts: fleet kinds for memory and change, mission/gate/memory events, core hooks (gate, change guard), aux stubs and wire files, e2e switch",
  body="""Read first: specs/011-mission-changes-code/tasks.md 'Contracts' and 'HTTP shapes' (exact); spec.md design
decisions 1 to 6. This card makes only contracts, stubs and wiring points; the behaviour comes in waves 1 and 2.
Create NO test file whose name a later card checks for (the list is in tasks.md 'Test files owned by later cards').
1. Fleet kinds (all origin X, scope work): memory.propose (M2O), memory.pull (M2O), memory.items (O2M, subject
   trellis.v1.m.<id>.cmd.memory.items), change.propose (M2O); payload schemas exactly as tasks.md 'Contracts' in
   schema/v1/fleet/kinds.json, schema/v1/fleet/payloads/<kind>.json and the embedded copies under
   core/internal/fleet/schema/; core/internal/envelope/envelope.go known-kind tables (memory.items added, the stale
   t1.pull entry stays untouched). Keep the kinds conformance tests green.
2. Events in schema/v1/events.json, the PayloadFields table in core/internal/events/events.go and the aux-sdk
   event union (aux/packages/aux-sdk/src/types.ts): new mission_capability_gap, mission_change, memory_proposed,
   memory_decided, gate_report; change_proposed and change_decided gain the optional fields listed in tasks.md.
   Schema-vs-PayloadFields test stays green.
3. Core hooks: core/internal/api/gate.go (new) `type GateService interface {Run(ctx, kind, candidateRef string)
   (GateRunResult, error); Report(ctx, GateReport) error}`, api.Server gets `Gate GateService` and gate.run /
   gate.report answer E_UNAVAILABLE while it is nil (permissions already exist at api.go:169); shapes in
   schema/v1/core-api.json. api.Server also gets `CheckChange func(kind string, payload []byte) error` called
   before ledger.append of change_proposed / change_decided and before fleet.send of change.propose (nil = allow).
   core/internal/fleetd/change_guard.go `func CheckChange(kind string, payload []byte) error {return nil}` (T136
   fills it); core/cmd/trellisd/serve_gate.go `serveGate(srv *api.Server, stateDir string) error {return nil}`
   (T137 fills it), both wired in main.go on the overlord and on minions (a minion gates its own proposals).
4. Aux stubs, each exporting its final function signature from tasks.md 'Contracts' and throwing
   E_UNAVAILABLE ("T1NN") until its card lands: aux/packages/skills/src/{risk,gate,driver,adopt}.ts exported from
   the skills index; aux/packages/memory/src/{redact,propose,pull}.ts exported from the memory index;
   aux/packages/fleet/src/fleetmem/index.ts, src/changes/index.ts, src/minion/change.ts; aux/packages/mission/src/
   {changes/index.ts, gap/index.ts, notify/index.ts} exported from the mission index.
5. aux-node wiring points, one file per later card so wave-1 and wave-2 cards share no file: src/wire_fleetmem.ts,
   wire_changes_minion.ts, wire_changes_overlord.ts, wire_notify.ts, each `export function wireX(deps): Disposer`
   returning a no-op, called once from the right place in src/node.ts or src/missions.ts (overlord) and
   src/fleet.ts (minion); wireFleetMemory returns `{dispose, registerHandler(kind, fn)}` so the minion's
   item handlers (T147's skill adopter) are registered by wire_changes_minion.ts without sharing a file. The chat ApprovalsPort.decide in missions.ts routes request ids that start with
   `change:` to `changes.decide` (a stub that throws until T146). src/config.ts parses the new optional tables
   `[notify]` and `[changes]` into typed settings (shapes in tasks.md), defaults off.
6. schema/v1/aux-api.json: entry "GET /mission/api/changes" (by owner, shape from tasks.md, implemented false);
   scripts/api_compat.py passes.
7. Static mount point: aux/packages/mission/static/change-card.mjs (stub module exporting nothing yet, one comment
   line naming T150) imported by ops.mjs.
8. core/e2e/e2e009/scenarios_test.go: changeSliceLanded() returns true only when the env TRELLIS_E2E_CHANGE_HALF=1
   is set (default off), so the Linux e2e009 keeps skipping the change half until T152 turns it on. Nothing else
   in the e2e changes.
Tests: the existing conformance, kinds, events, api_compat and aux suites stay green; one core test that
gate.run answers E_UNAVAILABLE while Gate is nil; one aux test (mission/src/stubs.test.ts) that every stub is
exported under its contract name (it must keep passing after the real cards replace the stubs).
""",
  owns="schema/v1/fleet/kinds.json, schema/v1/fleet/payloads/memory.propose.json, schema/v1/fleet/payloads/memory.pull.json, schema/v1/fleet/payloads/memory.items.json, schema/v1/fleet/payloads/change.propose.json, core/internal/fleet/schema/kinds.json, core/internal/fleet/schema/payloads/memory.propose.json, core/internal/fleet/schema/payloads/memory.pull.json, core/internal/fleet/schema/payloads/memory.items.json, core/internal/fleet/schema/payloads/change.propose.json, core/internal/envelope/envelope.go, schema/v1/events.json, core/internal/events/events.go, aux/packages/aux-sdk/src/types.ts, core/internal/api/api.go, core/internal/api/gate.go, core/internal/api/gate_test.go, schema/v1/core-api.json, core/internal/fleetd/change_guard.go, core/internal/fleetd/ops.go, core/cmd/trellisd/serve_gate.go, core/cmd/trellisd/main.go, schema/v1/aux-api.json, aux/packages/skills/src/risk.ts, aux/packages/skills/src/gate.ts, aux/packages/skills/src/driver.ts, aux/packages/skills/src/adopt.ts, aux/packages/skills/src/index.ts, aux/packages/memory/src/redact.ts, aux/packages/memory/src/propose.ts, aux/packages/memory/src/pull.ts, aux/packages/memory/src/index.ts, aux/packages/fleet/src/fleetmem/index.ts, aux/packages/fleet/src/changes/index.ts, aux/packages/fleet/src/minion/change.ts, aux/packages/fleet/src/index.ts, aux/packages/mission/src/changes/index.ts, aux/packages/mission/src/gap/index.ts, aux/packages/mission/src/notify/index.ts, aux/packages/mission/src/index.ts, aux/packages/mission/src/stubs.test.ts, aux/packages/aux-node/src/wire_fleetmem.ts, aux/packages/aux-node/src/wire_changes_minion.ts, aux/packages/aux-node/src/wire_changes_overlord.ts, aux/packages/aux-node/src/wire_notify.ts, aux/packages/aux-node/src/node.ts, aux/packages/aux-node/src/missions.ts, aux/packages/aux-node/src/fleet.ts, aux/packages/aux-node/src/config.ts, aux/packages/mission/static/change-card.mjs, aux/packages/mission/static/ops.mjs, core/e2e/e2e009/scenarios_test.go",
  accept=GOACC(["./internal/fleet/...", "./internal/envelope/...", "./internal/events/...", "./internal/api/...",
                "./internal/fleetd/...", "./cmd/trellisd/..."],
               pre=TESTF("schema/v1/fleet/payloads/memory.items.json", "core/internal/api/gate_test.go", M + "/src/stubs.test.ts"),
               tail=" && python3 scripts/api_compat.py && cd aux && pnpm install --frozen-lockfile && pnpm "
                    "--fail-if-no-match --filter @trellis/skills test && pnpm --fail-if-no-match --filter "
                    "@trellis/memory test && pnpm --fail-if-no-match --filter @trellis/fleet test && pnpm "
                    "--fail-if-no-match --filter @trellis/mission test && pnpm --fail-if-no-match --filter "
                    "@trellis/aux-node test && cd .. && cd core && go vet " + E2ETAGS + " ./e2e/e2e009/ && cd ..")),

 # ================================================================ wave 12.1: parallel, disjoint files
 dict(cid="T136", wave="12.1", core=50, pts={"E14-S01": 3}, mockup=None,
  title="risk ladder: aux classifier T0..T3 (unclassified refused) and the core refusing a T3 change from an agent whatever the approval",
  body="""Read first: spec 011 design decision 2 and scenario 3; docs/spec/01-prd.md E14-S01; docs/spec/03-architecture.md
6.4 (self-change flow) and 4 (the immutable core and the changeable aux); core/internal/fleetd/ops.go checkSend
(where T135 calls CheckChange); tasks.md 'Contracts' (risk).
1. aux/packages/skills/src/risk.ts (replace the stub) `classifyChange({paths, kind?}) -> {tier: "T0"|"T1"|"T2"|"T3",
   reason} | {tier: "unclassified", reason}`: memory items = T0; skills/**, prompts/**, in-schema config keys = T1;
   aux code (aux/**) = T2; core code, policy bundles, schemas, installers and trust roots (core/**, policy/**,
   schema/**, packaging/**) = T3; a path in none of these, or an empty change, = unclassified. The path tables are
   data at the top of the file. A mixed change takes the highest tier among its paths.
2. core/internal/fleetd/change_guard.go (replace the stub) `CheckChange(kind, payload)`: for change.propose and
   change_proposed / change_decided payloads: tier missing or not one of T0 T1 T2 T3 -> E_BAD_REQUEST
   (unclassified is refused); tier T3 -> E_FORBIDDEN "T3 (core) changes are never accepted from an agent",
   regardless of any approval fields in the payload; in this release T2 is also refused ("T2 changes arrive with
   release 2") so only T0 and T1 pass. Other kinds pass untouched. No config switch, no override.
Tests: classifier table (each tier, mixed, unclassified, empty); guard: T1 passes, T3 refused even when the payload
carries decided_by owner, T2 refused with its message, missing tier refused, other kinds untouched.
""",
  owns="core/internal/fleetd/change_guard.go, core/internal/fleetd/change_guard_test.go, aux/packages/skills/src/risk.ts, aux/packages/skills/src/risk.test.ts",
  accept=GOACC(["./internal/fleetd/...", "./internal/api/..."],
               pre=TESTF("core/internal/fleetd/change_guard_test.go", SK + "/src/risk.test.ts"),
               tail=" && cd aux && pnpm install --frozen-lockfile && pnpm --fail-if-no-match --filter @trellis/skills test && cd ..")),

 dict(cid="T137", wave="12.1", core=130, pts={"E21-S01": 2}, mockup=None,
  title="core gate service: core-owned gate files served by gate.run, gate.report recorded as a gate_report event bound to the candidate hash",
  body="""Read first: spec 011 design decision 3 and scenario 4; docs/spec/03-architecture.md K11 (gate runner) and 6.4;
docs/spec/05-design.md rows gate.run / gate.report (about line 76); core/internal/api/gate.go (T135's GateService
and GateRunResult/GateReport shapes); tasks.md 'Contracts' (gate).
The checks themselves run in aux (T138, TypeScript); the core owns the gate files and the record, so an agent can
neither change the rules nor forge a report. Gate files are not writable by the agent user.
1. core/internal/gate/gate.go: `Service` implementing api.GateService. Files come from core/internal/gate/defaults/
   (go:embed: lint.json {name_re, max_bytes, forbid_patterns[], required_frontmatter[]}, prompt_snapshots.json
   {<prompt name>: <sha256>}, cases.json {format note only}) and are copied on first start into <state>/gate/ with
   mode 0644 owned by the core user (the state dir is not reachable by agents); Run(kind, candidateRef) returns
   {run_id (ULID), kind, files: [{name, content, sha256}]} and remembers the run for 1 hour.
2. Report(r): r.run_id must be a known run, result pass|fail, checks[] {name, ok, detail}, candidate_hash (sha256
   hex); appends one ledger event gate_report (producer core) {run_id, kind, candidate_hash, result, checks} and
   writes <state>/gate/reports/<run_id>.json; a second report for a run is E_CONFLICT.
3. core/cmd/trellisd/serve_gate.go `serveGate(srv, stateDir)` builds the Service on the server's ledger and sets
   srv.Gate. Windows: no chmod, the existing state-dir DACL protects the files.
Tests: Run returns the three files with hashes and a run id; Report records the event once and refuses a second
and an unknown run; files are re-seeded when missing; serveGate sets srv.Gate; gate.run through the api dispatch.
""",
  owns="core/internal/gate/gate.go, core/internal/gate/gate_test.go, core/internal/gate/defaults/lint.json, core/internal/gate/defaults/prompt_snapshots.json, core/internal/gate/defaults/cases.json, core/cmd/trellisd/serve_gate.go, core/cmd/trellisd/serve_gate_test.go",
  accept=GOACC(["./internal/gate/...", "./internal/api/...", "./cmd/trellisd/..."],
               pre=TESTF("core/internal/gate/gate_test.go", "core/cmd/trellisd/serve_gate_test.go"))),

 dict(cid="T138", wave="12.1", core=0, pts={"E21-S01": 3}, mockup=None,
  title="aux T1 gate checks: skill lint, skill test cases, prompt snapshot test, run against the core's gate files and reported",
  body="""Read first: spec 011 design decision 3 and scenario 4; aux/packages/skills/src/{loader,scan,skills}.ts
(parseSkillText, scanText, SKILL_NAME_RE); tasks.md 'Contracts' (gate files shape, GateResult).
1. aux/packages/skills/src/gate.ts (replace the stub) `runT1Gate({core, candidate})` where core is a port
   {gateRun(kind, ref), gateReport(report)} and candidate is {kind: "skill"|"prompt"|"config", name, files:
   [{path, content}]}: calls gate.run, then (a) lint: name matches name_re, SKILL.md has the required frontmatter,
   size under max_bytes, no forbid_patterns, scanText finds no injection; (b) test cases: every
   tests/*.json case in the candidate ({input, expect_contains[], expect_absent[]}) is checked against the skill
   body text it renders (a skill without cases passes this check with detail "no cases"); (c) prompt snapshot: for a
   prompt candidate its sha256 must equal the snapshot entry for that name or be a new name; a changed snapshot is
   a fail naming the old and new hash. Returns {result: "pass"|"fail", checks[], candidate_hash} where
   candidate_hash = sha256 over the sorted path+content pairs, and always calls gate.report with the same.
2. Export `candidateHash(files)` for reuse by the proposal cards.
Tests with a fake core port: a good skill passes; each lint rule fails with its own check name; a failing case
fails the gate; a prompt change fails; the report is sent exactly once; the hash is stable under file order.
""",
  owns="aux/packages/skills/src/gate.ts, aux/packages/skills/src/gate.test.ts",
  accept=AUXACC(["@trellis/skills"], pre=TESTF(SK + "/src/gate.test.ts"))),

 dict(cid="T139", wave="12.1", core=0, pts={"E13-S02": 3, "E13-S03": 2}, mockup=None,
  title="minion fleet memory: redaction pass, propose a lesson to the overlord, pull curated memory by version, fleet items marked in recall",
  body="""Read first: spec 011 design decision 4 and scenario 1; docs/spec/03-architecture.md 6.6 (fleet-memory
promotion) and A5; docs/spec/01-prd.md E13-S02, E13-S03; aux/packages/memory/src/{remember,recall,projection}.ts
(scope fleet exists, fleet_version column db.ts:98, scope_boost fleet 0.4 recall.ts:39 already built);
aux/packages/agent-runtime/src/redact.ts (the 8 secret patterns to copy, not import);
aux/packages/skills/src/skills.ts (pattern of the append-first write order). tasks.md 'Contracts' (memory.*).
1. aux/packages/memory/src/redact.ts `redactForFleet(text, extraPatterns?) -> {text, redactions}`: the agent-runtime
   patterns plus private-key blocks, URLs with credentials, long hex or base64 tokens (40+ chars) and any
   policy-listed patterns passed in; an item with sensitivity secret is never proposed.
2. propose.ts `proposeFleetMemory({remember, send, redact, append}, input)`: writes the node item (scope fleet),
   appends memory_proposed {proposal_id, item_id, text (already redacted), sensitivity, source_event_ids}, then
   send({kind: "memory.propose", payload}); never a direct fleet write; returns {proposal_id}.
3. pull.ts `createFleetPull({send, store, handlers, now})`: pull() sends memory.pull {since_version}; apply(items)
   (called from the memory.items delivery) writes each item into node.db as scope fleet with its fleet_version and
   the proposal id (idempotent by item_id+version), then advances the stored since_version; unknown item kinds go to
   handlers[kind] when registered (T147 registers "skill"), else are stored as text. `since_version` persists in
   node.db.
4. recall.ts: results from scope fleet carry `from: "fleet"` in the recall output and the formatted line (scope
   weights unchanged).
Tests: a 20-secret set (keys, tokens, JWT, PEM, URLs with passwords, KV forms) is fully removed; secret items not
proposed; propose event order (append before send); pull is incremental (second pull sends the new version),
apply is idempotent; fleet items marked in recall.
""",
  owns="aux/packages/memory/src/redact.ts, aux/packages/memory/src/redact.test.ts, aux/packages/memory/src/propose.ts, aux/packages/memory/src/propose.test.ts, aux/packages/memory/src/pull.ts, aux/packages/memory/src/pull.test.ts, aux/packages/memory/src/recall.ts, aux/packages/memory/src/recall.test.ts",
  accept=AUXACC(["@trellis/memory"], pre=TESTF(MEM + "/src/redact.test.ts", MEM + "/src/propose.test.ts", MEM + "/src/pull.test.ts"))),

 dict(cid="T140", wave="12.1", core=0, pts={"E13-S02": 2, "E13-S03": 2}, mockup=None,
  title="overlord fleet memory: intake of memory.propose (accept or reject with a reason), versioned store in fleet.db, memory.items served on memory.pull",
  body="""Read first: spec 011 design decision 4 and scenarios 1 and 2; docs/spec/03-architecture.md 6.6, A9 and 7
(fleet_memory table, docs/spec/05-design.md 3.5 about line 230); aux/packages/fleet/src/queue/store.ts (a
fleet.db store sharing one DatabaseSync, migrations table pattern) and src/dispatch/consume.ts (how overlord aux
consumes minion kinds); aux/packages/aux-node/src/fleet.ts (port.subscribe, port send). tasks.md 'Contracts'.
1. aux/packages/fleet/src/fleetmem/store.ts `FleetMemoryStore` over the shared fleet.db: table fleet_memory
   {item_id, version INTEGER (monotonic across the store), kind lesson|skill, text, files_json?, source_node,
   proposal_id, approved_by, valid_from, supersedes?} and fleet_memory_proposals {proposal_id, state
   pending|accepted|rejected, reason}; `nextVersion()`; `since(version)` ordered by version.
2. intake.ts `intakeMemoryProposal(deps, delivery)`: re-runs a redaction check on the text (an item that still
   matches a secret pattern is rejected with reason "secret pattern"), rejects exact duplicates of a live item
   ("duplicate"), otherwise accepts; appends memory_proposed (if the minion's did not replicate) and memory_decided
   {proposal_id, decision, reason, version?}; an accepted item gets the next version. Accept or reject is the
   rule above (the story says accepts or rejects with a reason), no owner approval for a lesson.
3. serve.ts `serveMemoryPull(deps, delivery)`: answers memory.pull {since_version} by fleet.send memory.items to
   that node with every item above the version (up to 200, then the rest on the next pull) and the current
   version. `pushToNodes(nodes, since)` for T149 (rollout) sends the same message unasked.
4. aux/packages/aux-node/src/wire_fleetmem.ts (replace the no-op): overlord side subscribes memory.propose and
   memory.pull and calls the above; a minion subscribes memory.items, builds the T139 pull object (since_version
   stored in node.db), calls apply, exposes `registerHandler(kind, fn)` and a `pullNow()` and pulls once at start.
Tests: accept path assigns increasing versions; reject on secret pattern and on duplicate with reasons; pull since
0 and since N returns the right slice; items are never deleted; wire test with a fake port end to end (minion
propose -> overlord accept -> second minion pull).
""",
  owns="aux/packages/fleet/src/fleetmem/store.ts, aux/packages/fleet/src/fleetmem/store.test.ts, aux/packages/fleet/src/fleetmem/intake.ts, aux/packages/fleet/src/fleetmem/intake.test.ts, aux/packages/fleet/src/fleetmem/serve.ts, aux/packages/fleet/src/fleetmem/serve.test.ts, aux/packages/aux-node/src/wire_fleetmem.ts, aux/packages/aux-node/src/wire_fleetmem.test.ts",
  accept=AUXACC(["@trellis/fleet", "@trellis/aux-node"], pre=TESTF(FL + "/src/fleetmem/store.test.ts", AN + "/src/wire_fleetmem.test.ts"))),

 dict(cid="T141", wave="12.1", core=0, pts={"E16-S07": 3}, mockup=None,
  title="app drivers as skills: a driver skill format keyed by app origin, loaded for a task's app, proposable as a T1 change, with a slot for learned read ops",
  body="""Read first: spec 011 design decision 5 and scenario 5; docs/spec/01-prd.md E16-S07 (and E16-S20 only for the
slot); aux/packages/skills/src/{loader,skills}.ts; aux/packages/pane/src/driver/actions.ts (PaneDriver is the
generic driver: a driver SKILL teaches an agent how to use one app through it, it is not code);
aux/packages/mission/src/store/store.ts AppRecord (the task's app: origin, kind).
1. aux/packages/skills/src/driver.ts (replace the stub): `parseDriverSkill(skill)` reads optional frontmatter
   `app_origins: [..]` (glob-free origins or `*.example.test` style host patterns), `app_kind: web|desktop`,
   `read_ops: []` (reserved for E16-S20, stored and returned, not interpreted); `driversForApp(skills, app)` returns
   the driver skills whose app_origins match the task's app origin (exact or host wildcard), sorted by version;
   `driverPromptBlock(skills, app)` returns the text added to the turn's skill list (name + description, body on
   demand as for any skill). Matching is by data only: no app name or origin appears in code.
2. `proposeDriverChange({name, app_origin, steps, read_ops?})` builds the SKILL.md (frontmatter above + the steps in
   plain words) and the candidate {kind: "skill", name, files} that the T1 proposal path (T145) submits; the
   skill name is `app-driver-<slug of the origin host>`.
3. docs/app-driver-skill.md: the format in plain words with one made-up example (origin https://app.example.test)
   and how a mission learns a new app (gap -> change card -> adopted driver).
4. A testdata example skill aux/packages/skills/testdata/driver-example/SKILL.md used by the tests.
Tests: frontmatter parse (origins, kind, read_ops kept); matching exact, wildcard host, no match, two drivers
ordered; the built SKILL.md loads with loadSkillDir and passes scanText; no hard-coded origin (grep test on
driver.ts for "http").
""",
  owns="aux/packages/skills/src/driver.ts, aux/packages/skills/src/driver.test.ts, aux/packages/skills/testdata/driver-example/SKILL.md, docs/app-driver-skill.md",
  accept=AUXACC(["@trellis/skills"], pre=TESTF(SK + "/src/driver.test.ts", "docs/app-driver-skill.md"))),

 dict(cid="T142", wave="12.1", core=0, pts={"E29-S01": 3}, mockup=None,
  title="notifier: severity routing with editable rules, quiet hours that hold low-severity items, Telegram channel adapter with Trellis's own bot config",
  body="""Read first: spec 011 design decision 7 and scenario 8; docs/spec/01-prd.md E29-S01; docs/spec/03-architecture.md
A13; aux/packages/mission/src/chat/alerts.ts (NotificationRow, routeAlert no-op hook, memoryNotifications);
tasks.md 'Contracts' ([notify] config). Trellis has its OWN bot: never read or reuse Hermes or any other tool's
credentials or config.
1. aux/packages/mission/src/notify/telegram.ts `createTelegramChannel({token, chatId, fetch?, baseUrl?})` with
   `send({title, text, link?})` calling POST <baseUrl>/bot<token>/sendMessage (default baseUrl
   https://api.telegram.org; fetch and baseUrl injectable for tests); the token is read once from the file named
   in config (`token_file`) or the env TRELLIS_TELEGRAM_TOKEN, trimmed; it is never logged, and an error message
   built from a failed call must not contain it. A 429 or a network error is returned as {ok:false, error}, never
   thrown (the router records the attempt).
2. quiet.ts `inQuietHours(now, {start: "22:00", end: "07:00", tz?})` (window may cross midnight; tz default the
   node's local zone) and router.ts `createNotifier({channels, rules, quiet, now, rows})`: `notify(event)` where
   event {id, kind: alert|approval|change|stopped, severity: low|medium|high, title, text, link?}; rules is
   an ordered list {match: {kind?, severity_min?}, channel: dashboard|telegram|none}; default rules: every event
   to the dashboard, severity medium and up and every approval and change to telegram; during quiet hours an item
   with severity low is held (state held, sent at the end of the window by `flush(now)`), medium and high are sent.
   Rows are written to the notifications port (NotificationRow with channel and state sent|held|failed, sent_at).
3. config.ts (in notify/): `parseNotifyConfig(raw)` for the shapes in tasks.md; editing the rules is editing the
   `[notify]` table (the story says rules editable; no editor page this sprint).
Tests with a fake HTTP server on loopback: sendMessage body and path, token never in a returned error or log, 429
handled; quiet hours across midnight table; routing table; held then flushed; failed send recorded as failed.
""",
  owns="aux/packages/mission/src/notify/telegram.ts, aux/packages/mission/src/notify/telegram.test.ts, aux/packages/mission/src/notify/quiet.ts, aux/packages/mission/src/notify/router.ts, aux/packages/mission/src/notify/router.test.ts, aux/packages/mission/src/notify/config.ts, aux/packages/mission/src/notify/config.test.ts",
  accept=AUXACC(["@trellis/mission"], pre=TESTF(M + "/src/notify/telegram.test.ts", M + "/src/notify/router.test.ts"))),

 dict(cid="T143", wave="12.1", core=0, pts={"E24-S03": 3}, mockup=None,
  title="Windows permanent: install.ps1 registers the TrellisBoot service (automatic start, restart forever) at the stable path, migrates the old boot task, uninstall removes both",
  body="""Read first: spec 011 design decision 8 and scenario 7; docs/spec/03-architecture.md 3.4 (Windows specifics: service
manager, paths, antivirus and firewall); packaging/get/install.ps1 (step 4 registers the SYSTEM scheduled task,
lines ~280-310; Uninstall-Trellis; -Check from sprint 11); core/internal/boot/platform_windows.go InstallService
(the service already exists: LocalSystem, automatic, failure actions restart without limit) and
core/cmd/trellis-boot/main.go (`trellis-boot install|uninstall`).
Evidence 25 Nov: the SCM service code and its privileged lifecycle test exist, the installer still uses a
scheduled task; this card moves the installer to the service.
1. install.ps1: the binaries go to the same path on every install and upgrade (C:\\Program Files\\Trellis\\bin\\
   trellisd.exe and trellis-boot.exe; an upgrade stops the service, swaps the files in place and starts it again,
   never renames the exe); step 4 runs `trellis-boot.exe install --bin-dir ... --state-dir ... -- <serve args>`
   (the same argument line the task used), then Start-Service; waits for the join as today; a service that stays
   StartPending longer than the wait fails with the service state and the last boot.log lines.
2. Migration: when a TrellisBoot scheduled task exists (installed by sprint 7-11), install stops it, unregisters
   it, then installs the service; no state or pin is touched.
3. -Uninstall: stop and delete the service (`trellis-boot.exe uninstall`), unregister the old task when present,
   then the sprint-11 removals; -Check also reports a leftover service or task.
4. scripts/test_install_service.py: checks install.ps1 text structurally (no PowerShell needed): contains the
   `trellis-boot.exe install` line, Start-Service, the migration branch, the uninstall branch, no
   Register-ScheduledTask outside the migration/uninstall code, and the fixed Bin path; plus a fake-bundle run of
   packaging/get/install.sh is NOT needed. Keep scripts/test_install.py green; update packaging/get/test-install.ps1
   with the service cases (the orchestrator runs it on ryzen, O12c).
5. packaging/get/README.md: the Windows section says service, stable path, upgrade in place.
Tests: scripts/test_install_service.py (above).
""",
  owns="packaging/get/install.ps1, packaging/get/test-install.ps1, packaging/get/README.md, scripts/test_install_service.py, scripts/test_install.py",
  accept=(TESTF("scripts/test_install_service.py") + 'python3 -m unittest discover -s scripts -p "test_install_service.py" && '
          'python3 -m unittest discover -s scripts -p "test_install.py" && echo accept-ok')),

 dict(cid="T144", wave="12.1", core=120, pts={"E24-S03": 3}, mockup=None,
  title="Windows signed: release.sh Authenticode-signs trellisd.exe and trellis-boot.exe when the owner's certificate is set; trellisd doctor checks its own signature",
  body="""Read first: spec 011 design decision 8 and scenario 7; docs/spec/03-architecture.md 3.4 (the exe is
Authenticode-signed, its path never changes, doctor re-runs after every upgrade) and ADR-006; scripts/release.sh
(Ed25519 owner signing already exists and stays; this is the Windows Authenticode layer on top); core/cmd/trellisd/
doctor.go and doctor_checks.go (the check pattern with a fix line, from sprint 11).
Evidence 25 Nov: no Authenticode code anywhere (grep authenticode/signtool/osslsigncode empty); the signing key in
release.sh is the owner's Ed25519 release key, a different thing.
1. scripts/release.sh: when TRELLIS_AUTHENTICODE_PFX (path to the owner's code-signing certificate, read by path,
   never printed) and TRELLIS_AUTHENTICODE_PASS_FILE are set, sign each windows .exe with `osslsigncode sign
   -pkcs12 ... -pass "$(cat file)" -h sha256 -n Trellis [-t TRELLIS_AUTHENTICODE_TS] -in X -out X.signed` and move
   the result over X BEFORE the Ed25519 .sig.json and SHA256SUMS are computed (the hashes are of the signed exe);
   osslsigncode missing while the pfx is set is an error; the pfx unset prints one line "windows exes not
   Authenticode-signed" and carries on (the dev path stays unsigned). scripts/test_release.py keeps passing.
2. scripts/test_sign_windows.py: runs release.sh against a fake osslsigncode placed first on PATH (a shell script
   that copies in to out and appends a marker) and a dummy pfx: signed before hashed (the SHA256SUMS entry matches
   the marked file), unset env path prints the one line, missing tool is an error.
3. core/cmd/trellisd/doctor_sign.go: check `signature` for the running exe: ok when signed and the signature
   verifies, else fix "trellisd.exe is not Authenticode-signed: antivirus rules keyed to its path and signer
   will not stick; install the signed release (see docs/setup.md)"; doctor_sign_windows.go verifies with
   WinVerifyTrust (load wintrust.dll through golang.org/x/sys/windows, already a dependency; no new module) and
   reads the signer subject; doctor_sign_other.go reports "not applicable on this OS" (ok). doctor.go gains one
   line to run it. The verify function is injectable so the Linux test covers the report and the fix line.
Tests: python tests above; doctor tests with injected verify results (signed, unsigned, untrusted chain).
""",
  owns="scripts/release.sh, scripts/test_release.py, scripts/test_sign_windows.py, core/cmd/trellisd/doctor.go, core/cmd/trellisd/doctor_sign.go, core/cmd/trellisd/doctor_sign_windows.go, core/cmd/trellisd/doctor_sign_other.go, core/cmd/trellisd/doctor_sign_test.go",
  accept=GOACC(["./cmd/trellisd/..."], pre=TESTF("core/cmd/trellisd/doctor_sign_test.go", "scripts/test_sign_windows.py"),
               tail=' && python3 -m unittest discover -s scripts -p "test_sign_windows.py" && python3 -m unittest discover -s scripts -p "test_release.py"')),

 # ================================================================ wave 12.2: over the wave-1 pieces
 dict(cid="T145", wave="12.2", core=0, pts={"E14-S02": 3}, mockup=None,
  title="minion T1 change proposal: tool change_propose builds the diff, rationale and source events, runs the gate, submits change.propose",
  body="""Read first: spec 011 design decision 2, 3 and 6 and scenarios 3 to 5; docs/spec/03-architecture.md 6.4 and A8;
docs/spec/01-prd.md E14-S02; aux/packages/skills/src/{risk,gate,driver,adopt}.ts (T136, T138, T141 APIs);
aux/packages/memory/src/pull.ts (T139); aux/packages/fleet/src/minion/index.ts and aux-node/src/fleet.ts (how a
minion aux sends to the overlord); aux/packages/skills/src/skills.ts ToolSpec and the skill_write event (diff_ref).
1. aux/packages/fleet/src/minion/change.ts (replace the stub) `proposeT1Change(deps, input)` with deps = {classify,
   runGate, send, append, readEvents, now}: input {kind, name, files, rationale, mission_id?, task_id?, need?};
   (a) classify (T136) must give T1 (T0 is a memory item and goes through T139; anything else returns
   {ok:false, reason}); (b) runT1Gate (T138): a fail returns {ok:false, gate} and nothing is submitted (failure
   blocks submit); (c) builds diff (unified, from the skill_write events and the files), source_event_ids (the
   events of the current task turn, at most 20), appends change_proposed {proposal_id, tier T1, hash =
   candidate_hash, reason, mission_id?, rationale, diff_ref, source_event_ids, gate_report_ref, summary}; (d) send
   change.propose with the files inline (the payload cap is 64 KiB, larger is {ok:false, reason: "too large"}).
2. The agent tool `change_propose` (ToolSpec, args {kind, name, rationale, need?}) reading the candidate from the
   agent's own skills directory (so the agent first writes the skill with skill_manage), exported as
   `changeToolSpec(deps)`; its result text says what was submitted and the gate checks.
3. aux/packages/aux-node/src/wire_changes_minion.ts (replace the no-op): registers the tool for mission and fleet
   task turns, wires the real ports (core.gate.run/report, fleet.send), and, through
   wireFleetMemory's registerHandler, registers the T147 skill adopter; it calls pullNow() every 5 minutes (a
   timer owned by this file) and right after a change decision notice.
Tests: classify refusal, gate failure blocks (send never called), happy path event order (gate -> append -> send),
oversize, tool args; wire test with a fake core and fake fleet port.
""",
  owns="aux/packages/fleet/src/minion/change.ts, aux/packages/fleet/src/minion/change.test.ts, aux/packages/aux-node/src/wire_changes_minion.ts, aux/packages/aux-node/src/wire_changes_minion.test.ts",
  accept=AUXACC(["@trellis/fleet", "@trellis/aux-node"], pre=TESTF(FL + "/src/minion/change.test.ts", AN + "/src/wire_changes_minion.test.ts"))),

 dict(cid="T146", wave="12.2", core=0, pts={"E14-S02": 3}, mockup=None,
  title="overlord change record: intake of change.propose, gate re-run, change_proposed/decided, approved change recorded in fleet memory, decide by the owner",
  body="""Read first: spec 011 design decisions 2, 3, 4 and 6 and scenarios 3, 5 and 6; docs/spec/03-architecture.md 6.4
(T1 artifacts: approved, recorded in fleet memory, adopted by pull) and A9; aux/packages/fleet/src/fleetmem/*
(T140 store and pushToNodes), skills/src/gate.ts and risk.ts, mission/src/chat/api.ts ApprovalsPort and
missions.ts (T135 routes `change:` request ids to changes.decide); tasks.md 'Contracts' (change record).
1. aux/packages/fleet/src/changes/store.ts: fleet.db table change_proposals {proposal_id, mission_id?, task_id?,
   minion, tier, kind, name, files_json, diff, rationale, summary, gate_json, state pending|approved|rejected,
   decided_by?, note?, requested_at, decided_at?}.
2. intake.ts `intakeChange(deps, delivery)`: classify (T136) must be T1; re-run the T1 gate on the overlord against
   the received files (trust the files, not the minion's report) and keep both results; store as pending; make the
   plain-words `what` ("add skill <name>: <rationale first sentence>") and the diff summary (files, +/- lines);
   append change_proposed on the overlord ledger (if the minion's did not replicate) so the chat projection (T149)
   sees it.
3. decide.ts `decideChange(deps, proposal_id, {decision: approve|reject, note?, by})`: approve -> state approved,
   append change_decided {decision, by human:<login>}, add one fleet_memory item kind skill (files inline,
   proposal_id, approved_by) through the T140 store, so every minion adopts it by pull; reject -> state rejected
   with the note and nothing is recorded. The approval record IS the change_decided event (nothing more).
   Returns the stored item version for T149's rollout.
4. aux/packages/aux-node/src/wire_changes_overlord.ts (replace the no-op): subscribes change.propose, builds the
   changes service (`createChanges` from fleet/src/changes) and wires: ApprovalsPort `change:` ids -> decideChange;
   the gap handler and rollout stubs of the mission package by their T135 signatures (T148, T149 fill them).
Tests: intake stores pending and re-runs the gate (a minion report of pass with failing files is stored as fail);
T3 or unclassified refused; approve records a fleet_memory skill item with the next version and a change_decided;
reject records nothing in memory; wire test with a fake port.
""",
  owns="aux/packages/fleet/src/changes/store.ts, aux/packages/fleet/src/changes/store.test.ts, aux/packages/fleet/src/changes/intake.ts, aux/packages/fleet/src/changes/intake.test.ts, aux/packages/fleet/src/changes/decide.ts, aux/packages/fleet/src/changes/decide.test.ts, aux/packages/aux-node/src/wire_changes_overlord.ts, aux/packages/aux-node/src/wire_changes_overlord.test.ts",
  accept=AUXACC(["@trellis/fleet", "@trellis/aux-node"], pre=TESTF(FL + "/src/changes/intake.test.ts", FL + "/src/changes/decide.test.ts", AN + "/src/wire_changes_overlord.test.ts"))),

 dict(cid="T147", wave="12.2", core=0, pts={"E14-S02": 2}, mockup=None,
  title="adoption by pull: an approved skill item from fleet memory is written into the minion's skills through the normal skill write path",
  body="""Read first: spec 011 design decision 4 and scenario 5; docs/spec/03-architecture.md 6.4 (last paragraph, adopt by
pull or opt out with a reason); aux/packages/skills/src/skills.ts (createSkillsTools, skill_manage create / patch /
write_file, the ledger event before the write, backups); aux/packages/memory/src/pull.ts (handlers[kind] from T139);
aux/packages/skills/src/gate.ts (T138).
1. aux/packages/skills/src/adopt.ts (replace the stub) `createSkillAdopter({skills, runGate, optOut?, append})`
   returning the handler for fleet memory items of kind skill: if the skill does not exist yet it is created,
   if it exists with different content and a lower version it is patched; every write goes through the same
   append-first, atomic-write path as skill_manage (so it is a skill_write event with actor fleet:adopt and the
   proposal id in the reason); the gate runs locally on the incoming files first and a failing item is skipped
   with a logged reason (not retried until its version changes). `optOut(name)` is a list in the node config
   `[changes] opt_out = [..]`; an opted-out skill is skipped and recorded as an event with that reason.
2. A pinned skill is never overwritten (existing rule); the result of each adoption is returned
   {adopted: names[], skipped: [{name, reason}]}.
Tests: new skill created; changed skill patched; same version is a no-op; pinned skill skipped; a gate failure is
skipped; opt-out recorded; the skill_write event carries the proposal id.
""",
  owns="aux/packages/skills/src/adopt.ts, aux/packages/skills/src/adopt.test.ts",
  accept=AUXACC(["@trellis/skills"], pre=TESTF(SK + "/src/adopt.test.ts"))),

 dict(cid="T148", wave="12.2", core=0, pts={"E36-S16": 2}, mockup=None,
  title="mission capability gap: planning-time and task-time gaps raise one mission_capability_gap event, one agent is asked to build the change, the task stays blocked needs_change",
  body="""Read first: spec 011 design decision 6 and scenarios 3 and 4; docs/spec/01-prd.md E36-S16; evidence 25 Nov: the
task-time path is built (aux/packages/mission/src/runner/run.ts:281 sets capability_gap detail, BLOCK_CAPABILITY_GAP
= "capability_gap", chat alert and kanban reason, e2e009 scenario 6 first half passes); missing are the event, the
planning-time gap, the build request and the needs_change state. aux/packages/mission/src/plan/turn.ts
(planMission, the plan result), fleet task creation (tasks.create as in chat/api.ts newTask).
1. aux/packages/mission/src/gap/index.ts (replace the stub) `createGapHandler({append, tasks, fleet, now})`:
   `onTaskBlocked(ev)` for a task_blocked with reason capability_gap, and `onPlanGap(mission_id, gap)` for a
   plan step no minion can do; each appends ONE mission_capability_gap {mission_id, task_id?, need (plain words),
   source planning|task, minion?} (deduped per mission + task, or mission + need text for planning), then asks one
   agent to build the change: a new task assigned to the minion that hit it (planning gap: the overlord's own
   agent) with the instruction "build the change that closes this gap: <need>; write the skill (an app driver
   skill if the gap is an app), then call change_propose with mission_id <id>"; and marks the waiting task
   blocked with reason needs_change (task.blocked with that reason, the kanban shows it as needs you).
2. runner/run.ts: when a turn outcome has capability_gap, the blocked reason stays capability_gap and the new
   handler is called (one call site); plan/turn.ts: the planner's JSON may carry `gaps: [{step, need}]` which are
   passed to onPlanGap after the plan is stored (the plan itself still saves).
3. After the change is decided the task is re-issued by T149; this card only leaves the task in needs_change.
Tests: task-time gap -> one event, one build task to the right minion, task needs_change; the same gap twice ->
one event; planning gap -> event and the build task on the overlord agent; no gap -> nothing.
""",
  owns="aux/packages/mission/src/gap/index.ts, aux/packages/mission/src/gap/gap.test.ts, aux/packages/mission/src/runner/run.ts, aux/packages/mission/src/runner/run.test.ts, aux/packages/mission/src/plan/turn.ts, aux/packages/mission/src/plan/turn.test.ts",
  accept=AUXACC(["@trellis/mission"], pre=TESTF(M + "/src/gap/gap.test.ts"))),

 dict(cid="T149", wave="12.2", core=0, pts={"E36-S17": 3}, mockup=None,
  title="mission change: GET /mission/api/changes, the change as one chat approval message, rollout to the mission's minions, blocked task re-issued, mission_change event",
  body="""Read first: spec 011 design decision 6 and scenarios 5 and 6; docs/spec/01-prd.md E36-S17;
aux/packages/mission/src/chat/project.ts (approval messages, expired outcome) and chat/api.ts (act, the existing
approve/deny route you reuse; no new decide path); aux/packages/fleet/src/fleetmem/serve.ts pushToNodes (T140);
aux/packages/fleet/src/changes (T146: stored proposals, decideChange returns the memory version); tasks.md
'HTTP shapes' (GET /mission/api/changes).
1. aux/packages/mission/src/changes/api.ts `handleChanges(deps, req, res)` for GET /mission/api/changes?
   mission_id=&state=pending|all: rows from the change_proposals store (T146) in the tasks.md shape (what, tier,
   diff summary, gate result, state), newest first.
2. chat/project.ts: a change_proposed event of tier T1 with a mission_id becomes ONE chat message of type approval
   (request_id `change:<proposal_id>`, text "To do this I need to add <what>; approve? tier T1, gate <pass|fail>"
   with the diff summary in refs), with the approve / deny actions of the existing approval message; a
   change_decided closes it like approval_decided.
3. changes/rollout.ts `createRollout({fleetmem, tasks, append, fleet})`: `onChangeDecided(proposal)` for an
   approved mission change: push the new memory items to the minions assigned to that mission (pushToNodes with
   their since versions) without waiting for their next pull; once a minion has reported the version (its next
   task.progress or a memory.pull since >= version, or 60 s) re-issue the blocked needs_change task as a fresh task
   with the same instruction (tasks.create with an idempotency key from the proposal id), move the mission on;
   append mission_change {mission_id, proposal_id, tier, decision approved, approved_by human:<login>} (a reject
   appends decision rejected with the owner's note and leaves the task blocked); the mission report includes the
   mission_change events (reuse the report builder's event list).
Tests: handleChanges rows; project.ts turns the event into one approval message and closes it on decision;
approve -> push to the mission's minions only, task re-issued once, one mission_change; reject -> blocked stays,
event carries the note; the second approve action is closed.
""",
  owns="aux/packages/mission/src/changes/api.ts, aux/packages/mission/src/changes/api.test.ts, aux/packages/mission/src/changes/rollout.ts, aux/packages/mission/src/changes/rollout.test.ts, aux/packages/mission/src/chat/project.ts, aux/packages/mission/src/chat/project.test.ts",
  accept=AUXACC(["@trellis/mission"], pre=TESTF(M + "/src/changes/api.test.ts", M + "/src/changes/rollout.test.ts"))),

 dict(cid="T150", wave="12.2", core=0, pts={"E36-S17": 2}, mockup="S05-self-change-review.html",
  title="aux change card: the approval message for a mission change shows what it adds, tier, diff summary and gate result, approve and reject in two taps",
  body="""Read first: spec 011 scenario 5 and design decision 6; the chat message rendering in
aux/packages/mission/static/chat.mjs (approval messages) and tabs-approvals.mjs (the two-tap pattern from sprint
11); tasks.md 'HTTP shapes' (GET /mission/api/changes).
1. aux/packages/mission/static/change-card.mjs (replace the stub) and change-card.css: registers a renderer for
   chat approval messages whose request_id starts with `change:`; one calm card: the sentence "To do this I need to
   add <what>; approve?", the tier chip (T1), the diff summary as a short list (files, +/- lines, first lines of
   the skill text in a collapsed block), the gate result as one line (pass, or the failing check names in the
   grey/red accent), and Approve / Reject each needing two taps (tap, then "Confirm approve"), posting to the
   existing POST /mission/api/<mission>/chat/<msg_id>/<approve|deny>. After the decision the card shows "Approved
   by <login>" or "Rejected: <note>" and the rollout line "<n> minions updated" when GET /mission/api/changes says so.
2. Reject asks for an optional one-line note (sent as note).
3. aux/packages/mission/src/changes/card.static.test.ts imports ../../static/change-card.test.mjs (the package
   glob only runs src/**/*.test.ts).
Tests (DOM-free): render model from a fake approval message and changes answer; two taps needed; the note is sent
on reject; a failed gate shows its check names; no innerHTML (grep).
""",
  owns="aux/packages/mission/static/change-card.mjs, aux/packages/mission/static/change-card.css, aux/packages/mission/static/change-card.test.mjs, aux/packages/mission/src/changes/card.static.test.ts",
  accept=AUXACC(["@trellis/mission"], pre=TESTF(MS + "/change-card.test.mjs", M + "/src/changes/card.static.test.ts"))),

 dict(cid="T151", wave="12.2", core=0, pts={"E29-S01": 2}, mockup=None,
  title="notifier wiring: alerts, approvals, changes and Stop go through the notifier; [notify] config and the owner's token file",
  body="""Read first: spec 011 design decision 7 and scenario 8; aux/packages/mission/src/notify/* (T142: createNotifier,
createTelegramChannel, parseNotifyConfig); aux/packages/mission/src/chat/alerts.ts (routeAlert no-op hook, where
alert rows are written); aux/packages/aux-node/src/config.ts (T135 parses [notify]); tasks.md 'Contracts'
([notify] config).
1. alerts.ts: routeAlert(row) calls the notifier registered through `setAlertRouter(fn)` (default no-op, so the
   chat tests keep passing); an alert row becomes a notify event {kind: alert, severity from the row, title, text,
   link to /mission/}.
2. aux-node/src/wire_notify.ts (replace the no-op): builds the telegram channel from `[notify.telegram] token_file,
   chat_id` (token file read at start; a missing file or empty config means no telegram channel and one logged
   line, never an error), the dashboard channel on the existing notifications port, the notifier with the config's
   rules and quiet hours, and routes: chat alerts (setAlertRouter), approval_requested and the change approval
   message (kind approval / change), and stop (kind stopped) when /ops/stop reports one. The link in a message is
   the overlord's tailnet URL of /mission/ (host from config `[notify] link_base`, empty = no link). A held item is
   flushed on a timer at the end of the quiet window.
3. docs/notify.md is written by T154; this card documents the config keys in comments at the top of wire_notify.ts.
Tests with the fake Telegram server: an alert row at severity medium reaches the fake chat once (dedupe by row id),
quiet hours hold a low alert and flush it later, no token file means no channel and no crash, the token never
appears in any logged line.
""",
  owns="aux/packages/aux-node/src/wire_notify.ts, aux/packages/aux-node/src/wire_notify.test.ts, aux/packages/mission/src/chat/alerts.ts, aux/packages/mission/src/chat/alerts.test.ts",
  accept=AUXACC(["@trellis/aux-node", "@trellis/mission"], pre=TESTF(AN + "/src/wire_notify.test.ts"))),

 # ================================================================ wave 12.3: the exit test automation and the finish
 dict(cid="T152", wave="12.3", core=0, pts={"E2E-CHG": 2}, mockup=None,
  title="e2e009 scenario 6 change half switched on: scripted model builds an app driver skill, the owner approves the change card, Linux minion and the Windows lane",
  body="""Read first: spec 011 scenario 9 (the exit test's automated companion); core/e2e/e2e009/scenarios_test.go
s6CapabilityGap and changeSliceLanded (T135 made it env-gated); core/e2e/e2e009/mission_test.go (the scripted fake
model: gap marker turns, CAPABILITY_GAP reply) and testdata/mission.json; docs/e2e009.md; scripts/e2e009-win.sh and
scripts/e2e009.ps1 (the Windows lane from sprint 11).
1. mission_test.go: the scripted model answers the build task ("build the change that closes this gap") with the
   tool calls skill_manage create (an app driver skill for the mission's app origin, taken from
   TRELLIS_E2E_APP_ORIGIN, never a fixed app) and change_propose; and answers the re-issued gap step with a normal
   completion. testdata/mission.json keeps the app generic.
2. scenarios_test.go: changeSliceLanded() is replaced by the real condition (the env TRELLIS_E2E_CHANGE_HALF != "0",
   default ON now); the scenario asserts the approve message (tier, gate), the owner's approve through the chat
   action route, mission_change on the overlord ledger, the skill present on the minion that will rerun the step
   (adopted by pull, or pushed by the rollout), the re-issued step done and the mission running or done. A new
   change_half_test.go holds the helpers (skill present on a minion, memory version reached) for both OS lanes.
3. The Windows lane (win_lane_test.go from sprint 11) runs the change half with ryzen as the minion that hit the
   gap; a Linux minion is the second minion that adopts the driver by pull. Linux-only assertions stay skipped on
   Windows with the reason.
4. scripts/e2e009.sh, e2e009-win.sh, e2e009.ps1 pass TRELLIS_E2E_CHANGE_HALF through; docs/e2e009.md: scenario 6
   'change half' section (how to run, expected time, what proves it).
Tests: the accept below (vet under both OS and tags, the runners' --dry); the real run is the orchestrator's (O12e).
""",
  owns="core/e2e/e2e009/mission_test.go, core/e2e/e2e009/scenarios_test.go, core/e2e/e2e009/change_half_test.go, core/e2e/e2e009/win_lane_test.go, core/e2e/e2e009/testdata/mission.json, scripts/e2e009.sh, scripts/e2e009-win.sh, scripts/e2e009.ps1, docs/e2e009.md",
  accept=(TESTF("core/e2e/e2e009/change_half_test.go") + "cd core && gofmt -l . | (! grep .) && go vet " + E2ETAGS +
          " ./e2e/e2e009/ && GOOS=windows go vet " + E2ETAGS + " ./e2e/e2e009/ && cd .. && bash scripts/e2e009-win.sh --dry && "
          "grep -q 'change half' docs/e2e009.md && echo accept-ok")),

 dict(cid="T153", wave="12.3", core=0, pts={"E24-S03": 2}, mockup=None,
  title="Windows permanent proof: runner and checklist for service, reboot, signed exe and Defender on, logs to docs/windows-permanent.txt",
  body="""Read first: spec 011 design decision 8 and scenario 7; scripts/e2e008-win.sh and e2e008.ps1 (the Windows runner
pattern: Linux side stages, the elevated ssh session on ryzen runs the PowerShell, --dry prints the plan and needs no
host); core/e2e/e2e009/win_lane_test.go TestWinLane_Defender (the Defender status check); PRD E24-S03 acceptance
(starts at boot with no logged-in user, restarts forever, passes join and task on a real Windows host with Defender
on); packaging/get/install.ps1 (T143), the doctor signature check (T144).
1. scripts/winperm.ps1 (run on ryzen, elevated): prints and checks in order: Defender real-time protection on
   (Get-MpComputerStatus); the TrellisBoot service exists, StartType Automatic, recovery actions restart without
   limit (sc.exe qfailure), account LocalSystem; the exe path is C:\\Program Files\\Trellis\\bin\\trellisd.exe;
   Get-AuthenticodeSignature status and signer; `trellisd doctor` exit 0; kills trellis-boot.exe and waits for the
   service to come back; then (with -Reboot) schedules a reboot, and a second invocation `-AfterReboot` (run by the
   orchestrator through ssh once the host is back) checks the service started with no logged-in user (session 0,
   no explorer owner) and that the node is online in `trellisd node list` on the overlord; ends with one verdict
   line per check and PASS or FAIL.
2. scripts/winperm-win.sh: the Linux-side runner (like e2e008-win.sh): copies the script, runs the first half over
   ssh, handles the reboot wait (ssh retry up to 5 minutes), runs -AfterReboot, writes docs/windows-permanent.txt;
   `--dry` prints the plan and the exact commands and needs no ryzen.
3. docs/windows-permanent.md: what is proved and how to run it (O12c and O12e), including the owner's certificate
   step (real certificate or a self-signed one trusted on ryzen) in plain words.
Tests: bash -n on the runner and `--dry` output contains each check name (the accept below).
""",
  owns="scripts/winperm.ps1, scripts/winperm-win.sh, docs/windows-permanent.md",
  accept=(TESTF("scripts/winperm-win.sh", "docs/windows-permanent.md") + "bash -n scripts/winperm-win.sh && bash scripts/winperm-win.sh --dry | grep -q Defender && "
          "bash scripts/winperm-win.sh --dry | grep -q Authenticode && bash scripts/winperm-win.sh --dry | grep -q reboot && echo accept-ok")),

 dict(cid="T154", wave="12.3", core=0, pts={}, mockup=None,
  title="finish: implemented flags for the changes API, owner guides for mission changes and Telegram, setup guide updated for the Windows service",
  body="""Read first: tasks.md 'HTTP shapes'; the merged T135-T153 .sf/result.json notes are pasted below by the
orchestrator when it releases this card.
1. schema/v1/aux-api.json: implemented true for GET /mission/api/changes; scripts/api_compat.py passes.
2. docs/changes.md (plain words, for the owner): what a capability gap is, what the change card says and what
   approving does (the mission's minions get the new skill and the blocked step runs again), where changes are
   recorded (mission report, fleet memory), what is never allowed (T3 core changes), how to opt a skill out
   (`[changes] opt_out`).
3. docs/notify.md: create the Trellis bot with BotFather, put the token in a file (0600) and set `[notify.telegram]
   token_file` and `chat_id`, find the chat id, quiet hours and the rules in `[notify]`, a test message command
   (`trellisd ctl` is not touched: the doc says to raise a test alert from the mission page's alert test or the
   curl line in the doc), and that Trellis uses its own bot only.
4. docs/setup.md: the Windows section now says service, stable path, signed release (T143, T144) and links
   docs/windows-permanent.md.
""",
  owns="schema/v1/aux-api.json, docs/changes.md, docs/notify.md, docs/setup.md",
  accept=TESTF("docs/changes.md", "docs/notify.md") + "python3 scripts/api_compat.py && " + AUXACC(["@trellis/aux-node"])),
]

FORBIDDEN = re.compile(r"\b(owns|accept|repo|spec|base):", re.I)
APP_NAMES = re.compile(r"god'?s.?eye|gev\b|10\.33\.93\.72|4173", re.I)

# Builder split: t3-agy takes self-contained aux cards that hold no boundary of their own (gate checks, app driver
# skill format, notifier, skill adoption, the change card, notifier wiring), about one card in three; core, Windows,
# e2e, packaging, the contracts card and the cards that hold a boundary (fleet memory stores, change record,
# mission gap/rollout, proposal path) stay on t3-claude.
AGY_CARDS = {"T138", "T141", "T142", "T147", "T150", "T151"}
CLAUDE_ONLY = {"T135", "T136", "T137", "T143", "T144", "T152", "T153", "T154"}  # contracts, core, packaging, Windows, e2e, finish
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
    assert ids == [f"T{n}" for n in range(FIRST, FIRST + len(ids))], ids  # continues after sprint 11 (T121-T134)
    assert CARDS[0]["wave"] == "12.0" and [c for c in CARDS if c["wave"] == "12.0"] == [CARDS[0]], "wave 0 first, alone"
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
        assert not re.search(r"e2e0\d\d(-win|-lxd)?\.sh(?! --dry)", a) and not re.search(r"bash scripts/winperm-win\.sh(?! --dry)", a), (c["cid"], "runners only with --dry")
        assert not re.search(r"phone|375 ?px|S44", c["title"] + c["body"] + c["owns"] + (c.get("mockup") or ""), re.I), (c["cid"], "desktop only (owner 24 Nov)")
        m = FORBIDDEN.search(HEAD + c["title"] + c["body"] + (c.get("mockup") or ""))
        assert not m, (c["cid"], m.group(0))
        assert not APP_NAMES.search(c["title"] + c["body"] + c["owns"]), (c["cid"], "hard-coded app")
        assert sum(c["pts"].values()) <= 8, c["cid"]
        for s in c["pts"]:
            assert s in STORIES, (c["cid"], s)
        if is_ui(c) and c["cid"] != "T135":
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
    assert sum(sum(c["pts"].values()) for c in CARDS) == PLAN_POINTS, "sprint stays at the approved points"
    for w in sorted({c["wave"] for c in CARDS}):
        paths = [(c["cid"], p.strip()) for c in CARDS if c["wave"] == w for p in c["owns"].split(",")]
        for i, (a, p) in enumerate(paths):
            for b, q in paths[i + 1:]:
                if a == b:
                    continue
                pp, qq = p.rstrip("*").rstrip("/"), q.rstrip("*").rstrip("/")
                assert not (pp == qq or (p.endswith("**") and q.startswith(pp + "/")) or
                            (q.endswith("**") and p.startswith(qq + "/"))), (w, a, p, b, q)
    for c in CARDS:
        if c["cid"] in CLAUDE_ONLY:
            assert who(c) == "t3-claude", (c["cid"], "core/Windows/e2e/contracts stay on claude")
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
            "projected": int(CORE_NOW + core * OVERRUN), "ceiling": CORE_CEILING}


def markdown():
    t = totals()
    print("| Card | Wave | Builder | Points | Stories | Core lines (est / cap) | Mockup |")
    print("|---|---|---|---|---|---|---|")
    for c in CARDS:
        st = ", ".join(f"{k} {v}" for k, v in c["pts"].items()) or ("contracts" if c["wave"] == "12.0" else "finish")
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
    print(f"- points: {t['points']} (approved plan {t['plan_points']}: E13-S03 5 -> 4, E36-S16 3 -> 2, new E2E-CHG +2 "
          f"for the e2e009 scenario 6 change half)")
    print(f"- core: estimate {t['core_estimate']} (caps {t['core_caps']}), at x{OVERRUN} {t['core_at_overrun']}; "
          f"now {t['core_now']}, projected {t['projected']} of ceiling {t['ceiling']}")


# Owner 25 Nov 2026: "skip the telegram bot features to much later". E29-S01 (T142 notifier + Telegram adapter,
# T151 notifier wiring) is out of sprint 12; the cards stay listed for the later sprint but are never created here.
DEFERRED = {"T142", "T151"}
DEFERRED_NOTE = ("\n\nOWNER 25 Nov: Telegram and the notifier (E29-S01, T142/T151) are DEFERRED to a much later sprint. "
                 "Skip every Telegram / notifier / [notify] part of this card; do not document or wire them.\n")


def create(wave, topic):
    rc = run_card_mod()
    for c in [c for c in CARDS if c["wave"] == wave]:
        if c["cid"] in DEFERRED:
            print(c["cid"], "deferred by owner, not created")
            continue
        body, owns, accept, repo = parse(c, rc)
        if re.search(r"[Tt]elegram|notifier", body):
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
