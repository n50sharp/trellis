#!/usr/bin/env python3
"""DRAFT, DRY-RUN BY DEFAULT: sprint-14 factory cards (spec 013, the fleet and safety tail: rules, traces, backups,
signed updates, Windows as overlord, coexistence) for board trellis-harness.
Usage: s14_tail_cards.py --dry       print card id, builder, wave, points, body length, parse check (totals as # line)
       s14_tail_cards.py --totals    print the point and core-line tables (markdown) for tasks.md
       s14_tail_cards.py --show T1NN print one card body
       s14_tail_cards.py --create --wave 14.0 --topic <thread id>   create one wave's cards (only after review)
Copied from s13_trust_cards.py (structure, per-card builder split, create mode, deferred set, check()). check()
also dry-parses every body with fctl's own run_card.parse_card_fields / resolve_repo, asserts that every card names
where its code is wired on the real entry point (aux-node/src/main.ts chain, or fleetd / trellisd), names the test
that drives it from that entry point, owns at least one test file, and that only the cards allowed to touch an
entry-point file own one.
Scope: docs/plan-ui-setup-first.md 'Sprint 14 (was 13): fleet and safety tail (46)': E10-S02, S03, S04 (rules form,
publish with golden tests, rollback), E18-S01 (traces), E18-S07 (telemetry buffer), E24-S08 (Windows overlord),
E23-S01, S02 (backups, restore with epoch bump), E25-S01, S03 (signed staged updates, version drift), E34-S01
(coexistence). Re-estimated from the code (specs/013-fleet-safety-tail/plan.md 'Evidence'): 46 PRD points, 12 points
of built credit, plus AUX-PKG (3, found while mapping: the install lines install no aux) and E2E-TAIL (3) = 40.
Builders: t3-claude for core/Go, e2e, packaging, the contracts card and the wiring cards; t3-agy (about one card in
three) for self-contained aux/UI cards. Card ids continue from T169 (T155-T168 are sprint 13,
scripts/s13_trust_cards.py)."""
import os, json, re, subprocess, sys
from collections import OrderedDict

BOARD = "trellis-harness"
REPO = "/home/ngom/fleet-workspaces/trellis-harness/trellis"
UX = "/home/ngom/fleet-workspaces/trellis-harness/docs/ux"
WHO = "t3-claude"
ARGS = sys.argv[1:]
FIRST = 169

THEME_NOTE = ("LOOK (owner 2026-11-23): every page and side panel links aux/packages/canvas/static/theme/ember.css "
              "first (ember tokens + the agreed glass-shapes backdrop); use its tokens and the .card class; never "
              "another background. ")

# Story: (PRD points, points the sprint plan gives it, points left for the cards). Points left count only what the
# code does not do yet (plan.md 'Evidence'), checked 25 Nov against main 1b056bd. AUX-PKG and E2E-TAIL are not PRD
# stories: AUX-PKG is the gap found while mapping (no product path installs aux on a node), E2E-TAIL the live
# e2e009 scenarios of this sprint (as E2E-TRUST in sprint 13).
STORIES = OrderedDict([
    ("E10-S02", (8, 7, 7)),    # rules form (paths, binaries, endpoints, packages, operations, scopes), raw tab, drafts
    ("E10-S03", (5, 4, 4)),    # publish: validate, golden tests, sign, push, nodes ack the bundle hash
    ("E10-S04", (3, 2, 2)),    # diff between versions, one-click rollback (a republish, versions only go up)
    ("E18-S01", (5, 4, 4)),    # traces and metrics, OTel GenAI convention pinned, ids not content
    ("E18-S07", (2, 1, 1)),    # telemetry buffered while the overlord is unreachable (the replicated ledger)
    ("E24-S08", (5, 4, 4)),    # the same signed Windows artifact runs as overlord; e2e with the overlord on Windows
    ("E23-S01", (5, 4, 4)),    # scheduled overlord backups, realm key encrypted to an owner key, integrity check
    ("E23-S02", (3, 2, 2)),    # restore refuses without an epoch bump; the restored overlord announces the new epoch
    ("E25-S01", (5, 3, 3)),    # owner-signed updates staged through the overlord, drain before restart
    ("E25-S03", (2, 1, 1)),    # version drift view
    ("E34-S01", (3, 2, 2)),    # run beside the owner's other services: no clash, all identifiers prefixed trellis
    ("AUX-PKG", (0, 3, 3)),    # new: release.sh builds the signed aux bundle, the install lines stage it
    ("E2E-TAIL", (0, 3, 3)),   # new: e2e009 fleet-tail subtests on the live Linux rig
])
PLAN_POINTS = 40                    # sprint 14 as drafted here (docs/plan-ui-setup-first.md 'Sprint 14')
CORE_NOW = 42305                    # bash scripts/core_size.sh at 1b056bd (Windows count; Linux 39705)
CORE_CEILING = 45000                # scripts/core_size_budget.json
OVERRUN = 2.0                       # sprint-8 core cards ran ~2x estimate (core_size_budget.json _reason)

DONE = {"14.0": ("Sprint 13 is merged (the three trust modes and the mission Audit tab) and the orchestrator's "
                 "'before this sprint' runs are done (spec 013 'Before this sprint')."),
        "14.1": ("The sprint-14 wave-0 contracts card T169 is merged: the new events and payload fields, the fleet kinds "
                 "policy.bundle and update.offer, the core API methods policy.check, policy.versions, release.apply, "
                 "backup.run and backup.status (registered, answering through stubs), the front door route POST "
                 "/canvas/policy/publish (503 stub), the CLI verbs backup, restore and ctl stage, the doctor coexist "
                 "check slot, the aux stub modules in mission (rules, traces, updates, backup) and fleet (minion "
                 "update), the wire_tail_*.ts files called from missions.ts and fleet.ts, the static mount points and "
                 "the [backup], [updates] and [telemetry] aux settings. Every stub is marked STUB(T1NN). The shapes in "
                 "specs/013-fleet-safety-tail/tasks.md are final for this sprint."),
        "14.2": ("Sprint-14 waves 0 and 1 are merged: policy check, golden runner and version store; the rules model, "
                 "compiler, drafts, API and diff; spans, metrics and the OTLP export; the core backup and its owner "
                 "key; release.apply; the update rollout and the minion drain; the coexist doctor check; the signed aux "
                 "bundle in the release and its staging by the install lines."),
        "14.3": ("Sprint-14 waves 0 to 2 are merged: policy publish and apply, restore with epoch bump, the Windows "
                 "overlord install, both wiring cards, the Rules tab, the backup card and the version drift and "
                 "rollout view on the Machines page.")}

HEAD = ("{cid} (spec 013 sprint 14, fleet and safety tail, wave {wave}): {title}. Read AGENTS.md, "
        ".specify/memory/constitution.md and specs/013-fleet-safety-tail/{{spec,tasks}}.md first; spec.md 'Design "
        "decisions' is binding and tasks.md 'Contracts' and 'HTTP shapes' are the contract. Do not re-read the whole "
        "docs/spec tree; the sections you need are named below. EVERYTHING YOU NEED IS IN THIS CARD BODY: builders "
        "cannot read kanban comments, so never wait for or look for instructions there; when the body and a comment "
        "disagree, the body wins. {done} Read exported APIs with `trail skeleton <file>`, `trail callers <symbol>` and "
        "`trail ask \\\"<plain words>\\\"` before opening whole files. NEVER edit core/go.mod or core/go.sum (Go stdlib "
        "only beyond what go.mod has), never add an npm dependency and never edit a package.json: aux packages reach "
        "each other through relative imports (as aux/packages/aux-node/src/missions.ts does) or through ports the "
        "wire_*.ts files inject. PROTOTYPE: build the normal path plus a few core tests only; no security hardening, "
        "no adversarial or extreme edge cases, no extra test suites (owner decision, saves tokens). Owner order "
        "(\\\"ignore all the risk, too much safeguards\\\"): add NO safeguard, second approver, confirmation sheet, "
        "limit or approval gate beyond what the card says; one click does what it says. Do not add event kinds, "
        "error codes, fleet kinds, Cedar actions, API methods or routes beyond the wave-0 contracts. Trellis is "
        "app-agnostic: NEVER hard-code an app, an app origin, a neighbour service, a button label or a host name "
        "(ryzen is only the demo Windows host); test data uses example.test names; rules, neighbour services and "
        "release directories are data. DESKTOP ONLY: build for a computer browser (owner 24 Nov), no narrow-screen "
        "work. Cards of a wave run IN PARALLEL on disjoint files: touch only the paths on the owns line; it already "
        "lists the test files next to the code you change and every entry-point file (aux-node/src/main.ts, "
        "fleet.ts, missions.ts, wire_*.ts, core/cmd/trellisd/main.go) this card may touch; if you truly need another "
        "file, stop and say so in .sf/result.json. WIRING (owner 25 Nov: features were built and unit-tested but "
        "never wired): a feature that is not reached from the real entry point does not count. The WIRED AT line "
        "names your call path and the ENTRY TEST line names the test that drives your code through it; write that "
        "test when the line says this card owns it, and keep the call path working. Remove the STUB(T1NN) marker "
        "of every stub you replace. Test first. Build and test Go with -tags \\\"$(bash scripts/go-tags.sh)\\\"; run "
        "gofmt, go vet (also GOOS=windows) and go test in core/, and `bash scripts/core_size.sh` (trellisd budget "
        "45,000 = ceiling). Your first-party core line cap is {cap} non-test lines (estimate {core}); if you would "
        "pass it, finish lean, report the measured number in .sf/result.json notes and set status done. NO real "
        "network, no tailnet, no root, no Windows tools (pwsh, signtool, sc.exe) and no ssh or lxc in tests; the "
        "accept line runs on the Linux box only; loopback listeners in tests are fine; use tailnet.FakeNet, "
        "fleet.NewMemHub and the in-process natsx server; aux tests use a fake core and fake HTTP servers. The "
        "orchestrator runs the privileged and Windows-host suites later. WALL CLOCK: a run stops at 45 minutes, so "
        "COMMIT AFTER EACH NUMBERED STEP (\\\"<area>: {cid} step N ...\\\"); a stopped run is relaunched in the same "
        "worktree and continues from your last commit. Every commit carries a Trail learning (`trail note --title .. "
        "-m ..` and `git add .trail/learnings`) or a `No-Learning: <reason>` line. REWORK: when this card is "
        "relaunched or sent back, first list the learnings you saved for these files (`ls .trail/learnings`, "
        "`trail-gate lessons --repo . --base main`) and supersede every one the rework made false with `trail note "
        "--replaces <file>` (never edit a learning in place). Finish: run the accept command, write .sf/result.json "
        "(notes: exported API, the wiring call path, the entry test, measured core lines, anything left for later "
        "cards), reply.\n\n")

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


def AUXTAIL(pkgs):
    """Aux suites appended to a core accept line (no echo)."""
    return (" && cd aux && pnpm install --frozen-lockfile && " +
            " && ".join(f"pnpm --fail-if-no-match --filter {p} test" for p in pkgs) + " && cd ..")


def TESTF(*paths):
    """Fails on a clean main checkout until the card has written its own tests (the missing feature)."""
    return "".join(f"test -f {p} && " for p in paths)


def E2EVET(dirs):
    v = " ".join(f"./e2e/{d}/" for d in dirs)
    return ("cd core && gofmt -l e2e | (! grep .) && go vet " + E2ETAGS + " " + v + " && GOOS=windows go vet " +
            E2ETAGS + " " + v + " && cd ..")


NOSTUB = ('! grep -rnE "STUB\\(T1(69|7[0-9]|8[0-9])\\)" aux/packages core packaging scripts --include=*.ts '
          '--include=*.mjs --include=*.go --include=*.sh --exclude-dir=node_modules')

M = "aux/packages/mission"
MS = M + "/static"
RU = M + "/src/rules"
TRC = M + "/src/traces"
UP = M + "/src/updates"
BK = M + "/src/backup"
FL = "aux/packages/fleet"
AN = "aux/packages/aux-node"
E9 = "core/e2e/e2e009"
CMD = "core/cmd/trellisd"

CARDS: list[dict] = [
 # ================================================================ wave 14.0: shared contracts (FIRST, alone)
 dict(cid="T169", wave="14.0", core=60, pts={}, mockup=None,
  title="wave-0 contracts: tail events, fleet kinds policy.bundle and update.offer, core methods and CLI verbs as stubs, publish route stub, aux stubs, wire files, route stubs",
  wired=("core: trellisd serve (core/cmd/trellisd/main.go) builds the api server whose method table (api.go) routes "
         "the five new methods to api/tail.go; fleetd overlord.go registers policyRoutes next to stopRoutes and "
         "minion.go calls policyMinion next to minionHandlers; main.go run() dispatches backup, restore and ctl "
         "stage; doctor.go lists checkCoexist. aux: aux-node/src/main.ts -> startServices -> startMissions "
         "(missions.ts calls wireTailOverlord next to wireTrustOverlord) and startFleet (fleet.ts minion branch calls "
         "wireTailMinion next to wireTrustMinion, passing the intake pause hook)"),
  entry=("this card owns core/internal/api/tail_test.go (each new method is registered with its permissions and "
         "reaches its package through the real api server, startTestServer + sendRPC: a wrong principal gets "
         "E_FORBIDDEN, the right one never gets an unknown-method error, so the test keeps passing after the stubs "
         "are filled) and "
         f"{M}/src/tail.stubs.test.ts (every contract name is exported)"),
  body="""Read first: specs/013-fleet-safety-tail/tasks.md 'Contracts', 'HTTP shapes', 'Backup format' and 'Rule
rows' (exact); spec.md design decisions. This card makes only contracts, stubs and wiring points; the behaviour comes
in waves 1 and 2. Create NO test file whose name a later card checks for (tasks.md 'Test files owned by later
cards'). Every stub carries the comment marker STUB(T1NN) naming the card that fills it (T189 greps that none is
left); test files never contain that marker.
1. Events (schema/v1/events.json, the PayloadFields table in core/internal/events/events.go, the aux-sdk event
   union in aux/packages/aux-sdk/src/types.ts): new update_offered, update_result, backup_run, restore_done; optional
   fields note, rollback_of, golden, files on policy_published and result, error on policy_applied (tasks.md). The
   schema-vs-PayloadFields test stays green.
2. Fleet kinds policy.bundle (O2M, origin C, privileged: core-only) and update.offer (O2M, origin X, scope work) in
   schema/v1/fleet/kinds.json, schema/v1/fleet/payloads/{policy.bundle,update.offer}.json, the embedded copies under
   core/internal/fleet/schema/ and the known/privileged kind tables in core/internal/envelope/envelope.go. Kinds
   conformance tests stay green.
3. Core API (schema/v1/core-api.json and the method table in core/internal/api/api.go, permissions from tasks.md):
   policy.check, policy.versions, release.apply, backup.run, backup.status, each handled in core/internal/api/tail.go
   by one call into its package: policy.Check / policy.Versions (core/internal/policy/check.go, stubs; also the REAL
   helper policy.BundleHash(bundle), the sha256 formula main.go uses today, which main.go now calls),
   release.Apply (core/internal/release/apply.go, stub), backup.Run / backup.Status (core/internal/backup/backup.go,
   stub). core/internal/backup/format.go holds the final Manifest types of tasks.md 'Backup format' (not a stub).
   The api server config gains what the handlers need (state dir, release manager, blob store, owner keys, a
   Restart func that main.go wires to a clean serve exit so trellis-boot restarts it); main.go fills them.
   core/internal/policy/current.go: stub ResolveDir(stateDir, packagedDir) that returns packagedDir; main.go calls it
   before LoadBundleFromDir.
4. fleetd: core/internal/fleetd/policy_push.go `func (r *Runtime) policyRoutes(mux)` registering POST
   /canvas/policy/publish (503 stub), called from overlord.go next to r.stopRoutes(mux); policy_apply.go `func (r
   *Runtime) policyMinion()` registering an OnKind("policy.bundle") no-op, called from minion.go next to
   r.minionHandlers().
5. CLI (core/cmd/trellisd/main.go): `trellisd backup init-key|run|verify` -> runBackup in backup.go (stub),
   `trellisd restore` -> runRestore in restore.go (stub), `trellisd ctl stage` -> runCtlStage in ctl_stage.go (stub);
   usage text lines. doctor.go appends checkCoexist (doctor_coexist.go, stub returning a skipped check).
6. Aux mission stubs with the final signatures from tasks.md: src/rules/{model,compile,drafts,api,diff}.ts,
   src/traces/{spans,metrics,otlp,api}.ts, src/updates/{rollout,api}.ts, src/backup/{schedule,api}.ts, each dir with an
   index.ts, re-exported by the mission index; aux/packages/fleet/src/minion/update.ts (createUpdater stub) exported
   from the fleet index. web/routes.ts needs no change: the tail routes are answered by handlers the overlord wire
   file adds to the missions http() chain (T182; until then they are simply not mounted).
7. aux-node: src/wire_tail_overlord.ts `wireTailOverlord({port, append, router, ledger, fleetStatus, config,
   onError}): Disposer` and src/wire_tail_minion.ts `wireTailMinion({port, intake, config, onError}): Disposer`, both
   no-ops, called once each from missions.ts (overlord, next to wireTrustOverlord) and fleet.ts (minion branch, next
   to wireTrustMinion; `intake` = a {pause(), resume(), running()} handle over the minion intake in fleet.ts).
   src/config.ts parses [backup] (target, schedule default "daily 03:00", keep default 7), [updates] (dir, drain_s
   default 600) and [telemetry] (otlp_endpoint default "", keep_h default 24) into typed settings.
8. schema/v1/aux-api.json: the tail routes of tasks.md 'HTTP shapes' (implemented false); scripts/api_compat.py
   passes.
9. Static mount points in aux/packages/mission/static: rules-tab.mjs, updates.mjs (renderUpdates no-op),
   backup-card.mjs (renderBackupCard no-op), each a stub naming its card, imported by ops.mjs; tabs-machines.mjs gets
   two empty slots (#updates-slot above the machine list, #backup-slot under it) and calls the two no-ops.
Tests: the existing conformance, kinds, events, api, api_compat and aux suites stay green; the two ENTRY TEST files.
""",
  owns=("schema/v1/events.json, core/internal/events/events.go, aux/packages/aux-sdk/src/types.ts, schema/v1/fleet/kinds.json, "
        "schema/v1/fleet/payloads/policy.bundle.json, schema/v1/fleet/payloads/update.offer.json, core/internal/fleet/schema/kinds.json, "
        "core/internal/fleet/schema/payloads/policy.bundle.json, core/internal/fleet/schema/payloads/update.offer.json, "
        "core/internal/envelope/envelope.go, schema/v1/core-api.json, core/internal/api/api.go, core/internal/api/tail.go, "
        "core/internal/api/tail_test.go, core/internal/policy/check.go, core/internal/policy/current.go, "
        "core/internal/backup/format.go, core/internal/backup/backup.go, core/internal/backup/restore.go, core/internal/release/apply.go, "
        "core/internal/fleetd/policy_push.go, core/internal/fleetd/policy_apply.go, core/internal/fleetd/overlord.go, "
        f"core/internal/fleetd/minion.go, {CMD}/main.go, {CMD}/backup.go, {CMD}/restore.go, {CMD}/ctl_stage.go, {CMD}/doctor.go, "
        f"{CMD}/doctor_coexist.go, schema/v1/aux-api.json, {RU}/index.ts, {RU}/model.ts, {RU}/compile.ts, {RU}/drafts.ts, {RU}/api.ts, "
        f"{RU}/diff.ts, {TRC}/index.ts, {TRC}/spans.ts, {TRC}/metrics.ts, {TRC}/otlp.ts, {TRC}/api.ts, {UP}/index.ts, {UP}/rollout.ts, "
        f"{UP}/api.ts, {BK}/index.ts, {BK}/schedule.ts, {BK}/api.ts, {M}/src/index.ts, {M}/src/tail.stubs.test.ts, "
        f"{FL}/src/minion/update.ts, {FL}/src/index.ts, {AN}/src/wire_tail_overlord.ts, {AN}/src/wire_tail_minion.ts, "
        f"{AN}/src/missions.ts, {AN}/src/fleet.ts, {AN}/src/main.ts, {AN}/src/wire_services.ts, {AN}/src/config.ts, "
        f"{MS}/rules-tab.mjs, {MS}/updates.mjs, {MS}/backup-card.mjs, {MS}/ops.mjs, {MS}/tabs-machines.mjs"),
  accept=GOACC(["./internal/fleet/...", "./internal/envelope/...", "./internal/events/...", "./internal/api/...",
                "./internal/policy/...", "./internal/fleetd/...", "./cmd/trellisd/..."],
               pre=TESTF("schema/v1/fleet/payloads/policy.bundle.json", "core/internal/api/tail_test.go",
                         M + "/src/tail.stubs.test.ts"),
               tail=" && python3 scripts/api_compat.py" + AUXTAIL(["@trellis/mission", "@trellis/fleet", "@trellis/aux-node"]))),

 # ================================================================ wave 14.1: parallel, disjoint files
 dict(cid="T170", wave="14.1", core=120, pts={"E10-S03": 2}, mockup=None,
  title="policy check and version store: compile a draft bundle, run the golden cases and name every flipped case, keep every published version",
  wired=("policy.Check and policy.Versions are called by core/internal/api/tail.go (method table in api.go, T169), "
         "served by trellisd serve (core/cmd/trellisd/main.go); the aux rules API reaches them through the aux core "
         "client (T172, wired by T182 from aux-node/src/main.ts -> startMissions); T179's publish route calls Check "
         "and the Store in fleetd"),
  entry=("this card owns core/internal/policy/check_test.go (unit) and core/internal/api/policy_check_test.go: "
         "policy.check and policy.versions over the real api server (startTestServer + sendRPC, as api_test.go)"),
  body="""Read first: spec 013 design decisions 2 and 3; docs/spec/01-prd.md E10-S03; docs/spec/03-architecture.md
section 6.8 (edit, compile, dry-run, publish, sign, push, verify, swap); core/internal/policy/policy.go
(LoadBundleFromDir, compileSchema, compilePolicySet, NewEngine, Swap, Decide); policy_test.go TestGoldenCases (the
golden loop, 72 cases in policy/golden/*.json); tasks.md 'Contracts' (policy.check, policy.versions, version store).
1. core/internal/policy/golden.go: `LoadGolden(dir) ([]GoldenCase, error)` and `RunGolden(eng, cases) GoldenResult
   {passed, total, flipped: [{name, expected, got}]}`: the loop of TestGoldenCases as package code; TestGoldenCases
   now calls RunGolden (no behaviour change, still at least 20 cases).
2. check.go (replace the stub; keep BundleHash): `Check(req, packagedDir) CheckResult`: compile the request's schema
   (default: the packaged schema) and policies with the existing compile functions; on a compile error return
   ok false with {file, line?, msg}; else build an engine and run the golden cases of the request plus the packaged
   set (policy/golden): any flipped case makes ok false and is listed. Pure, no ledger.
3. versions.go: `OpenStore(stateDir)`: versions under <state>/policy/versions/<n>/ (schema.cedarschema,
   policies.cedar, golden/, meta.json {version, hash, parent, by, at, note?, rollback_of?}, bundle.sig.json when signed),
   a `current` file naming the active version; Save (version = highest + 1, only up; the packaged bundle is version
   0), List, Get(v) (files), Current, SetCurrent. `Versions(store, req)` answers policy.versions (tasks.md).
Tests: a draft that forbids an agent workspace write flips the matching golden case and Check names it; a compile
error is reported with its file; a clean draft passes; Save/List/Get/Current round trip and versions only go up;
the api test above.
""",
  owns=("core/internal/policy/golden.go, core/internal/policy/check.go, core/internal/policy/check_test.go, "
        "core/internal/policy/versions.go, core/internal/policy/versions_test.go, core/internal/policy/policy_test.go, "
        "core/internal/api/policy_check_test.go"),
  accept=GOACC(["./internal/policy/...", "./internal/api/..."],
               pre=TESTF("core/internal/policy/check_test.go", "core/internal/policy/versions_test.go",
                         "core/internal/api/policy_check_test.go"))),

 dict(cid="T171", wave="14.1", core=0, pts={"E10-S02": 3}, mockup=None,
  title="rules model and compiler: structured rule rows (paths, binaries, network endpoints, packages, operations, scopes) to Cedar, plain words, drafts that are not live",
  wired=("pure modules in mission/src/rules/{model,compile,drafts}.ts, used by rules/api.ts (T172), which T182 routes "
         "from aux-node/src/wire_tail_overlord.ts (called from missions.ts; chain main.ts -> startServices -> "
         "startMissions)"),
  entry="driven from the real entry by T182's aux-node/src/wire_tail_overlord.test.ts (PUT draft, POST check through startMissions)",
  body="""Read first: spec 013 design decision 2 and scenario 1; docs/spec/01-prd.md E10-S02 (form covers paths,
binaries, network endpoints, packages, operation types and scopes; draft not live until published; plain text, rule
id in a tooltip); policy/schema.cedarschema (actions fs.read, fs.write, fs.delete, exec.run, net.request,
os.escalate, secret.use, secret.read, app.act; Resource attributes path, path_lc, host, host_class, in_workspace,
argv, scheme, class, origin, kind; context risk, workspace_root); policy/default.cedar (the @id style);
tasks.md 'Rule rows'.
1. rules/model.ts (replace the stub): the RuleRow type of tasks.md and `describe(row)`: one plain sentence
   ("Agents may write files under /srv/data", "No agent may reach *.example.test").
2. rules/compile.ts: `compile({rows, raw}) -> {cedar, errors}`: each row becomes ONE `@id("rule-<id>")` permit or
   forbid statement with the conditions of its kind: path (fs.* with a path prefix, case-insensitive through
   path_lc), binary (exec.run with an argv prefix), endpoint (net.request with a host or *.host wildcard and an
   optional port), package (exec.run whose argv starts with the manager's install verb and names the package, e.g.
   `pip install <name>`; managers are data in the row), operation (any listed action, e.g. os.escalate or
   app.act with a class), scope (principal: any agent, a named agent, a plugin; optional risk at most N). The raw
   tab text is appended verbatim after the generated statements. `parse(cedar)` reads back the statements compile
   wrote (round trip) and returns the rest as raw text.
3. rules/drafts.ts: `createDrafts({dir, now})` with get() and save({rows, raw, note, by}) in <aux state>/rules/
   draft.json; a saved draft is never sent anywhere (not live until published, T179).
Tests: every kind compiles to the expected Cedar text (golden strings); round trip compile -> parse -> compile is
stable; raw text kept verbatim; describe() for each kind; a draft saves and loads; no app, host or origin hard-coded
in the modules (grep test for "http" and ".com" in the source files).
""",
  owns=f"{RU}/model.ts, {RU}/compile.ts, {RU}/drafts.ts, {RU}/compile.test.ts, {RU}/drafts.test.ts",
  accept=AUXACC(["@trellis/mission"], pre=TESTF(RU + "/compile.test.ts", RU + "/drafts.test.ts"))),

 dict(cid="T172", wave="14.1", core=0, pts={"E10-S02": 1, "E10-S04": 1}, mockup=None,
  title="rules API and diff: draft, check, versions, per-node applied version, line diff between versions for rollback",
  wired=("handleRules in mission/src/rules/api.ts is added to the missions http() chain by T182 in "
         "aux-node/src/wire_tail_overlord.ts (called from missions.ts; main.ts -> startServices -> startMissions) "
         "with the overlord core client's policy.check, policy.versions and ledger.query"),
  entry="driven from the real entry by T182's aux-node/src/wire_tail_overlord.test.ts (GET /mission/api/rules through startMissions)",
  body="""Read first: spec 013 design decisions 2 and 3 and scenarios 1 and 2; docs/spec/01-prd.md E10-S03 (dashboard
shows nodes not yet on the latest version) and E10-S04; tasks.md 'HTTP shapes' (rules) and 'Contracts'
(policy.check, policy.versions, policy_applied); aux/packages/mission/src/ops/machines.ts (how fleet.status nodes are
read) and trust/audit.ts (ledger.query paging over replicated minion events).
1. rules/api.ts (replace the stub) `handleRules(deps, req, res)` with deps {call (core client), drafts, compile,
   parse, queryLedger, fleetStatus, now}: GET /mission/api/rules (current version from policy.versions, the draft,
   versions, and per node the newest policy_applied {version, hash, result, at} from the ledger, replicated minion
   events included, joined with fleet.status nodes: a node with no event or an older hash is "not on latest");
   PUT /mission/api/rules/draft; POST /mission/api/rules/check (compile the draft, then policy.check; returns the
   compile errors or the core answer with flipped cases); GET /mission/api/rules/versions/<v> (files);
   GET /mission/api/rules/diff?from=&to= (from rules/diff.ts). The owner login for `by` comes from the proxied
   request as in chat/api.ts. Publish is NOT here: the browser posts the core route (tasks.md).
2. rules/diff.ts `diffLines(a, b) -> [{op: "+"|"-"|" ", text}]` (LCS over lines; files compared in a fixed order).
Tests with a fake core: GET joins nodes with applied events (one on latest, one behind, one never); check returns
flipped cases from the fake policy.check; draft PUT then GET; diff of two versions; versions/<v> passes files through.
""",
  owns=f"{RU}/api.ts, {RU}/diff.ts, {RU}/api.test.ts, {RU}/diff.test.ts",
  accept=AUXACC(["@trellis/mission"], pre=TESTF(RU + "/api.test.ts", RU + "/diff.test.ts"))),

 dict(cid="T173", wave="14.1", core=0, pts={"E18-S01": 3, "E18-S07": 1}, mockup=None,
  title="traces and metrics from the replicated ledger: OpenTelemetry GenAI spans with ids not content, per-node metrics, gap fill after reconnect, OTLP JSON export",
  wired=("createSpans is fed from the overlord ledger cursor and its routes are added to the missions http() chain "
         "by T182 in aux-node/src/wire_tail_overlord.ts (called from missions.ts; main.ts -> startServices -> "
         "startMissions); minion events reach that ledger by the core replicator (fleetd/replicate.go)"),
  entry="driven from the real entry by T182's aux-node/src/wire_tail_overlord.test.ts (a replicated usage event becomes a span on GET /mission/api/traces)",
  body="""Read first: spec 013 design decision 4 and scenario 3; docs/spec/01-prd.md E18-S01 and E18-S07; the ledger
event kinds and payloads in schema/v1/events.json: usage {provider, model, input, output, ...}, tool_call
{tool_call_id, tool}, tool_result {tool_call_id, ok, duration_ms}, compaction {tokens_before, tokens_after},
release.* events; the envelope fields node_id, event_id, seq, ts, turn_id, session_id, agent_id, imported;
core/internal/fleetd/replicate.go (a minion pushes every event after the acked seq, so events made while the
overlord is away arrive later, in order); aux/packages/mission/src/ops/machines.ts (fleet.status nodes with
info.core_version, info.aux_version, outbox_depth).
1. traces/spans.ts (replace the stub) `createSpans({versionsOf, keepH, now})`: `project(ev)` builds spans with the
   OpenTelemetry GenAI semantic convention (pin the version you implement in SEMCONV_VERSION and name it in
   docs/traces.md): a turn span per turn_id (invoke_agent), a chat span per usage event (gen_ai.operation.name chat,
   gen_ai.provider.name, gen_ai.request.model, gen_ai.usage.input_tokens, gen_ai.usage.output_tokens), an
   execute_tool span per tool_call -> tool_result (gen_ai.tool.name, gen_ai.tool.call.id, duration from
   duration_ms, status from ok), a compaction span, a release span per release.* event, a retrieval span when the
   ledger has a retrieval event (find it with trail ask "memory recall event"; if none, skip and say so in the doc).
   Every span carries trellis.node.id, trellis.core.version, trellis.aux.version (versionsOf(node), from
   fleet.status) and trellis.ledger.event_id and seq; trace id from session_id, span ids from event ids. NO
   prompt, argument, result or message text in any attribute, ever.
2. Gap fill (E18-S07): events arrive late and out of order after a minion reconnects; the projection places them
   by their own ts and turn, so the gap fills; spans are kept keepH hours (default 24) in memory, the oldest dropped
   first with a `dropped` counter; the replicated ledger on the minion is the on-disk buffer (nothing to add on the
   minion).
3. traces/metrics.ts `metrics()` per node: turns, model calls, input and output tokens, tool calls, tool errors,
   compactions, p50 tool ms, lag_events (fleet.status outbox_depth), dropped.
4. traces/otlp.ts `toOtlpJson(spans)`: an OTLP/JSON ExportTraceServiceRequest (resource attributes service.name
   trellis, trellis.node.id); `createPusher({endpoint, post, every_s: 30})` posts new spans to <endpoint>/v1/traces
   only when [telemetry] otlp_endpoint is set.
5. traces/api.ts `handleTraces(deps, req, res)`: GET /mission/api/traces, /mission/api/traces/otlp,
   /mission/api/metrics (tasks.md 'HTTP shapes'). docs/traces.md: what is traced, the pinned convention, no content,
   how to point a collector at it.
Tests: a usage and a tool_call/tool_result pair make chat and execute_tool spans with the ids and versions; a source
event with secret text in its payload yields spans whose JSON does not contain it; late events fill a gap; keepH
drop counts; OTLP JSON shape; pusher posts only when an endpoint is set; metrics per node.
""",
  owns=(f"{TRC}/spans.ts, {TRC}/metrics.ts, {TRC}/otlp.ts, {TRC}/api.ts, {TRC}/spans.test.ts, {TRC}/otlp.test.ts, "
        f"{TRC}/api.test.ts, docs/traces.md"),
  accept=AUXACC(["@trellis/mission"], pre=TESTF(TRC + "/spans.test.ts", TRC + "/otlp.test.ts", TRC + "/api.test.ts",
                                                "docs/traces.md"))),

 dict(cid="T174", wave="14.1", core=200, pts={"E23-S01": 3}, mockup=None,
  title="overlord backup: ledger, registry, blobs, policy versions and aux config, realm key encrypted to an owner key, integrity checked after each run",
  wired=("backup.Run and backup.Status are called by core/internal/api/tail.go (backup.run, backup.status; method "
         "table api.go, T169) in trellisd serve, and by `trellisd backup run|verify|init-key` (core/cmd/trellisd/"
         "main.go -> runBackup); the daily schedule is the overlord aux (T185, wired by T182 from aux-node/src/main.ts)"),
  entry=f"this card owns {CMD}/backup_test.go (runs `run([\"backup\", ...])` through main.go's real dispatch on a temp state dir) and core/internal/api/backup_rpc_test.go (backup.run over the real api server)",
  body="""Read first: spec 013 design decision 5 and scenario 4; docs/spec/01-prd.md E23-S01; tasks.md 'Backup
format' and 'Contracts' (backup.run, backup.status, backup_run); core/internal/realm/identity.go (realm.key and the
realm id and epoch files in the state dir), core/internal/registry/registry.go (registry.db), core/internal/ledger
(ledger.db), core/internal/blob (blob store dir), core/internal/policy/versions.go (T170, the versions dir; copy the
directory, do not import its code). Facts that keep this small: the work queue, the missions and fleet memory are
ledger projections (aux/packages/fleet/src/queue/store.ts derived tables are replayed by rebuild), so the ledger is
their backup; aux databases are not copied (the restore deletes them and aux rebuilds).
1. core/internal/backup/crypt.go: owner key pair X25519 (crypto/ecdh); `Seal(pub, plaintext)` = ephemeral X25519,
   HKDF-SHA256 (crypto/hkdf), AES-256-GCM; `Open(priv, sealed)`. Stdlib only.
2. backup.go (replace the stub) `Run(cfg, req) (Result, error)`: target = req.target, else [backup] target from
   <state parent>/backup.json, else <state parent>/backup (owner 25 Nov: the trellis/backup subfolder on the main machine; on Windows %ProgramData%\\Trellis\\backup); writes trellis-backup-<UTC stamp>/ per tasks.md: ledger.db
   and registry.db through sqlite `VACUUM INTO` (modernc.org/sqlite is in go.mod), the blob dir, policy versions,
   the realm id and epoch files (not the key), the aux config dir (aux toml and the agents' skills dirs: find the
   paths with trail ask "aux config dir"), and core/realm.key.enc sealed to <state>/backup/owner.pub. Without an
   owner key Run fails with the plain message "no owner backup key: run trellisd backup init-key --out <file> and
   keep that file off this machine". manifest.json lists every file with sha256 and size.
3. Integrity after every run: re-hash every file against the manifest and run PRAGMA integrity_check on the copied
   databases; Result.integrity ok | failed. Keep the newest N backups (req.keep, default 7), delete older ones.
   Append ONE backup_run event (tasks.md). `Status()` = the last backup_run, the target, the owner key fingerprint.
4. core/cmd/trellisd/backup.go (replace the stub): `backup init-key --out <file>` (writes the private key file, mode
   0600, refuses when owner.pub exists unless --force; prints the fingerprint), `backup run [--target dir]` (calls
   backup.run on the admin endpoint when serve runs, else runs in-process like ctl does), `backup verify <dir>`.
Tests: run on a temp state with a small ledger and registry: manifest hashes match, databases open and pass
integrity_check, realm.key.enc opens with the private key and equals realm.key; no owner key -> the plain error;
keep prunes; a flipped byte makes verify fail; the CLI and api entry tests above.
""",
  owns=("core/internal/backup/backup.go, core/internal/backup/crypt.go, core/internal/backup/backup_test.go, "
        f"core/internal/backup/crypt_test.go, core/internal/api/backup_rpc_test.go, {CMD}/backup.go, {CMD}/backup_test.go"),
  accept=GOACC(["./internal/backup/...", "./internal/api/...", "./cmd/trellisd/..."],
               pre=TESTF("core/internal/backup/backup_test.go", "core/internal/backup/crypt_test.go",
                         CMD + "/backup_test.go", "core/internal/api/backup_rpc_test.go"))),

 dict(cid="T175", wave="14.1", core=100, pts={"E25-S01": 1}, mockup=None,
  title="release.apply: the core installs only owner-signed artifacts the overlord delivered, aux through the A/B slots, core through trellisd.next and a restart",
  wired=("release.Apply is called by core/internal/api/tail.go (release.apply, method table api.go, T169) in trellisd "
         "serve (core/cmd/trellisd/main.go wires Restart); the minion aux calls it after the drain (T176, wired by T183 "
         "from aux-node/src/main.ts -> startServices -> startFleet); trellis-boot swaps trellisd.next on the restart "
         "(core/internal/boot/boot.go maybeSwapNext)"),
  entry="this card owns core/internal/api/release_apply_test.go: release.apply over the real api server with a signed and an unsigned artifact",
  body="""Read first: spec 013 design decision 6 and scenario 5; docs/spec/01-prd.md E25-S01 (core refuses an update
without the owner signature; staged through the overlord with drain before restart); core/internal/release/release.go
(Manager.Stage verifies the owner signature, only-up version, probation, LKG rollback; Activate), version.go
(CompareVersions); core/internal/boot/boot.go maybeSwapNext (trellis-boot verifies trellisd.next.sig.json with the
owner keys, keeps trellisd.lkg); core/internal/envelope VerifyArtifact; tasks.md 'Contracts' (release.apply,
update.offer targets).
1. core/internal/release/apply.go (replace the stub) `Apply(cfg, req) (ApplyResult, error)`: each target names a
   blob ref and a sig blob ref (delivered by fleet.send_object before the offer; read with the blob store).
   kind aux: the object is a tar of the bundle dir (archive/tar); untar into a temp dir, Manager.Stage(dir, sig),
   then Activate (probation and rollback as today). kind core: VerifyArtifact against the owner keys, kind core, name
   trellisd-<GOOS>-<GOARCH>, version newer than the running core (CompareVersions); write <bin dir>/trellisd.next
   and trellisd.next.sig.json atomically; result restart true. Anything unsigned, wrong kind, wrong platform or not
   newer is refused with E_BAD_SIGNATURE / E_BAD_REQUEST and nothing is written.
2. The tail.go handler (T169) replies first, then calls cfg.Restart when restart is true; trellis-boot swaps and
   keeps the old core as LKG (built).
Tests: a signed aux tar stages and activates (temp release root, test key as release_test.go does); a signed core
artifact writes trellisd.next and its sig and asks for a restart; unsigned, other platform and older versions are
refused with nothing written; the api test above.
""",
  owns="core/internal/release/apply.go, core/internal/release/apply_test.go, core/internal/api/release_apply_test.go",
  accept=GOACC(["./internal/release/...", "./internal/api/..."],
               pre=TESTF("core/internal/release/apply_test.go", "core/internal/api/release_apply_test.go"))),

 dict(cid="T176", wave="14.1", core=0, pts={"E25-S01": 1}, mockup=None,
  title="update rollout and minion drain: the overlord offers a signed release node by node, each minion drains its tasks, applies and reports",
  wired=("createRollout and handleUpdates are installed by T182 in aux-node/src/wire_tail_overlord.ts (missions.ts "
         "startMissions); createUpdater is installed by T183 in aux-node/src/wire_tail_minion.ts (fleet.ts startFleet "
         "minion branch, with the intake pause hook); chain main.ts -> startServices"),
  entry="driven from the real entry by T183's aux-node/src/wire_tail_minion.test.ts (update.offer -> drain -> release.apply through startFleet) and T182's wire test (POST rollout)",
  body="""Read first: spec 013 design decision 6 and scenario 5; docs/spec/01-prd.md E25-S01 and E25-S03;
tasks.md 'Contracts' (update.offer, update_offered, update_result, release.apply) and 'HTTP shapes' (updates);
scripts/release.sh header (dist layout: VERSION, <os>-<arch>/trellisd[.exe] + .sig.json, and the aux bundle T178
adds: aux-<os>-<arch>.tar + .sig.json); aux/packages/fleet/src/minion/intake.ts (claim, run, the at-most-one-task
queue) and runner; core methods blob.put, fleet.send_object, fleet.send, fleet.status.
1. updates/rollout.ts (replace the stub) `createRollout({call, append, releasesDir, now})`: `releases()` lists the
   release dirs under [updates] dir (default <root>/releases), each {version, targets: [{name, kind, os, arch}]};
   `rollout({version, nodes?, by})`: for each target node (default every online node), one at a time and the overlord
   itself last: pick the artifacts for its os and arch from fleet.status, blob.put each artifact and its sig,
   fleet.send_object them to the node, fleet.send update.offer, append update_offered, then wait for that node's
   update_result done or failed (replicated; timeout 15 min) before the next node; stop at the first failure.
   A node with no aux yet gets the aux bundle (this is also how aux first reaches a node after an install).
   `status()` per node: version on target or not (core and aux), last phase, error.
2. updates/api.ts `handleUpdates(deps, req, res)`: GET /mission/api/updates, POST /mission/api/updates/rollout (one
   click, no confirm step).
3. fleet/src/minion/update.ts (replace the stub) `createUpdater({call, append, intake, drainS, stateFile, now})`:
   `onOffer(offer)`: append update_result draining, intake.pause() (stop claiming new tasks), wait until
   intake.running() is 0 or drainS passes (then cancel the running task the way task.cancel does), append applying,
   call release.apply with the offer's targets, append done (aux-only) or remember the pending offer in stateFile
   (core: the core restarts); on the next start `resume()` appends done when the running versions match, failed
   otherwise, and calls intake.resume(). Errors append failed with the reason and resume intake.
4. fleet/src/minion/intake.ts: the pause(), resume(), running() hooks used above (no other behaviour change).
Tests with fake core and clock: rollout goes node by node, overlord last, stops at a failure; artifact pick per
os/arch; a node without aux gets the aux bundle; updater drains (pause, waits, cancels at drainS), applies, reports
done; core restart path resumes from stateFile; intake pause stops new claims and resume restarts them.
""",
  owns=(f"{UP}/rollout.ts, {UP}/api.ts, {UP}/rollout.test.ts, {UP}/api.test.ts, {FL}/src/minion/update.ts, "
        f"{FL}/src/minion/update.test.ts, {FL}/src/minion/intake.ts, {FL}/src/minion/runner.test.ts"),
  accept=AUXACC(["@trellis/mission", "@trellis/fleet"], pre=TESTF(UP + "/rollout.test.ts", FL + "/src/minion/update.test.ts"))),

 dict(cid="T177", wave="14.1", core=60, pts={"E34-S01": 2}, mockup=None,
  title="coexistence check: trellisd doctor checks the owner's other services stay green and every Trellis identifier carries the trellis prefix",
  wired=("checkCoexist is listed by core/cmd/trellisd/doctor.go (T169), reached by `trellisd doctor` through main.go "
         "run(); the install lines already end by printing the doctor result"),
  entry=f"this card owns {CMD}/doctor_coexist_test.go (runs `run([\"doctor\", ...])` through main.go's real dispatch with a temp coexist.json and a loopback neighbour)",
  body="""Read first: spec 013 design decision 8 and scenario 6; docs/spec/01-prd.md E34-S01 (install beside the owner's
other services leaves their health checks green; all Trellis identifiers prefixed trellis) and section 6 decision Q7
(run beside first, import later); core/cmd/trellisd/doctor.go and doctor_checks.go (doctorCheck, fix lines, the
checkDeps injection); facts already true (do not re-check them by hand, assert them): the core listens only on its
own tsnet node (:4443, :4222; core/internal/fleetd/fleetd.go) and on a unix socket or named pipe, the tsnet hostnames
are trellis-overlord-<host> / trellis-m-<host> (fleetd.Hostname), agent OS users are trellis-a-<name>
(accounts.OSUserPrefix), the service is trellis-boot.service / TrellisBoot, paths are /opt/trellis, /var/lib/trellis,
/etc/trellis, C:\\Program Files\\Trellis, C:\\ProgramData\\Trellis, tags are tag:trellis-*.
1. doctor_coexist.go (replace the stub) `checkCoexist(deps)`: reads coexist.json next to core.toml (/etc/trellis/
   coexist.json, C:\\ProgramData\\Trellis\\coexist.json; tasks.md 'Contracts' shape: neighbours [{name, health_url?,
   unit?, user_unit?, port?}]); for each neighbour: health_url answers 2xx within 3 s, unit is active (Linux
   `systemctl is-active`, `systemctl --user` when user_unit; Windows the service state through the existing
   deps), port is still bound by a non-Trellis process. Then the identifier audit: the unit/service names, OS users,
   dirs, tsnet hostnames and socket or pipe paths Trellis created all start with trellis / Trellis; any other one is
   a failure with a fix line. No coexist.json = the check passes with "no neighbours listed" (nothing is assumed).
2. scripts/test_coexist.py: a structural test that every unit, service, user prefix, dir and tag name in packaging/
   and core/ (grep the known definitions above) starts with trellis.
3. docs/coexist.md (plain words for the owner): Trellis runs beside your other services; list them in coexist.json
   (a made-up example with example.test names); `trellisd doctor` checks them after an install; importing other
   agents' skills and memory comes later (PRD E34-S02, release 2).
Tests: a loopback neighbour that answers passes, a stopped one fails with its name; a non-prefixed identifier fails;
no coexist.json passes; the entry test above. No neighbour name appears in the Go code (grep test).
""",
  owns=f"{CMD}/doctor_coexist.go, {CMD}/doctor_coexist_test.go, scripts/test_coexist.py, docs/coexist.md",
  accept=GOACC(["./cmd/trellisd/..."], pre=TESTF(CMD + "/doctor_coexist_test.go", "scripts/test_coexist.py", "docs/coexist.md"),
               tail=" && python3 scripts/test_coexist.py")),

 dict(cid="T178", wave="14.1", core=40, pts={"AUX-PKG": 3}, mockup=None,
  title="signed aux bundle in the release, staged by both install lines: a fresh node gets aux and its Node runtime without a hand step",
  wired=("scripts/release.sh writes aux-<os>-<arch>.tar + .sig.json into the dist; packaging/get/install.sh and "
         "install.ps1 call `trellisd ctl stage <tar> <sig>` (core/cmd/trellisd/main.go -> runCtlStage -> the admin "
         "release.stage path, release.Manager.Stage + Activate); trellisd serve then launches aux from the active "
         "slot, which runs aux-node/src/main.ts"),
  entry=f"this card owns {CMD}/ctl_stage_test.go (runs `run([\"ctl\", \"stage\", ...])` through main.go's real dispatch on a temp release root) and scripts/test_release.py, scripts/test_install.py cases for the aux bundle",
  body="""Read first: spec 013 plan.md 'Found while mapping' (the install lines install the core only: packaging/
linux/build-deb.sh ships trellisd, trellis-boot, policy and the unit; install.sh and install.ps1 never stage aux;
every e2e runner stages aux by hand, e.g. scripts/e2e009-win.sh tars aux and runs pnpm install on the host and
core/e2e/e2e009/rig_test.go calls release.Manager.Stage); scripts/release.sh (targets, signing with
aux/scripts/sign-artifact.mts, SHA256SUMS, Authenticode for windows exes, TRELLIS_RELEASE_CACHE for pinned
downloads); packaging/platform-pack.json (pinned downloads with sha256); core/e2e/e2e009/rig_test.go
stageAuxBundle009 (what an aux bundle dir holds: manifest.json, the aux packages without dev dependencies, the
node executable) and core/internal/release/release.go (Stage reads manifest.json, verifies kind aux).
1. scripts/release.sh: per target os/arch build the aux bundle dir like stageAuxBundle009 (pnpm deploy or a copy of
   the built packages without node_modules dev deps; the Node runtime from TRELLIS_RELEASE_CACHE named by new
   platform-pack.json entries node_linux64, node_linux_arm64, node_win64 with version and sha256; the orchestrator
   fills the real sha256 values, a card never downloads), write manifest.json, sign the manifest with kind aux, tar
   it as aux-<os>-<arch>.tar, add both to SHA256SUMS. --no-aux skips it. A missing runtime in the cache fails with a
   plain message naming the file.
2. core/cmd/trellisd/ctl_stage.go (replace the stub) `trellisd ctl stage <tar> <sig.json> [--activate]`: untar into
   a temp dir and call Manager.Stage then Activate (as runCtlRelease builds the manager); prints the status JSON.
3. packaging/get/install.sh and install.ps1: after the core is installed and running, fetch aux-<os>-<arch>.tar
   and its sig from the get URL (checked against the pinned SHA256SUMS like the other files) and run
   `trellisd ctl stage`; a missing aux bundle prints one line and continues (core-only install still works).
4. Tests: scripts/test_release.py gains a case with a fake runtime in a temp cache (bundle tar, sig, SHA256SUMS line;
   --no-aux); scripts/test_install.py gains structural checks that both installers stage the aux bundle after the
   core and check its sum; the ctl stage entry test with a test key.
""",
  owns=(f"scripts/release.sh, scripts/test_release.py, packaging/platform-pack.json, packaging/get/install.sh, "
        f"packaging/get/install.ps1, scripts/test_install.py, {CMD}/ctl_stage.go, {CMD}/ctl_stage_test.go"),
  accept=GOACC(["./cmd/trellisd/..."], pre=TESTF(CMD + "/ctl_stage_test.go"),
               tail=" && python3 scripts/test_release.py && python3 scripts/test_install.py && python3 scripts/test_install_service.py")),

 # ================================================================ wave 14.2: core wiring, restore, Windows overlord, the pages
 dict(cid="T179", wave="14.2", core=200, pts={"E10-S03": 2}, mockup=None,
  title="policy publish and apply: the owner publishes from the overlord front door, the core checks, signs, versions and pushes; every node verifies, swaps and acks the bundle hash",
  wired=("fleetd: POST /canvas/policy/publish in core/internal/fleetd/policy_push.go (registered by overlord.go "
         "policyRoutes, T169) on the overlord front door that trellisd serve starts (core/cmd/trellisd/main.go -> "
         "fleetd); the minion handler OnKind(policy.bundle) in policy_apply.go (minion.go policyMinion); main.go loads "
         "the persisted current version through policy.ResolveDir (core/internal/policy/current.go)"),
  entry=("this card owns core/internal/fleetd/policy_push_test.go: an overlord and a minion Runtime on "
         "fleet.NewMemHub/tailnet.FakeNet as the fleetd tests do, POST /canvas/policy/publish as the owner, the "
         "minion's engine decides with the new rule and its policy_applied carries the hash"),
  body="""Read first: spec 013 design decisions 2 and 3 and scenarios 1 and 2; docs/spec/03-architecture.md section 6.8
and principle 10 (publish is a core endpoint); docs/spec/01-prd.md E10-S03 and E10-S04; core/internal/fleetd/canvas.go
(approve: owner WhoIs at the front door, `human:<login>`), frontdoor_stop.go (route pattern), objects.go (SendObject
to a node), scopes_minion.go (OnKind handlers on the minion); core/internal/policy/{check,versions,policy}.go (T170
Check and Store; Engine.Swap today has no caller besides NewEngine); core/internal/realm (the realm key signs;
envelope artifact signatures); tasks.md 'Contracts' (policy.bundle, policy_published, policy_applied) and 'HTTP
shapes' (publish).
1. policy_push.go (replace the stub): POST /canvas/policy/publish {policies, schema?, golden?, note?, rollback_of?}
   from the owner login only: policy.Check (409 with the flipped cases, 400 with compile errors); else Store.Save as
   the next version (rollback_of = the old version whose files the owner republishes: versions only go up),
   sign the JCS bundle document with the realm key as an artifact of kind policy, Swap the overlord's own engine,
   SetCurrent, append policy_published {version, hash, by human:<login>, parent, note, rollback_of, golden, files}
   (the audit.Recorder PolicyPublished / PolicyApplied helpers exist in core/internal/audit/audit.go, unused so far),
   then send the bundle object and policy.bundle to every active minion. Answer {ok, version, hash, golden, sent_to}.
2. policy_apply.go: on policy.bundle from the overlord: fetch the object, verify the realm signature and that the
   version is newer than the minion's current, compile, Swap, Store.Save + SetCurrent, append policy_applied {version,
   hash, by, parent, result applied}; a refused bundle appends policy_applied with result refused and the error
   (replication carries both to the overlord). The overlord appends its own policy_applied too.
3. current.go (replace the stub) ResolveDir(stateDir, packagedDir): the current stored version's dir when it is newer
   than the packaged bundle, else packagedDir; so a restarted node keeps the published rules.
Tests: publish as the owner reaches a minion and its engine decides with the new rule; a flipped golden case is 409
and nothing is sent; a non-owner login is refused; rollback_of republishes old files as a higher version; a minion
refuses an older version and a bad signature; ResolveDir prefers the newer stored version.
""",
  owns=("core/internal/fleetd/policy_push.go, core/internal/fleetd/policy_apply.go, core/internal/fleetd/policy_push_test.go, "
        "core/internal/fleetd/policy_apply_test.go, core/internal/policy/current.go, core/internal/policy/current_test.go"),
  accept=GOACC(["./internal/fleetd/...", "./internal/policy/..."],
               pre=TESTF("core/internal/fleetd/policy_push_test.go", "core/internal/policy/current_test.go"))),

 dict(cid="T180", wave="14.2", core=140, pts={"E23-S02": 2}, mockup=None,
  title="restore with epoch bump: refused without --bump-epoch; the restored overlord takes a higher epoch and the minions fence the old one",
  wired=("`trellisd restore` (core/cmd/trellisd/main.go -> runRestore, T169) -> backup.Restore; on the next trellisd "
         "serve start the overlord broadcasts realm.announce with the new epoch (core/internal/fleetd/overlord.go) and "
         "minions raise their highest epoch (realm.PinStore.Observe) and reject the old one (stale_epoch)"),
  entry=f"this card owns {CMD}/restore_test.go (runs `run([\"restore\", ...])` through main.go's real dispatch on a backup made by backup.Run)",
  body="""Read first: spec 013 design decision 5 and scenario 4; docs/spec/01-prd.md E23-S02 (restore without bump
refused; restored overlord announces the new epoch); tasks.md 'Backup format' and 'Contracts' (restore_done);
core/internal/backup/{backup,crypt,format}.go (T174); core/internal/realm/overlord.go Promote and identity bumpPast
(the epoch bump `trellisd realm promote` already does), pin.go Observe and Fence (minions keep the highest epoch and
reject a lower one: stale_epoch); core/internal/fleetd/overlord.go realm.announce; the serve lock (lock_unix.go,
lock_windows.go).
1. core/internal/backup/restore.go (replace the stub) `Restore(cfg)`: refuse without BumpEpoch ("restore needs
   --bump-epoch: a restored overlord must not act with the epoch the old one may still use"); refuse while trellisd
   serve holds the lock; verify the manifest hashes; open realm.key.enc with the owner private key file; write the
   files back into the state dir (replacing ledger.db, registry.db, blobs, policy versions, realm files and the aux
   config dir), delete the aux projection databases so aux rebuilds them from the ledger on start (find them with
   trail ask "aux state databases"); bump the epoch past every epoch in the restored registry, ledger and realm files
   (reuse the identity bump, do not reimplement it); append restore_done {backup_id, epoch_from, epoch_to, by} to the
   restored ledger.
2. core/cmd/trellisd/restore.go (replace the stub): `trellisd restore <backup-dir> --owner-key <file> --bump-epoch`;
   prints the new epoch and "start trellisd: it announces epoch <n> and your machines follow it".
3. The announce on start is built (overlord.go); add a unit test that a minion PinStore which saw epoch n fences an
   envelope at the old epoch after observing n+1 (no new code there).
Tests: no --bump-epoch refused, nothing written; a running serve refused; a backup restored into an empty state dir
has the same ledger head and a higher epoch, restore_done appended, the realm key back; wrong owner key refused; the
entry test above.
""",
  owns=(f"core/internal/backup/restore.go, core/internal/backup/restore_test.go, {CMD}/restore.go, {CMD}/restore_test.go"),
  accept=GOACC(["./internal/backup/...", "./internal/realm/...", "./cmd/trellisd/..."],
               pre=TESTF("core/internal/backup/restore_test.go", CMD + "/restore_test.go"))),

 dict(cid="T181", wave="14.2", core=20, pts={"E24-S08": 2}, mockup=None,
  title="Windows as overlord: install.ps1 -Overlord installs the same signed artifact as the overlord service, sets the role, stages aux and the minion installers, and runs setup",
  wired=("packaging/get/install.ps1 -Overlord installs the TrellisBoot service (trellis-boot.exe -> trellisd serve, "
         "core/cmd/trellisd/main.go), runs `trellisd role set overlord` and `trellisd setup` (core/cmd/trellisd/"
         "setup.go), and stages the aux bundle with `trellisd ctl stage` (T178), so fleetd and aux-node/src/main.ts "
         "start as overlord"),
  entry=f"this card owns scripts/test_install_overlord.py (structural checks of the -Overlord path) and {CMD}/setup_test.go cases for the Windows wording and paths",
  body="""Read first: spec 013 design decision 7 and scenario 7; docs/spec/01-prd.md E24-S08 (the same signed Windows
artifact runs with role overlord: embedded broker, registry, dashboard on the tailnet; backup and restore work on that
host); packaging/get/install.ps1 (Install-Trellis: service TrellisBoot, LocalSystem, stable path C:\\Program
Files\\Trellis\\bin, vault ACL, the join argument), the T178 aux staging step; core/cmd/trellisd/setup.go (role check,
owner link, get dir), core/internal/fleetd/frontdoor_setup.go (ResolveGetDir, authkey file), core/internal/fleetd/
invite.go (install line per OS); docs/windows-permanent.md (the self-signed Authenticode certificate the owner
already chose for ryzen, sprint 12); scripts/test_install_service.py (the structural test style).
1. install.ps1 -Overlord [-From <dist dir>] [-AuthKeyFile <file>]: no join argument; install the binaries and the
   TrellisBoot service exactly as the minion path does (reuse its functions, do not copy them); write core.toml with
   the overlord settings; run `trellisd role set overlord`; copy the dist's get/ files and the per-OS artifacts the
   minions need (the .deb files, install.sh, install.ps1, the Windows exes and sigs, the aux bundles, SHA256SUMS and
   its sig) into the get dir; stage the aux bundle for this host with `trellisd ctl stage`; run `trellisd setup` and
   print its one-time link. -Uninstall keeps working for an overlord.
2. setup.go: the messages and paths are right on Windows (no sudo in the hint: "run as Administrator"; the get dir
   and authkey file under C:\\ProgramData\\Trellis); nothing else changes.
3. docs/windows-overlord.md (plain words): install the overlord on a Windows machine, the certificate step (same as
   docs/windows-permanent.md), add machines from the first-run page, backups on that host (`trellisd backup
   init-key`), what the live lane proves (T188). docs/setup.md links it.
Tests: scripts/test_install_overlord.py (the -Overlord switch exists, no join argument needed, role set overlord
before setup, get dir filled from -From, aux staged, the service registration shared with the minion path);
setup_test.go cases for the Windows wording with goos injected.
""",
  owns=(f"packaging/get/install.ps1, scripts/test_install_overlord.py, {CMD}/setup.go, {CMD}/setup_test.go, "
        "docs/windows-overlord.md, docs/setup.md"),
  accept=GOACC(["./cmd/trellisd/..."], pre=TESTF("scripts/test_install_overlord.py", "docs/windows-overlord.md"),
               tail=" && python3 scripts/test_install_overlord.py && python3 scripts/test_install_service.py")),

 dict(cid="T182", wave="14.2", core=0, pts={"E18-S01": 1}, mockup=None,
  title="overlord wiring: rules API, traces and metrics on the ledger cursor, OTLP push, backup schedule, update rollout and their routes on the real overlord aux",
  wired=("aux-node/src/wire_tail_overlord.ts, called by missions.ts startMissions (next to wireTrustOverlord) from "
         "main.ts startServices; the routes join the missions http() chain served on the overlord canvas server "
         "behind the front door /mission/ proxy"),
  entry=f"this card owns {AN}/src/wire_tail_overlord.test.ts: startMissions with a fake core and fleet port, driving every tail route",
  body="""Read first: spec 013 design decisions 2 to 6; aux/packages/aux-node/src/missions.ts (the ledger.read cursor
feeding the projections, extraHandlers / the http() chain, wireTrustOverlord as the pattern) and config.ts (the
[backup], [updates], [telemetry] settings from T169); aux/packages/mission/src/{rules,traces,updates,backup}/* (T171
to T176, T185 fills backup in this wave: build it through its exported create function, whose stub answers until
T185 lands); tasks.md 'HTTP shapes'.
1. aux-node/src/wire_tail_overlord.ts (replace the no-op): build createDrafts (aux state dir), handleRules (core
   client call, ledger.query, fleet.status), createSpans fed by every event of the ledger cursor (local and
   imported) with versionsOf from fleet.status, handleTraces and createPusher when [telemetry] otlp_endpoint is
   set, createRollout over [updates] dir with handleUpdates, createBackupSchedule ([backup] schedule, calls
   backup.run) with handleBackup; add the handlers to the missions http() chain; dispose all on close.
2. Prove the wiring: wire_tail_overlord.test.ts starts startMissions (the overlord branch) with a fake core and a
   fake fleet port and asserts: PUT /mission/api/rules/draft then POST check calls policy.check with the compiled
   Cedar; GET /mission/api/rules lists a node from a replicated policy_applied; a usage event on the cursor shows on
   GET /mission/api/traces with trellis.node.id; POST /mission/api/updates/rollout calls blob.put, fleet.send_object
   and fleet.send update.offer for the named node; GET /mission/api/backup reaches handleBackup (any answer but a
   404: T185 fills it in this same wave); wireTailOverlord is called once.
""",
  owns=f"{AN}/src/wire_tail_overlord.ts, {AN}/src/wire_tail_overlord.test.ts",
  accept=AUXACC(["@trellis/aux-node", "@trellis/mission"], pre=TESTF(AN + "/src/wire_tail_overlord.test.ts"))),

 dict(cid="T183", wave="14.2", core=0, pts={"E25-S01": 1}, mockup=None,
  title="minion wiring: update.offer reaches the drain-and-apply updater with the real intake on the real minion node",
  wired=("aux-node/src/wire_tail_minion.ts, called by fleet.ts startFleet (minion branch, next to wireTrustMinion) "
         "from main.ts startServices, with the intake pause hook fleet.ts builds"),
  entry=f"this card owns {AN}/src/wire_tail_minion.test.ts: the minion services started the way main_wiring.test.ts does, an update.offer drains a running task and calls release.apply",
  body="""Read first: spec 013 design decision 6 and scenario 5; aux/packages/aux-node/src/{main,fleet,wire_services}.ts
(main.ts -> startServices -> startFleet minion branch; the intake handle T169 passes), main_wiring.test.ts (how the
real start functions are driven with a fake core); aux/packages/fleet/src/minion/update.ts and intake.ts (T176);
tasks.md 'Contracts' (update.offer, update_result).
1. aux-node/src/wire_tail_minion.ts (replace the no-op): subscribe update.offer (port.subscribe, origin X), build
   createUpdater({call: the core client, append: ledger.append, intake, drainS: [updates] drain_s, stateFile in the
   aux state dir}) and call its resume() once at start (finishes a pending core update after the restart).
2. Prove the wiring on the real entry point: wire_tail_minion.test.ts starts the minion services the way
   main_wiring.test.ts does (fake core, fake fleet port, the real startFleet path) and asserts that an update.offer
   while a task runs pauses the intake, waits for the task, calls release.apply with the offer's targets and appends
   update_result draining, applying, done; and that a pending core offer in the state file is reported done at the
   next start when versions match.
""",
  owns=f"{AN}/src/wire_tail_minion.ts, {AN}/src/wire_tail_minion.test.ts",
  accept=AUXACC(["@trellis/aux-node", "@trellis/fleet"], pre=TESTF(AN + "/src/wire_tail_minion.test.ts"))),

 dict(cid="T184", wave="14.2", core=0, pts={"E10-S02": 3, "E10-S04": 1}, mockup="S06-guardrails-editor.html",
  title="Rules tab: the rules in plain words, a form for paths, binaries, endpoints, packages, operations and scopes, raw tab, check, one-click publish, versions with diff and rollback",
  wired=("static/rules-tab.mjs is imported by static/ops.mjs (T169) and registers the page tab through tabs.mjs "
         "registerTab; it reads /mission/api/rules* (routed by T182 from aux-node/src/missions.ts; main.ts -> "
         "startServices -> startMissions) and posts publish to the core front door route POST /canvas/policy/publish"),
  entry=f"the DOM-free model tests in {MS}/rules-tab.test.mjs run through {RU}/rules-tab.static.test.ts; the live click path is proven by T187 F1",
  body="""Read first: spec 013 scenarios 1 and 2 and design decision 2; docs/spec/01-prd.md E10-S02 (plain text, full rule
id in a tooltip) and E10-S04; tasks.md 'HTTP shapes' (rules, publish) and 'Rule rows'; aux/packages/mission/static/
{tabs.mjs, audit-tab.mjs (a list tab with filters), tabs-approvals.mjs (the calm card pattern)}; the S06 mockup.
1. static/rules-tab.mjs (replace the stub) and rules.css: registers the page tab Rules (order after Audit). Top: the
   current version, who published it and when, and "<n> machines not on the latest rules" (from GET rules nodes)
   with their names. The rule list: one plain sentence per rule (describe from the draft rows), the rule id in a
   tooltip. Editor: Add rule -> kind picker (Files, Programs, Network, Packages, Operations, Who) -> a short form
   per kind (rule row fields of tasks.md); Raw tab for the Cedar text after the generated rules; Save draft (PUT);
   Check (POST check): compile errors next to the rule, flipped golden cases listed by name with expected and got.
   Publish (one click, enabled after a clean check): POST /canvas/policy/publish with the compiled bundle; then the
   per-machine status updates as nodes apply.
2. Versions: list newest first; selecting two shows the line diff (GET diff); Roll back on a version posts its files
   to the publish route with rollback_of (one click: owner order, no confirm sheet).
3. aux/packages/mission/src/rules/rules-tab.static.test.ts imports ../../static/rules-tab.test.mjs (the package
   glob only runs src/**/*.test.ts).
Tests (DOM-free): list model from a fake GET (plain sentences, tooltips, machines behind); the form produces the
right rule row per kind; Check renders flipped cases; Publish disabled until a clean check and posts the compiled
bundle; Roll back posts rollback_of; no innerHTML (grep).
""",
  owns=f"{MS}/rules-tab.mjs, {MS}/rules.css, {MS}/rules-tab.test.mjs, {RU}/rules-tab.static.test.ts",
  accept=AUXACC(["@trellis/mission"], pre=TESTF(MS + "/rules-tab.test.mjs", RU + "/rules-tab.static.test.ts"))),

 dict(cid="T185", wave="14.2", core=0, pts={"E23-S01": 1}, mockup="S40-machines.html",
  title="daily backup schedule and the backup card on the Machines page: last backup, integrity, target, Back up now",
  wired=("createBackupSchedule and handleBackup are installed by T182 in aux-node/src/wire_tail_overlord.ts "
         "(missions.ts startMissions; main.ts -> startServices); static/backup-card.mjs renders into #backup-slot of "
         "static/tabs-machines.mjs (T169), loaded by ops.mjs"),
  entry=f"driven from the real entry by T182's wire_tail_overlord.test.ts (GET /mission/api/backup); the card model tests run through {BK}/card.static.test.ts",
  body="""Read first: spec 013 design decision 5 and scenario 4; docs/spec/01-prd.md E23-S01 (daily by default,
configurable target, integrity checked after each run); tasks.md 'HTTP shapes' (backup) and 'Contracts' (backup.run,
backup.status, backup_run); aux/packages/scheduler (how aux runs a daily job: find it with trail ask "daily
schedule"), aux/packages/mission/static/tabs-machines.mjs and machines.css (the card pattern).
1. backup/schedule.ts (replace the stub) `createBackupSchedule({call, schedule, now, setTimer})`: runs backup.run
   at the configured time each day (default daily 03:00 local), never twice at once; nextRun(); runNow().
2. backup/api.ts `handleBackup(deps, req, res)`: GET /mission/api/backup (backup.status + next_run), POST
   /mission/api/backup/run (one click).
3. static/backup-card.mjs (replace the stub) and backup-card.css: renderBackupCard(slot): "Last backup <time>:
   integrity ok, <size>, kept <n>" or the failure in the red accent with its message (the no-owner-key message tells
   the owner the init-key command), the target folder, the next run, a Back up now button.
4. aux/packages/mission/src/backup/card.static.test.ts imports ../../static/backup-card.test.mjs.
Tests: schedule fires at the configured time with a fake clock and not twice; runNow; API shapes; card model ok,
failed and never-run; no innerHTML (grep).
""",
  owns=(f"{BK}/schedule.ts, {BK}/api.ts, {BK}/schedule.test.ts, {MS}/backup-card.mjs, {MS}/backup-card.css, "
        f"{MS}/backup-card.test.mjs, {BK}/card.static.test.ts"),
  accept=AUXACC(["@trellis/mission"], pre=TESTF(BK + "/schedule.test.ts", MS + "/backup-card.test.mjs", BK + "/card.static.test.ts"))),

 dict(cid="T186", wave="14.2", core=0, pts={"E25-S03": 1}, mockup="S40-machines.html",
  title="version drift and rollout on the Machines page: each machine's core and aux version, who is not on the target, one-click roll out with per-machine progress",
  wired=("static/updates.mjs renders into #updates-slot of static/tabs-machines.mjs (T169), loaded by ops.mjs; it "
         "reads GET /mission/api/updates and posts rollout, routed by T182 from aux-node/src/missions.ts (main.ts -> "
         "startServices -> startMissions)"),
  entry=f"the DOM-free model tests in {MS}/updates.test.mjs run through {UP}/updates.static.test.ts; the live path is proven by T187 F5",
  body="""Read first: spec 013 scenario 5 and design decision 6; docs/spec/01-prd.md E25-S03 (drift view lists nodes not
on the target version); tasks.md 'HTTP shapes' (updates); aux/packages/mission/static/tabs-machines.mjs,
machines.css, stop.mjs (button style).
1. static/updates.mjs (replace the stub) and updates.css: renderUpdates(slot): the target version (newest release in
   the releases folder) and "<n> of <m> machines not on <version>"; per machine row: core and aux version with a
   chip when behind; a Roll out <version> button (one click, POST rollout; owner order: no confirm sheet) and while
   it runs each machine's phase (waiting, draining, applying, done, failed with the error); refresh on the SSE events
   update_offered and update_result.
2. aux/packages/mission/src/updates/updates.static.test.ts imports ../../static/updates.test.mjs.
Tests (DOM-free): drift model from a fake GET (behind, on target, unknown); the button posts the version; phases
render from events; no innerHTML (grep).
""",
  owns=f"{MS}/updates.mjs, {MS}/updates.css, {MS}/updates.test.mjs, {UP}/updates.static.test.ts",
  accept=AUXACC(["@trellis/mission"], pre=TESTF(MS + "/updates.test.mjs", UP + "/updates.static.test.ts"))),

 # ================================================================ wave 14.3: live proof and finish
 dict(cid="T187", wave="14.3", core=0, pts={"E2E-TAIL": 3}, mockup=None,
  title="e2e009 fleet tail on the live Linux rig: rules publish and rollback, traces with gap fill, backup and restore with epoch bump, signed rollout, coexistence",
  wired=("core/e2e/e2e009 drives the real installed overlord and minions (the .deb install, trellisd serve and fleetd, "
         "the aux main.ts entry point) through /mission/, /canvas/ and the trellisd CLI; nothing is called in-process"),
  entry=f"this card owns {E9}/fleet_tail_test.go (subtests F1 to F6 after TrustModes in TestE2E009MissionCore); the real run is the orchestrator's (O14e)",
  body="""Read first: spec 013 scenario 8 (the sprint's automated companion) and the 'Windows lane must also show'
list in spec.md; core/e2e/e2e009/{scenarios_test.go (TestE2E009MissionCore and its subtest chain), rig_test.go (the
LXD overlord and two minions, the signed aux bundle, the rig key), mission_test.go (the scripted fake model),
trust_modes_test.go (the newest subtest pattern)}; docs/e2e009.md; scripts/e2e009.sh, e2e009-win.sh, e2e009.ps1.
1. fleet_tail_test.go: subtests after TrustModes, gated by env TRELLIS_E2E_FLEET_TAIL (default on; "0" skips with
   the reason):
   F1 Rules: PUT a draft (testdata/rules-draft.json: a forbid rule on an example.test endpoint plus one that flips a
   golden case); POST check lists the flipped case; publish through POST /canvas/policy/publish is 409; drop that
   rule, publish: policy_published on the overlord, both minions' policy_applied with the same hash on the overlord
   ledger within 30 s, GET /mission/api/rules shows no machine behind; the scripted agent on minion 1 gets the
   forbidden endpoint denied.
   F2 Rollback: publish rollback_of the previous version: a higher version with the old hash on both minions.
   F3 Traces: GET /mission/api/traces?node=<minion 1> has chat and execute_tool spans for S2's turns with
   trellis.node.id, both versions and ledger ids, and the response contains none of the scripted prompt or tool
   text (the E9 markers); then stop the overlord's trellis-boot for 45 s while minion 2 runs a scripted step, start
   it again: that step's spans appear within 60 s (gap filled), metrics show lag back at 0.
   F4 Backup and restore: `trellisd backup init-key` and POST /mission/api/backup/run on the overlord: integrity ok;
   stop the overlord, `trellisd restore <dir> --owner-key <file>` without --bump-epoch exits non-zero, with it
   succeeds; start: realm.announce with epoch + 1, both minions online again on the new epoch, ledger.verify ok.
   F5 Signed rollout: build a second signed aux bundle version from the rig's aux dir with the rig key into the
   overlord's releases dir; POST /mission/api/updates/rollout: both minions update_result done, fleet.status shows
   the new aux version on both, GET updates shows none behind; an update.offer whose artifact is signed with another
   key (sent by the test) ends update_result failed with the signature error.
   F6 Coexistence: before the install the rig starts a neighbour on the overlord container (a loopback HTTP server
   and a transient unit, both named only in testdata/coexist.json); after the install `trellisd doctor` passes the
   coexist check with the neighbour green and no identifier without the trellis prefix.
2. rig_test.go and mission_test.go: the neighbour, the releases dir, the scripted replies for F1 and F3 (E9[...]
   markers in testdata/mission.json); the app stays generic (TRELLIS_E2E_APP_ORIGIN).
3. scripts/e2e009.sh, e2e009-win.sh, e2e009.ps1 pass TRELLIS_E2E_FLEET_TAIL through; docs/e2e009.md: a 'fleet tail'
   section (what each subtest proves, how to run, expected time) and the Windows lane list from spec.md.
Tests: the accept below (vet under both OS and tags, the runner's --dry); the live run is O14e.
""",
  owns=(f"{E9}/fleet_tail_test.go, {E9}/scenarios_test.go, {E9}/rig_test.go, {E9}/mission_test.go, {E9}/testdata/mission.json, "
        f"{E9}/testdata/rules-draft.json, {E9}/testdata/coexist.json, scripts/e2e009.sh, scripts/e2e009-win.sh, "
        f"scripts/e2e009.ps1, docs/e2e009.md"),
  accept=(TESTF(E9 + "/fleet_tail_test.go") + E2EVET(["e2e009"]) + " && bash scripts/e2e009.sh --dry && "
          "grep -q 'fleet tail' docs/e2e009.md && echo accept-ok")),

 dict(cid="T188", wave="14.3", core=0, pts={"E24-S08": 2}, mockup=None,
  title="Windows overlord lane: the e2e006 and e2e007 suites with the overlord on the Windows host and a Linux minion, plus backup and restore on that host",
  wired=("core/e2e/e2e006 and e2e007 drive a real overlord installed with install.ps1 -Overlord on the Windows host "
         "(TrellisBoot -> trellisd serve and fleetd, aux main.ts) and a Linux LXD minion joined with the pasted install "
         "line; e2e007 drives them through the tailnet, nothing in-process"),
  entry=f"this card owns core/e2e/e2e007/winov_test.go; the real run is the orchestrator's (O14f)",
  body="""Read first: spec 013 scenario 7 and the 'Windows lane must also show' list; docs/spec/01-prd.md E24-S08
(install, join of one Linux and one Windows minion, task, escalation, rollback with the overlord on a real Windows host
with Defender on; backup and restore on that host); plan.md owner question 2 (one Windows host: the Windows-minion half
waits for a second Windows machine unless the owner decides otherwise); core/e2e/e2e007/{coord_test.go (the
coordinator a host runs), harness_test.go, s01_s04_test.go}, core/e2e/e2e006/coord_test.go; scripts/e2e007-win.sh
and e2e006-win.sh (how a Windows host is staged and driven today, ryzen as minion); docs/windows-overlord.md (T181).
1. core/e2e/e2e007/winov_test.go: TestWinOv_* subtests run by the Linux runner against an overlord on the Windows
   host: the overlord installed with install.ps1 -Overlord from the staged dist, one Linux LXD minion joined from
   the first-run install line, a task, an escalation answered, an aux rollback, then `trellisd backup run` and a
   restore with --bump-epoch on that host and the minion back on the new epoch. The e2e006 S1 to S11 checks that do
   not depend on the overlord OS run unchanged with the coordinator flag the runner sets (find it in coord_test.go).
2. scripts/e2e-winov.sh: stages the dist and install.ps1 on the Windows host (RYZEN_HOST, as e2e007-win.sh), installs
   the overlord, runs the Linux side; `--dry` prints the plan without any host. scripts/e2e-winov.ps1: the Windows
   side steps. docs/e2e-winov.md: what it proves, how to run, the certificate prerequisite.
Tests: the accept below (vet of e2e006 and e2e007 under both OS and tags, the runner's --dry).
""",
  owns=("core/e2e/e2e007/winov_test.go, core/e2e/e2e007/coord_test.go, core/e2e/e2e006/coord_test.go, scripts/e2e-winov.sh, "
        "scripts/e2e-winov.ps1, docs/e2e-winov.md"),
  accept=(TESTF("core/e2e/e2e007/winov_test.go", "docs/e2e-winov.md") + E2EVET(["e2e006", "e2e007"]) +
          " && bash scripts/e2e-winov.sh --dry && echo accept-ok")),

 dict(cid="T189", wave="14.3", core=0, pts={}, mockup=None,
  title="finish: no wave-0 stub left, the tail proven wired from main.ts and from trellisd main.go end to end, implemented flags, owner guide",
  wired=("aux-node/src/tail_wiring.test.ts boots the real main.ts wiring (as main_wiring.test.ts does) on an overlord "
         "and a minion config; core/cmd/trellisd/tail_wiring_test.go drives backup, restore, ctl stage and doctor "
         "through trellisd main.go run()"),
  entry=f"this card owns {AN}/src/tail_wiring.test.ts and {CMD}/tail_wiring_test.go",
  body="""Read first: tasks.md 'HTTP shapes'; the merged T169-T188 .sf/result.json notes are pasted below by the
orchestrator when it releases this card (everything you need is in this body).
1. No stub left: the accept line greps that no STUB(T169..T189) marker is left in aux/packages, core, packaging or
   scripts; if one is, the card that owned it did not finish: name it in .sf/result.json and stop (do not fill it).
2. aux/packages/aux-node/src/tail_wiring.test.ts: through the same entry functions main.ts calls (startPanes,
   startServices with the overlord and the minion branch, fake core and an in-memory fleet port between them): POST
   /mission/api/updates/rollout on the overlord -> update.offer reaches the minion -> the minion pauses intake and
   calls release.apply; GET /mission/api/rules, /mission/api/traces and /mission/api/backup answer through the real
   router (not 503). Also assert wireTailOverlord and wireTailMinion are each called exactly once.
3. core/cmd/trellisd/tail_wiring_test.go: run() with backup init-key, backup run, backup verify, restore
   --bump-epoch, ctl stage and doctor on a temp state: none answers a stub error.
4. schema/v1/aux-api.json: implemented true for the tail routes; scripts/api_compat.py passes.
5. docs/fleet-tail.md (plain words, for the owner): rules (form, check, publish, rollback), traces and metrics,
   backups and restore (keep the owner key file off the machine), signed updates and the drift view, Windows as
   overlord, running beside your other services; and what comes later (second approver for scope-widening rules
   is not built: owner order).
""",
  owns=f"{AN}/src/tail_wiring.test.ts, {CMD}/tail_wiring_test.go, schema/v1/aux-api.json, docs/fleet-tail.md",
  accept=(TESTF("docs/fleet-tail.md", AN + "/src/tail_wiring.test.ts", CMD + "/tail_wiring_test.go") + NOSTUB +
          " && python3 scripts/api_compat.py && " +
          GOACC(["./cmd/trellisd/..."], tail=AUXTAIL(["@trellis/aux-node", "@trellis/mission", "@trellis/fleet"])))),
]

FORBIDDEN = re.compile(r"\b(owns|accept|repo|spec|base):", re.I)
# app-agnostic: no app, neighbour service or demo address named in a card (the owner's other services are data)
APP_NAMES = re.compile(r"god'?s.?eye|gev\b|10\.33\.93\.72|4173|hermes|squads|mission.control", re.I)
WIRE_POINTS = re.compile(r"main\.ts|main\.go|fleetd|trellisd|e2e00\d drive")
TESTFILE = re.compile(r"(\.test\.(ts|mjs)|_test\.go|scripts/test_[a-z_]+\.py)$")
# entry-point files: only the contracts card (wave 0) and the cards named here may own them
ENTRY_FILES = {f"{AN}/src/main.ts": {"T169"}, f"{AN}/src/fleet.ts": {"T169"}, f"{AN}/src/missions.ts": {"T169"},
               f"{AN}/src/wire_services.ts": {"T169"}, f"{AN}/src/wire_tail_overlord.ts": {"T169", "T182"},
               f"{AN}/src/wire_tail_minion.ts": {"T169", "T183"}, f"{CMD}/main.go": {"T169"}}

# Builder split: t3-agy takes self-contained aux/UI cards that hold no boundary of their own (rules model and API,
# traces, the Rules tab, the backup card, the drift view), about one card in three; core, packaging, e2e, the
# contracts card and the wiring cards stay on t3-claude.
AGY_CARDS = {"T171", "T172", "T173", "T184", "T185", "T186"}
CLAUDE_ONLY = {"T169", "T170", "T174", "T175", "T176", "T177", "T178", "T179", "T180", "T181", "T182", "T183",
               "T187", "T188", "T189"}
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
    b += f"ENTRY TEST (drives this card's code from that entry point): {c['entry']}.\n"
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
    assert ids == [f"T{n}" for n in range(FIRST, FIRST + len(ids))], ids  # continues after sprint 13 (T155-T168)
    assert CARDS[0]["wave"] == "14.0" and [c for c in CARDS if c["wave"] == "14.0"] == [CARDS[0]], "wave 0 first, alone"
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
        assert not re.search(r"\bpwsh\b|powershell|signtool|\.ps1\b|Get-|ssh |scp |sc\.exe", a), (c["cid"], "Windows-only tool in accept")
        assert not re.search(r"e2e(0\d\d|-winov)(-win|-lxd)?\.sh(?! --dry)", a), (c["cid"], "runners only with --dry")
        assert not re.search(r"phone|375 ?px|S44", c["title"] + c["body"] + c["owns"] + (c.get("mockup") or ""), re.I), (c["cid"], "desktop only (owner 24 Nov)")
        m = FORBIDDEN.search(HEAD + c["title"] + c["body"] + c["wired"] + c["entry"] + (c.get("mockup") or ""))
        assert not m, (c["cid"], m.group(0))
        assert not APP_NAMES.search(c["title"] + c["body"] + c["owns"] + c["wired"] + c["entry"]), (c["cid"], "hard-coded app")
        # owner 25 Nov: every card states where its code is reached from on the real entry point, and which test
        # drives it from there
        assert WIRE_POINTS.search(c.get("wired") or ""), (c["cid"], "card must name its wiring on the real entry point")
        ent = c.get("entry") or ""
        assert ent, (c["cid"], "card must name its entry test")
        # full paths only (a bare file name such as "as api_test.go does" is a pointer, not an owned test)
        named = [p for p in re.findall(r"[\w./-]+(?:\.test\.(?:ts|mjs)|_test\.go|\.py)", ent) if "/" in p]
        later = re.findall(r"T1\d\d", ent)
        assert named or later, (c["cid"], "entry test names no test file and no card")
        if "this card owns" in ent:
            owned = {p.strip() for p in c["owns"].split(",")}
            for p in named:
                assert any(o.endswith(p) or p.endswith(o) for o in owned), (c["cid"], "entry test not on owns", p)
        for t in later:
            assert t in ids and float(next(x["wave"] for x in CARDS if x["cid"] == t)) >= float(c["wave"]), (c["cid"], t)
        # lesson 3: the owns line carries the tests next to the code (every card owns at least one test file)
        owned = [p.strip() for p in c["owns"].split(",")]
        assert any(TESTFILE.search(p) for p in owned), (c["cid"], "owns no test file")
        for p in owned:
            if p in ENTRY_FILES:
                assert c["cid"] in ENTRY_FILES[p], (c["cid"], "entry-point file owned by a card not allowed to", p)
        assert sum(c["pts"].values()) <= 8, c["cid"]
        for s in c["pts"]:
            assert s in STORIES, (c["cid"], s)
        if is_ui(c) and c["cid"] != "T169":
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
    stubbed = {"check.go", "current.go", "backup.go", "restore.go", "apply.go", "policy_push.go", "policy_apply.go",
               "ctl_stage.go", "doctor_coexist.go", "model.ts", "compile.ts", "drafts.ts", "api.ts", "diff.ts",
               "spans.ts", "metrics.ts", "otlp.ts", "rollout.ts", "schedule.ts", "update.ts", "wire_tail_overlord.ts",
               "wire_tail_minion.ts", "rules-tab.mjs", "updates.mjs", "backup-card.mjs"}
    w0 = {p.strip().rsplit("/", 1)[-1] for p in CARDS[0]["owns"].split(",")}
    assert stubbed <= w0, ("wave 0 must create every stub", stubbed - w0)
    for c in CARDS:
        if c["cid"] in CLAUDE_ONLY:
            assert who(c) == "t3-claude", (c["cid"], "core/e2e/contracts/wiring stay on claude")
        if c["cid"] in AGY_CARDS:
            assert c["core"] == 0 and not AGY_BAD_OWNS.search(c["owns"]), (c["cid"], "agy only for aux cards without core, packaging, scripts or schema files")
            assert not any(p.strip() in ENTRY_FILES for p in c["owns"].split(",")), (c["cid"], "agy owns no entry-point file")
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
        st = ", ".join(f"{k} {v}" for k, v in c["pts"].items()) or ("contracts" if c["wave"] == "14.0" else "finish")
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
    print(f"- points: {t['points']} (PRD 46 points; built credit 12: E10-S02 -1, E10-S03 -1, E10-S04 -1, E18-S01 -1, "
          f"E18-S07 -1, E24-S08 -1, E23-S01 -1, E23-S02 -1, E25-S01 -2, E25-S03 -1, E34-S01 -1; new AUX-PKG +3 found "
          f"while mapping, E2E-TAIL +3 for the live e2e009 scenarios)")
    print(f"- core: estimate {t['core_estimate']} (caps {t['core_caps']}), at x{OVERRUN} {t['core_at_overrun']}; "
          f"now {t['core_now']}, projected {t['projected']} of ceiling {t['ceiling']}")
    print(f"- deferred: {', '.join(t['deferred']) or 'none'}")


# Cards listed here stay in the plan but are never created by --create (owner deferrals; sprint 12 used it for
# Telegram). Empty for sprint 14; if the owner answers plan.md question 2 with "wait for a second Windows machine",
# T188 still runs (the Windows overlord with a Linux minion) and only its Windows-minion half waits.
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
