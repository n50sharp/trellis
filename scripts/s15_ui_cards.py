#!/usr/bin/env python3
"""DRAFT, DRY-RUN BY DEFAULT: sprint-15 factory cards (spec 015, the owner's new UI flow: Welcome, Mission setup, Team,
Operation with a real terminal) for board trellis-harness.
Usage: s15_ui_cards.py --dry       print card id, builder, wave, points, body length, parse check (totals as # line)
       s15_ui_cards.py --totals    print the point and core-line tables (markdown) for tasks.md
       s15_ui_cards.py --show T2NN print one card body
       s15_ui_cards.py --create --wave 15.0 --topic <thread id> [--only T192[,T193]] [--skip T192]
                                   create one wave's cards (only after review). Wave 15.0 is created in two steps:
                                   --only T192 first, then --skip T192 once T192 is merged.
Copied from s14_tail_cards.py (structure, per-card builder split, create mode, deferred set, check()). check() also
dry-parses every body with fctl's own run_card.parse_card_fields / resolve_repo, asserts that every card names where
its code is wired on the real entry point (aux-node/src/main.ts chain, or fleetd / trellisd), names the test that
drives it from that entry point, owns at least one test file, and that only the cards allowed to touch an entry-point
file own one.
Scope: the owner's request of 25 Nov 2026 (docs/ui-mockups-2026-11-25/, "use the content and layout not the design"):
four screens, Welcome, Mission setup, Team, Operation, wired to what the product already does, plus what is missing
(provider and AI key in the vault, a real overlord assistant chat, labelled invites, the stage bar, a terminal where
every command is approved by the owner and recorded). specs/015-ui-flow/plan.md 'Evidence' maps each screen element.
Builders: t3-claude for core/Go, services, wiring, the terminal and the contracts card; t3-agy (one card in three) for
self-contained static pages. Card ids continue after sprint 14 (T169-T189, scripts/s14_tail_cards.py) with T190 and
T191 left free for sprint-14 rework, so this sprint starts at T192."""
import os, json, re, subprocess, sys
from collections import OrderedDict

BOARD = "trellis-harness"
REPO = "/home/ngom/fleet-workspaces/trellis-harness/trellis"
WHO = "t3-claude"
ARGS = sys.argv[1:]
FIRST = 192

THEME_NOTE = ("LOOK (owner 2026-11-23 and 2026-11-25): every page and side panel links aux/packages/canvas/static/theme/ember.css "
              "first (ember tokens + the agreed glass-shapes backdrop); use its tokens and the .card class; never "
              "another background. The owner's four mockups (docs/ui-mockups-2026-11-25/) give the CONTENT and the "
              "LAYOUT only (what is on the screen, in which order, where); do not copy their colours, fonts or CSS. ")

# Story: (PRD points, points the sprint plan gives it, points left for the cards). These are new owner stories, not
# PRD stories, so PRD points are 0 and plan points are the points left; they count only what the code does not do yet
# (plan.md 'Evidence'), checked 25 Nov against main 0255a8e.
STORIES = OrderedDict([
    ("UI-FLOW", (0, 4, 4)),      # the four-step flow: first screen, where each Next goes, setup.html fits in
    ("UI-WELCOME", (0, 6, 6)),   # name, provider, model, AI key in the vault, Nous default (host, egress, policy)
    ("UI-ASSIST", (0, 4, 4)),    # the real overlord agent as the chat on the right of three pages
    ("UI-MISSION", (0, 6, 6)),   # main objective, sub objectives (seed the plan), roles (planner context), systems, More details
    ("UI-TEAM", (0, 6, 6)),      # team size, member = machine with its own agent, request sent -> joined
    ("UI-OPERATE", (0, 5, 5)),   # stage bar (Apprentice rename), main canvas, second canvas, page shell
    ("UI-TERM", (0, 10, 10)),    # real command line on a chosen machine: owner approves every command, ledgered
    ("UI-E2E", (0, 3, 3)),       # the live scenario welcome -> mission -> team -> operate with a terminal command
])
PLAN_POINTS = 44                    # sprint 15 as drafted here (docs/plan-ui-setup-first.md owner change of 25 Nov)
CORE_NOW = 44590                    # bash scripts/core_size.sh at 0255a8e (Windows count; Linux 41951)
CORE_CEILING = 50000                # scripts/core_size_budget.json (raised 45,000 -> 50,000 on 25 Nov)
OVERRUN = 2.0                       # sprint-8 core cards ran ~2x estimate (core_size_budget.json _reason)
HEADROOM_14 = 1500                  # what the unmerged sprint-14 cards (T181, T183..T189) may still add; plan.md

DONE = {"15.0": ("Sprint 14 (spec 013) is merged, its finish card T189 included, and the orchestrator's 'before this "
                 "sprint' runs are done (spec 015 'Before this sprint')."),
        "15.0+": ("The sprint-15 wave-0 contracts card T192 is merged: the events terminal_requested, "
                  "terminal_decided and terminal_result, the fields sub_objectives and roles on mission_created, the "
                  "fleet kinds terminal.run and terminal.out, the core methods term.run and fleet.invites (registered, "
                  "answering through stubs), the front door route POST /ops/setup/provider (503 stub), the install-line "
                  "label field, the aux stub modules (welcome, assist, team, terminal in mission; terminal in fleet "
                  "minion), wire_ui_overlord.ts and wire_ui_minion.ts called from missions.ts and fleet.ts, and the "
                  "create-mission route taking the new fields. Every stub is marked STUB(T2NN). The shapes in "
                  "specs/015-ui-flow/tasks.md are final for this sprint."),
        "15.1": ("Sprint-15 wave 0 is merged (T192 to T201): provider setup and the Nous default, labelled invites, "
                 "term.run, the welcome, assist, mission, team and terminal services and the minion terminal handler."),
        "15.2": ("Sprint-15 waves 0 and 1 are merged: all four services and the pages Welcome, Mission setup, Team, "
                 "Operation, the assistant panel, the stage bar, the terminal panel, the canvas embed mode and the "
                 "terminal rows of the Audit tab."),
        "15.3": ("Sprint-15 waves 0 to 2 are merged: both wiring cards, the pages wiring and the live e2e009 UI-flow "
                 "subtests.")}

HEAD = ("{cid} (spec 015 sprint 15, the new UI flow, wave {wave}): {title}. Read AGENTS.md, "
        ".specify/memory/constitution.md and specs/015-ui-flow/{{spec,tasks}}.md first; spec.md 'Design "
        "decisions' is binding and tasks.md 'Contracts' and 'HTTP shapes' are the contract. Do not re-read the whole "
        "docs/spec tree; the sections you need are named below. EVERYTHING YOU NEED IS IN THIS CARD BODY: builders "
        "cannot read kanban comments, so never wait for or look for instructions there; when the body and a comment "
        "disagree, the body wins. {done} Read exported APIs with `trail skeleton <file>`, `trail callers <symbol>` and "
        "`trail ask \\\"<plain words>\\\"` before opening whole files. NEVER edit core/go.mod or core/go.sum (Go stdlib "
        "only beyond what go.mod has), never add an npm dependency and never edit a package.json: aux packages reach "
        "each other through relative imports (as aux/packages/aux-node/src/missions.ts does) or through ports the "
        "wire_*.ts files inject. PROTOTYPE: build the normal path plus a few core tests only; no security hardening "
        "beyond what this card names, no adversarial or extreme edge cases, no extra test suites (owner decision, "
        "saves tokens). Owner order (\\\"ignore all the risk, too much safeguards\\\"): add NO safeguard, second approver, "
        "confirmation sheet, limit or approval gate beyond what the card says; one click does what it says. The ONLY "
        "gate this sprint is the one the owner asked for himself: every terminal command is approved by him and "
        "recorded (cards named Terminal or term.run); no other card adds one. Do not add event kinds, error codes, "
        "fleet kinds, Cedar actions, API methods or routes beyond the wave-0 contracts. Trellis is "
        "app-agnostic: NEVER hard-code an app, an app origin, a button label of a customer app or a host name "
        "(ryzen is only the demo Windows host); test data uses example.test names; model providers and their "
        "presets are DATA (the providers file named in the card), never branches in code. DESKTOP ONLY: build for a "
        "computer browser (owner 24 Nov), no narrow-screen work. Cards of a wave run IN PARALLEL on disjoint files: "
        "touch only the paths on the owns line; it already lists the test files next to the code you change and "
        "every entry-point file (aux-node/src/main.ts, fleet.ts, missions.ts, wire_*.ts, web/routes.ts, "
        "core/cmd/trellisd/main.go) this card may touch; if you truly need another file, stop and say so in "
        ".sf/result.json. WIRING (owner 25 Nov: features were built and unit-tested but never wired): a feature that "
        "is not reached from the real entry point does not count. The WIRED AT line names your call path and the "
        "ENTRY TEST line names the test that drives your code through it; write that test when the line says this "
        "card owns it, and keep the call path working. Remove the STUB(T2NN) marker of every stub you replace. Test "
        "first. Build and test Go with -tags \\\"$(bash scripts/go-tags.sh)\\\"; run gofmt, go vet (also GOOS=windows) and go "
        "test in core/, and `bash scripts/core_size.sh` (trellisd budget 50,000 = ceiling). Your first-party core line "
        "cap is {cap} non-test lines (estimate {core}); if you would pass it, finish lean, report the measured number "
        "in .sf/result.json notes and set status done. NO real network, no tailnet, no root, no Windows tools (pwsh, "
        "signtool, sc.exe) and no ssh or lxc in tests; the accept line runs on the Linux box only; loopback listeners "
        "in tests are fine; use tailnet.FakeNet, fleet.NewMemHub and the in-process natsx server; aux tests use a fake "
        "core and fake HTTP servers; static page tests use the fake DOM and fake fetch the existing *.test.mjs files "
        "use. The orchestrator runs the privileged and Windows-host suites later. WALL CLOCK: a run stops at 45 "
        "minutes, so COMMIT AFTER EACH NUMBERED STEP (\\\"<area>: {cid} step N ...\\\"); a stopped run is relaunched in "
        "the same worktree and continues from your last commit. Every commit carries a Trail learning (`trail note "
        "--title .. -m ..` and `git add .trail/learnings`) or a `No-Learning: <reason>` line. REWORK: when this card "
        "is relaunched or sent back, first list the learnings you saved for these files (`ls .trail/learnings`, "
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


NOSTUB = ('! grep -rnE "STUB\\(T(19[2-9]|2[01][0-9])\\)" aux/packages core packaging scripts --include=*.ts '
          '--include=*.mjs --include=*.go --include=*.sh --exclude-dir=node_modules')

M = "aux/packages/mission"
MS = M + "/static"
MU = M + "/src/ui"
WE = M + "/src/welcome"
AS = M + "/src/assist"
TM = M + "/src/team"
TE = M + "/src/terminal"
FL = "aux/packages/fleet"
CV = "aux/packages/canvas"
AN = "aux/packages/aux-node"
E9 = "core/e2e/e2e009"
CMD = "core/cmd/trellisd"
FD = "core/internal/fleetd"

CARDS: list[dict] = [
 # ================================================================ wave 15.0: contracts (FIRST, alone) and backend
 dict(cid="T192", wave="15.0", core=90, pts={}, mockup=None,
  title="wave-0 contracts: terminal events, mission fields, fleet kinds terminal.run and terminal.out, core methods term.run and fleet.invites, provider route stub, aux stubs, wire files",
  wired=("core: trellisd serve (core/cmd/trellisd/main.go) builds the api server whose method table (api.go) routes "
         "term.run and fleet.invites to api/ui.go and constructs the term runner; fleetd frontdoor_setup.go registers "
         "POST /ops/setup/provider next to the other /ops/setup routes. aux: aux-node/src/main.ts -> startServices -> "
         "startMissions (missions.ts calls wireUiOverlord next to wireTailOverlord) and startFleet (fleet.ts minion "
         "branch calls wireUiMinion next to wireTailMinion)"),
  entry=("this card owns core/internal/api/ui_test.go (term.run and fleet.invites are registered with their "
         "permissions and reach their package through the real api server, startTestServer + sendRPC: a wrong "
         "principal gets E_FORBIDDEN, the right one never gets an unknown-method error, so the test keeps passing "
         "after the stubs are filled) and "
         f"{M}/src/ui.stubs.test.ts (every contract name is exported)"),
  body="""Read first: specs/015-ui-flow/tasks.md 'Contracts', 'HTTP shapes' and 'Events'; spec.md design decisions.
This card makes only contracts, stubs and wiring points; the behaviour comes in waves 0 (after this card) and 1 to 2.
Create NO test file whose name a later card checks for (tasks.md 'Test files owned by later cards'). Every stub carries
the comment marker STUB(T2NN) naming the card that fills it (T215 greps that none is left); test files never contain
that marker.
1. Events (schema/v1/events.json, the PayloadFields table in core/internal/events/events.go, the aux-sdk event union in
   aux/packages/aux-sdk/src/types.ts): new terminal_requested, terminal_decided, terminal_result (payloads in tasks.md
   'Events'); mission_created gains the optional fields sub_objectives (array of string) and roles (array of {name,
   does}). The schema-vs-PayloadFields test stays green.
2. Fleet kinds terminal.run (O2M, origin X, scope work) and terminal.out (M2O, origin X, scope work), the same shape as
   task.assign and task.result: schema/v1/fleet/kinds.json, schema/v1/fleet/payloads/{terminal.run,terminal.out}.json,
   the embedded copies under core/internal/fleet/schema/, the known-kind tables in core/internal/envelope/envelope.go.
   Kinds conformance tests stay green.
3. Core API (schema/v1/core-api.json and the method table in core/internal/api/api.go, permissions from tasks.md):
   term.run (aux) handled in core/internal/api/ui.go by one call into core/internal/term/term.go (`Runner.Run`, stub
   answering E_UNAVAILABLE \"term.run not built\"), and fleet.invites (aux) answered through a small interface the
   fleetd Runtime satisfies (core/internal/fleetd/invites_api.go, stub returning an empty list). main.go constructs
   term.New(...) with what T195 will need (policy engine, process launcher, accounts manager, stop store, ledger
   writer, redactor) and the api server config gains those fields. REAL code, not a stub: in the ledger.append handler
   (api.go, `case "ledger.append"` near line 947) the payload of every terminal_* event is passed through
   Server.Redact before it is written (the core does not redact event payloads today, only log lines and flight
   recorder snapshots; known vault secret values must never reach the ledger inside a typed command); ui_test.go proves
   it with a vault value inside a terminal_requested command.
4. fleetd: core/internal/fleetd/frontdoor_setup.go registers POST /ops/setup/provider (owner only, 503 stub answering
   \"provider setup not built\") inside setupRoutes; handleSetupInstallLine reads an optional \"label\" string and passes
   it as InviteInput.Label (new field in core/internal/fleetd/invite.go, ignored until T194).
5. Aux mission stubs with the final signatures from tasks.md: src/welcome/{welcome,providers,flow,api}.ts,
   src/assist/{assist,api}.ts, src/team/{team,api}.ts, src/terminal/{service,api}.ts, each dir with an index.ts,
   re-exported by the mission index; aux/packages/fleet/src/minion/terminal.ts (createTerminalHandler stub) exported
   from the fleet index. web/routes.ts parseCreateInput accepts and passes through the new create fields (tasks.md
   'HTTP shapes' POST /mission/api/missions: sub_objectives, roles and systems travel inside `fields`); that part is REAL
   code (web/types.ts and routes.ts); the aux-node createMission already forwards `fields` as it is.
6. aux-node: src/wire_ui_overlord.ts `wireUiOverlord({port, append, router, ledger, fleetStatus, runTurn, config,
   onError}): Disposer` and src/wire_ui_minion.ts `wireUiMinion({port, config, onError}): Disposer`, both no-ops, called
   once each from missions.ts (overlord, next to wireTailOverlord) and fleet.ts (minion branch, next to wireTailMinion).
   runTurn is the overlord agent turn function missions.ts already builds from wire_turns.ts.
7. schema/v1/aux-api.json: the routes of tasks.md 'HTTP shapes' (implemented false); scripts/api_compat.py passes.
8. Every stub carries the marker comment STUB(T2NN) naming its card; T215's accept greps that none is left.
Tests: the existing conformance, kinds, events, api, api_compat and aux suites stay green; the two ENTRY TEST files.
""",
  owns=("schema/v1/events.json, core/internal/events/events.go, aux/packages/aux-sdk/src/types.ts, schema/v1/fleet/kinds.json, "
        "schema/v1/fleet/payloads/terminal.run.json, schema/v1/fleet/payloads/terminal.out.json, core/internal/fleet/schema/kinds.json, "
        "core/internal/fleet/schema/payloads/terminal.run.json, core/internal/fleet/schema/payloads/terminal.out.json, "
        "core/internal/envelope/envelope.go, schema/v1/core-api.json, core/internal/api/api.go, core/internal/api/ui.go, "
        "core/internal/api/ui_test.go, core/internal/term/term.go, core/internal/fleetd/invites_api.go, "
        f"{FD}/frontdoor_setup.go, {FD}/invite.go, {CMD}/main.go, schema/v1/aux-api.json, {WE}/index.ts, {WE}/welcome.ts, "
        f"{WE}/providers.ts, {WE}/flow.ts, {WE}/api.ts, {AS}/index.ts, {AS}/assist.ts, {AS}/api.ts, {TM}/index.ts, {TM}/team.ts, "
        f"{TM}/api.ts, {TE}/index.ts, {TE}/service.ts, {TE}/api.ts, {M}/src/index.ts, {M}/src/web/routes.ts, "
        f"{M}/src/web/types.ts, {M}/src/ui.stubs.test.ts, {FL}/src/minion/terminal.ts, {FL}/src/index.ts, {AN}/src/wire_ui_overlord.ts, "
        f"{AN}/src/wire_ui_minion.ts, {AN}/src/missions.ts, {AN}/src/fleet.ts, {AN}/src/main.ts, {AN}/src/wire_services.ts"),
  accept=GOACC(["./internal/fleet/...", "./internal/envelope/...", "./internal/events/...", "./internal/api/...",
                "./internal/fleetd/...", "./cmd/trellisd/..."],
               pre=TESTF("schema/v1/fleet/payloads/terminal.run.json", "core/internal/api/ui_test.go",
                         M + "/src/ui.stubs.test.ts"),
               tail=" && python3 scripts/api_compat.py" + AUXTAIL(["@trellis/mission", "@trellis/fleet", "@trellis/aux-node"]))),

 dict(cid="T193", wave="15.0", core=190, pts={"UI-WELCOME": 2}, mockup=None,
  title="provider setup at the front door: AI key into the vault, provider profile in egress, hot reload, Nous host permitted for agents, claim link goes to Welcome",
  wired=("POST /ops/setup/provider is registered in setupRoutes (core/internal/fleetd/frontdoor_setup.go), mounted by "
         "the overlord front door that trellisd serve starts (core/cmd/trellisd/main.go -> fleetd overlord.go); the "
         "Welcome page (T202) posts to it through the browser; the agent's model calls then go /egress/<profile>/... "
         "through the api server main.go builds"),
  entry=("this card owns core/internal/fleetd/frontdoor_provider_test.go: the real front door mux with a fake owner "
         "login posts a key and the test reads the vault, the egress file and a model call through the egress "
         "handler against a loopback upstream"),
  body="""Read first: spec 015 design decision 2 and scenario 1; tasks.md 'HTTP shapes' (POST /ops/setup/provider);
core/internal/fleetd/frontdoor_setup.go (handleSetupAuthKey is the pattern: owner login by missionOwner, same-origin,
body cap, the key is written once and never echoed); core/internal/vault/vault.go (Put, Rotate, Use) and
core/cmd/trellisd/serve_vault.go (the running core's vault); core/internal/egress/config.go (Profile: base_url, secret,
header, scheme, model, provider, agents; Load, Parse) and egress.go (Handler.Refresh); core/cmd/trellisd/serve_egress.go
(egress.toml is loaded once at start: no reload exists); policy/default.cedar lines 19-35 (agents may reach only
api.anthropic.com, api.openai.com and *.trellis.internal through net.request, so a new provider host is DENIED today);
policy/golden/*.json and core/internal/policy/policy_test.go TestGoldenCases.
1. POST /ops/setup/provider {provider, base_url, api, model, key?, key_header?, key_scheme?} (replace the T192 stub; the
   page sends the values of its providers data entry, the route holds NO provider names): owner only; validates
   base_url as http(s)://host[/path]; writes the key with vault.Put (scope node, name provider.<provider>; Rotate
   when it exists); a call without key keeps the stored key and only changes the profile; the response is {ok, key_set}
   and never contains the key or any part of it; the key is not logged and not put in the ledger (the vault appends
   secret.changed itself).
2. Egress profile: write or replace the section [profile.<provider>] (base_url, secret = provider.<provider>, header
   and scheme from the request, model = true, provider = <provider>, agents = [\"*\"], timeout_s 120) in egress.toml
   atomically (temp file, rename, keep other sections byte for byte), then make the running handler use it without a
   restart: add egress.Handler.SetProfiles (or ReloadFrom) guarded by a lock, and call h.Refresh() so the redaction set
   includes the new key. serveEgress returns the handler: keep it reachable for the route through the fleetd canvas or
   setup state the same way other core objects reach fleetd (look at how SetCanvas is called from main.go).
3. Policy: add the provider hosts to permit-agent-core-net in policy/default.cedar: inference-api.nousresearch.com,
   generativelanguage.googleapis.com and openrouter.ai next to the two already there; add golden cases (permit for each
   new host at risk 1 to 3, still forbid for an unlisted host) and run TestGoldenCases. (Why: without it the agent's
   model call to the default provider is refused by policy.)
4. handleSetupClaim redirects to /mission/static/welcome.html instead of setup.html (the Welcome page is the first
   screen, spec 015 scenario 1); update its existing test.
5. GET /ops/setup/provider returns {provider, base_url, key_set} for the page to show 'key is stored' (never the key).
Tests: key stored in the vault and not present in any response, log line or ledger event of the test; a second call
without key keeps it; egress.toml has exactly one section per provider after two calls and the other sections are
unchanged; the handler serves a /egress/<provider>/chat call against a loopback upstream with the injected Authorization
header and no restart; non-owner login gets 403; the golden cases; the claim redirect.
""",
  owns=(f"{FD}/frontdoor_setup.go, {FD}/frontdoor_provider.go, {FD}/frontdoor_provider_test.go, {FD}/frontdoor_setup_test.go, "
        "core/internal/egress/config.go, core/internal/egress/egress.go, core/internal/egress/reload_test.go, "
        f"policy/default.cedar, policy/golden/provider-hosts.json, core/internal/policy/policy_test.go, {CMD}/serve_egress.go"),
  accept=GOACC(["./internal/fleetd/...", "./internal/egress/...", "./internal/policy/...", "./cmd/trellisd/..."],
               pre=TESTF("core/internal/fleetd/frontdoor_provider_test.go", "core/internal/egress/reload_test.go"))),

 dict(cid="T194", wave="15.0", core=100, pts={"UI-TEAM": 2}, mockup=None,
  title="labelled invites: a label on every install-line invite, which node used it, and the fleet.invites core method",
  wired=("fleet.invites is a core method in the api server main.go builds (api.go method table, T192) answering from the "
         "registry through the fleetd Runtime; the label comes in on POST /ops/setup/install-line (fleetd "
         "frontdoor_setup.go -> BuildInstallLine); the team service (T199) reads it through the aux core client"),
  entry=("this card owns core/internal/api/invites_rpc_test.go (fleet.invites over the real api server, startTestServer "
         "+ sendRPC) and core/internal/fleetd/invite_label_test.go (install-line with a label, then the node joins)"),
  body="""Read first: spec 015 design decision 5 and scenario 3; tasks.md 'Contracts' (fleet.invites);
core/internal/registry/registry.go (invites table at line 71, MintInvite line 339, ConsumeInvite line 356: used_by,
used_at, schema user_version migrations at the top); core/internal/fleetd/invite.go (BuildInstallLine, InviteInput,
InviteInput.Label added by T192); core/internal/fleetd/frontdoor_setup.go handleSetupInstallLine (reads label);
core/internal/fleetd/invites_api.go (T192 stub).
1. registry: migration adds a label column to invites (default empty; bump user_version the way the file does); new
   `MintInviteLabeled(ctx, ttl, label)` (MintInvite stays and calls it with an empty label); `Invites(ctx)` returns
   {label, state valid|used|expired, created_at, expires_at, used_by} for every invite, newest first, never the token
   or its hash.
2. BuildInstallLine mints with in.Label; the label is trimmed and at most 64 characters of [A-Za-z0-9._ -]; anything
   else is E_BAD_REQUEST.
3. fleet.invites (replace the T192 stub): result {invites: [{label, state, created_at, expires_at, node_id}]}, node_id
   = used_by; the node's registry state (pending|active) is joined in as node_state when the node exists.
Tests: a labelled invite lists as valid, then used with the joining node id after ConsumeInvite, expired after the
ttl (fake clock); unlabelled invites list with an empty label; the migration opens an existing database; the label
check; the two entry tests above.
""",
  owns=("core/internal/registry/registry.go, core/internal/registry/invites_test.go, core/internal/fleetd/invite.go, "
        "core/internal/fleetd/invite_label_test.go, core/internal/fleetd/invites_api.go, core/internal/api/invites_rpc_test.go"),
  accept=GOACC(["./internal/registry/...", "./internal/fleetd/...", "./internal/api/..."],
               pre=TESTF("core/internal/registry/invites_test.go", "core/internal/fleetd/invite_label_test.go",
                         "core/internal/api/invites_rpc_test.go"))),

 dict(cid="T195", wave="15.0", core=280, pts={"UI-TERM": 3}, mockup=None,
  title="term.run: one approved command on this machine as the agent account, under policy, output capped and redacted, recorded in the ledger",
  wired=("term.run is a core method in the api server trellisd serve builds (api.go method table, T192; main.go "
         "constructs term.New); the minion terminal handler (T201) calls it through the aux core client when "
         "terminal.run arrives, and the overlord terminal service (T200) calls it for the overlord's own machine"),
  entry=("this card owns core/internal/term/term_test.go (unit, fake launcher) and core/internal/api/term_rpc_test.go "
         "(term.run over the real api server, startTestServer + sendRPC: a permitted command, a forbidden one, the "
         "stop switch, the output cap)"),
  body="""Read first: spec 015 design decision 7 and scenario 6 (the terminal); tasks.md 'Contracts' (term.run,
terminal_result); core/internal/proc/proc.go (how a launch runs as the agent OS user: LaunchParams, supervisor.Spec,
the Launcher; kind agent only today); core/internal/supervisor/supervisor.go (Spec, Launch, ProcessLauncher);
core/internal/sandbox/sandbox.go (Wrap, WrapCommand: the sandbox view an agent runs in); core/internal/accounts/
accounts.go (agent users, WorkspacePath, HomePath); core/internal/policy/policy.go (Engine.Decide: permit, forbid,
ask); policy/default.cedar (exec.run rules, forbid-sensitive-paths); core/internal/stop/stop.go (Store.Guard: the stop
switch); core/internal/api/api.go line ~428 (Server.Redact) and how other handlers append ledger events
(ledger.Writer); aux/packages/tools/src/terminal.ts and policy.ts (what the agent's own shell tool asks the policy:
action exec.run, resource {path: workspace, argv: command}, risk 3).
1. core/internal/term/term.go (replace the stub): `Runner.Run(ctx, RunParams{RequestID, Command, ApprovedBy, Agent,
   TimeoutS, MaxBytes}) (RunResult, *errs.Error)` with defaults 60 s and 32768 bytes and hard maxima 300 s and 65536
   bytes. Order, each step a plain return: (a) the stop switch is set -> decision \"stopped\", nothing runs; (b)
   policy: Decide exec.run as the agent principal with resource {path: the agent workspace, argv: Command} and risk 3;
   forbid -> decision \"forbid\", nothing runs; ask -> permitted because the owner already approved this exact command
   (ApprovedBy must be a human:<login> principal, else E_BAD_REQUEST), recorded as decision \"ask_approved\"; permit ->
   \"permit\"; (c) run the command in the platform shell (/bin/sh -c, cmd /c on Windows) as the agent OS user, cwd the
   agent workspace, sandboxed like an agent launch, environment minimal (PATH, HOME, LANG; no TRELLIS_* variables and no
   token of any kind), stdout and stderr merged, killed with its whole process tree at the timeout; (d) the output is
   cut at MaxBytes (truncated true) and passed through the server redactor before it is returned; (e) the core
   appends ONE terminal_result event (tasks.md 'Events': request_id, exit_code, duration_ms, bytes, truncated,
   output_sha256 of the redacted output, decision, error) with the command NOT repeated and no output text in it.
   Refusals (stopped, forbid) append terminal_result too, with exit_code -1 and the decision.
2. No interactive terminal, no pty, no streaming: one command, one answer. The agent is the one named in the request,
   default the node's first agent; an unknown agent is E_BAD_REQUEST.
3. Windows: use the same supervisor Launcher path an agent launch uses on Windows. If a one-shot command as the agent
   account cannot be launched there without new platform code, implement the Linux path fully, make the Windows build
   return E_UNAVAILABLE \"terminal on Windows needs the agent launcher\", and say so in .sf/result.json (the orchestrator
   decides; spec 015 owner question 4).
4. api/ui.go handler: param validation (command 1..4096 characters, no NUL), the aux permission is already in the table.
Tests: a permitted echo returns its output and exit 0; a non-zero exit is reported; a forbid decision (a command
touching .ssh, from default.cedar) runs nothing and records forbid; ask is permitted only with a human approver;
the stop switch refuses; output over the cap is cut with truncated true; a secret value known to the redactor is
absent from the returned output and from the event; the event holds no command text and no output text; a fake
launcher in unit tests, the real launcher only where the Linux suites already use it (follow proc tests).
""",
  owns=("core/internal/term/term.go, core/internal/term/term_test.go, core/internal/term/run_unix.go, "
        "core/internal/term/run_windows.go, core/internal/api/ui.go, core/internal/api/term_rpc_test.go"),
  accept=GOACC(["./internal/term/...", "./internal/api/..."],
               pre=TESTF("core/internal/term/term_test.go", "core/internal/api/term_rpc_test.go"))),

 dict(cid="T196", wave="15.0", core=0, pts={"UI-WELCOME": 2, "UI-FLOW": 1}, mockup=None,
  title="welcome service: owner name, provider presets as data, model entry and overlord agent model written, flow state for the four screens",
  wired=("handleWelcome and handleFlow in mission/src/welcome/api.ts are added to the missions http() chain by T211 in "
         "aux-node/src/wire_ui_overlord.ts (called from missions.ts; chain main.ts -> startServices -> startMissions)"),
  entry="driven from the real entry by T211's aux-node/src/wire_ui_overlord.test.ts (GET and PUT /mission/api/welcome, GET /mission/api/flow through startMissions)",
  body="""Read first: spec 015 design decisions 1, 2 and 3 and scenarios 1 and 7; tasks.md 'HTTP shapes' (welcome, flow);
aux/packages/aux-node/src/config.ts (parseTomlSubset, loadModelsCatalog line 515 and ModelSpec line 22, loadAgentProfile,
rewriteAgentModel line 632, resolveAuxConfigDir: the atomic writers and how models.toml and agents/<agent>.toml look);
aux/packages/agent-runtime/src/types.ts (SupportedApi: anthropic-messages | openai-completions; DEFAULT_BASE_URLS);
core/e2e/e2e009/rig_test.go modelEgressConfig (the exact models.toml and agent file shapes the product reads);
aux/packages/mission/src/trust/modes.ts and trust/api.ts (how an aux service keeps small state next to the ledger).
1. welcome/providers.ts (replace the stub): the provider presets as DATA: an exported array of {id, label, base_url,
   api, key_header, key_scheme, models: [{id, label, context_window, max_output, cost}], default?: true}. First
   entry, default true: id nous, label \"Nous Research\", base_url https://inference-api.nousresearch.com/v1, api
   openai-completions, key_header Authorization, key_scheme Bearer, one model deepseek/deepseek-v4-flash-0731 (default
   for all of Trellis). Then anthropic (https://api.anthropic.com, anthropic-messages, x-api-key, bare), openai
   (https://api.openai.com/v1, openai-completions, Bearer), google (https://generativelanguage.googleapis.com/v1beta/openai,
   openai-completions, Bearer) and openrouter (https://openrouter.ai/api/v1, openai-completions, Bearer). Model lists
   for the four non-default providers hold only ids already named in this repository (grep models.toml fixtures and
   docs/spec first); the page also offers a free \"other model id\". No provider name appears in any other code path.
2. welcome/welcome.ts: `createWelcome({configDir, stateDir, now})`: get() -> {name, provider, model, base_url, api,
   done, providers}; save({name, provider, model, by}) validates against the presets (or a free model id), writes
   [model.<id>] into models.toml (provider, api, egress_profile = the provider id, context window, max output, costs,
   capabilities text and tools) keeping every other section, sets the model of the overlord agent profiles (the
   planner agent and the new assistant agent file, see T197) with rewriteAgentModel, stores {name, provider, model,
   by, at} in <aux state>/welcome.json and marks done. Before any save get() pre-fills provider and model from what
   models.toml and the planner agent profile already say (a machine set up before this sprint), with done false. The key is NOT handled here (it goes to the core, T193): get()
   returns nothing secret. Every write is atomic (temp file and rename).
3. welcome/flow.ts: `flowState({welcome, missions, team, machines})` -> {step, welcome_done, mission_id, team:{size,
   joined}, machines_online}: step is the first of welcome, mission, team that is not done, else operate; mission done =
   at least one mission exists; team done = at least one member joined.
4. welcome/api.ts: `handleWelcome(deps, req, res)` for GET and PUT /mission/api/welcome and GET /mission/api/flow
   (tasks.md shapes). The owner login for `by` comes from the proxied request as in trust/api.ts.
Tests (temp config dir, fake clock): save then get round trip; models.toml keeps unrelated sections and gets exactly one
section for the model on a second save; agent files rewritten; no secret field anywhere in any response; flow step for
the five states; the providers data has one default and every entry has a base_url; nous is the default and its model
is deepseek/deepseek-v4-flash-0731.
""",
  owns=f"{WE}/providers.ts, {WE}/welcome.ts, {WE}/flow.ts, {WE}/api.ts, {WE}/welcome.test.ts, {WE}/flow.test.ts, {WE}/api.test.ts",
  accept=AUXACC(["@trellis/mission"], pre=TESTF(WE + "/welcome.test.ts", WE + "/flow.test.ts", WE + "/api.test.ts"))),

 dict(cid="T197", wave="15.0", core=0, pts={"UI-ASSIST": 2}, mockup=None,
  title="assistant service: the real overlord agent answers the owner on the setup pages and proposes form changes he applies with one click",
  wired=("handleAssist in mission/src/assist/api.ts is added to the missions http() chain by T211 in "
         "aux-node/src/wire_ui_overlord.ts (called from missions.ts; main.ts -> startServices -> startMissions), with "
         "the runTurn that missions.ts builds from wire_turns.ts"),
  entry="driven from the real entry by T211's aux-node/src/wire_ui_overlord.test.ts (POST /mission/api/assist through startMissions with a scripted turn)",
  body="""Read first: spec 015 design decision 4 and scenario 2; tasks.md 'HTTP shapes' (assist); aux/packages/aux-node/
src/wire_turns.ts (the RunTurnFn the planner uses: chat.send then the streamed final message; session_id option);
aux/packages/mission/src/plan/turn.ts (planningPrompt, parsePlanReply: the JSON-only reply pattern and one repair
round); mission/src/chat/api.ts (the mission chat, which is a log and does NOT answer as an agent: this is new).
1. assist/assist.ts (replace the stub): `createAssist({runTurn, store, now, context})`: `ask({screen, text, form,
   mission_id, by})` builds one prompt from a fixed system text for the screen (mission, team, operate), the owner's
   text and the current form values (JSON); the agent has NO tools in this session (a dedicated agent profile
   `overlord-assist` with toolsets [] written by T196's save, session id `assist-<screen>[-<mission>]`); it must answer
   JSON only: {\"say\": \"...\", \"patch\": null | {...}} where patch is a partial form for that screen (tasks.md
   'HTTP shapes' assist patches). A reply that is not valid JSON becomes {say: the raw text, patch: null} after ONE
   repair round (as plan/turn.ts). The patch is only validated (known fields, types, lengths) and returned: the page
   applies it when the owner clicks Apply; the service never writes a mission, a team or a setting.
2. For screen operate the context adds a snapshot the service reads through an injected port (mission fields, plan
   steps with states, last 10 chat messages, machines online): the agent answers questions about the running mission
   and cannot act (acting stays on the existing cards).
3. History: every ask and reply is kept in <aux state>/assist.json per session (last 100), returned by GET; no model
   configured (welcome not done) -> E_UNAVAILABLE \"set up a model on the Welcome page first\", which the page shows
   as the agent's line.
4. assist/api.ts: `handleAssist(deps, req, res)` for POST and GET /mission/api/assist.
Tests with a scripted runTurn: a plain answer; a JSON answer with a patch is validated and returned; a non-JSON answer
is repaired once then returned as text; an unknown patch field is dropped; history order; the operate prompt contains
the snapshot; no-model error; the prompt never contains secrets (a grep test on the source for key, token and secret).
""",
  owns=f"{AS}/assist.ts, {AS}/api.ts, {AS}/assist.test.ts, {AS}/api.test.ts",
  accept=AUXACC(["@trellis/mission"], pre=TESTF(AS + "/assist.test.ts", AS + "/api.test.ts"))),

 dict(cid="T198", wave="15.0", core=0, pts={"UI-MISSION": 3}, mockup=None,
  title="mission model: sub objectives and roles reach the planner so it seeds the plan from them, systems map to the apps field",
  wired=("mission.create (aux-node/src/missions.ts, chain main.ts -> startServices -> startMissions) stores the new "
         "fields through Missions in mission/src/store/api.ts; the planner prompt is built by planMission when the "
         "runner plans; the create route (web/routes.ts, T192) passes the fields in"),
  entry=("this card owns aux/packages/mission/src/store/ui_fields.test.ts (create with the new fields, the projection, "
         "the planner prompt and a scripted plan reply through the real Missions and MissionStore) and "
         "aux/packages/aux-node/src/mission_ui_fields.test.ts (POST /mission/api/missions through startMissions)"),
  body="""Read first: spec 015 design decision 6 and scenario 2; tasks.md 'HTTP shapes' (POST /mission/api/missions);
mission/src/store/api.ts (MissionFields line 33, CreateParams, Missions.create), store/projection.ts and store/store.ts
(how mission_created fields are applied and read back), plan/parse.ts (MissionRecord, PlanContext, AppRecord, originOf,
allowedApps, missionPlan) and plan/turn.ts (planningPrompt, parsePlanReply), web/routes.ts parseCreateInput (T192 made
it pass the new fields through), plan/fanout.ts (planEdit: what a plan step needs: instruction, assignee, app_origin,
criterion_refs; only a planned mission can be edited) and aux-node/src/missions.ts createMission (fires planMission), schema/v1/events.json mission_created (the apps shapes: a web origin string or {app_id, name, source
web|desktop, origin|command}).
1. Store: sub_objectives (array of string) and roles (array of {name, does}) are stored as given on mission_created and
   returned by the projection and the read APIs next to objective and scope (`GET /mission/api/missions` and the
   mission record).
2. systems -> apps: new `systemsToApps(systems: string[])` in store/ui_fields.ts: a string starting http:// or
   https:// becomes a web app record with its origin; anything else (a folder path or an application name) becomes a
   desktop app record whose command is the string and whose app_id is a slug of it. Create takes `systems` (the
   Mission setup field) and appends the result to `apps` (an explicit apps array still works as today).
3. Seeding the plan: nothing new is appended at create. Today missions.ts createMission fires planMission right after
   mission.create (draft -> planned, one overlord agent turn); that stays. The seed is the planner prompt (item 4): the
   agent is told each sub objective needs at least one step, in order (no change to the reply shape or to
   parsePlanReply: the mission_planned schema stays as it is). The owner then edits the steps in the plan editor as today (plan_edit needs state planned: fanout.ts planEdit). Setting-up on the stage bar is
   the states draft and planned.
4. Planner: planningPrompt gains two optional blocks (only when present): `Sub objectives (each needs at least one
   step, in this order):` numbered, and `Roles (who is involved, for context):` one line each \"name: what they do\"; PlanContext.mission
   carries both arrays.
Tests: create with all the new fields reads them back; systemsToApps for a URL, a path and a name; the prompt contains
both blocks and omits them when empty; a scripted planner reply that covers both sub objectives is accepted and
leaves the mission planned; existing store, plan and kanban suites unchanged.
""",
  owns=(f"{M}/src/store/ui_fields.ts, {M}/src/store/api.ts, {M}/src/store/projection.ts, {M}/src/store/store.ts, "
        f"{M}/src/plan/parse.ts, {M}/src/plan/turn.ts, {M}/src/store/ui_fields.test.ts, {AN}/src/mission_ui_fields.test.ts"),
  accept=AUXACC(["@trellis/mission", "@trellis/aux-node"], pre=TESTF(M + "/src/store/ui_fields.test.ts", AN + "/src/mission_ui_fields.test.ts"))),

 dict(cid="T199", wave="15.0", core=0, pts={"UI-TEAM": 2}, mockup=None,
  title="team service: size and members, each member a machine with its own agent number, state from the labelled invites",
  wired=("handleTeam in mission/src/team/api.ts is added to the missions http() chain by T211 in "
         "aux-node/src/wire_ui_overlord.ts (called from missions.ts; main.ts -> startServices -> startMissions) with the "
         "overlord core client's fleet.invites and fleet.status"),
  entry="driven from the real entry by T211's aux-node/src/wire_ui_overlord.test.ts (GET and PUT /mission/api/team through startMissions)",
  body="""Read first: spec 015 design decision 5 and scenario 3; tasks.md 'HTTP shapes' (team) and 'Contracts'
(fleet.invites); aux/packages/mission/src/ops/machines.ts (how fleet.status nodes are read and normalised: states,
names); core/internal/fleetd/frontdoor_setup.go handleSetupInstallLine and handleSetupApprove (the owner's browser
mints the install line with the member's label and approves a pending node: aux never does either).
1. team/team.ts (replace the stub): `createTeam({stateDir, invites, fleetStatus, now})`: members are {member_id, name,
   agent_no}; stored in <aux state>/team.json; agent_no is the member's position, assigned once and never reused
   (\"Agent #3\" stays Agent #3 when #2 is removed). `list()` returns {size, members: [...member, state, node_id?,
   expires_at?]} where state comes ONLY from the labelled invites (label = member_id, newest wins) and the node: no
   invite -> not_sent; a valid invite -> request_sent; expired -> expired; used and the node pending -> pending
   (registered, waiting for the owner's OK); used and the node active -> joined. `save({members})` replaces the list:
   existing member_ids keep their agent_no, new members get the next number; a member that is not_sent, request_sent or
   expired may be removed; a pending or joined member may not (E_CONFLICT with a plain message).
2. team/api.ts: `handleTeam(deps, req, res)` for GET and PUT /mission/api/team; invites come from the core
   fleet.invites, nodes from fleet.status (both through deps).
Tests (fake core): the five states from fake invites and nodes; ids and agent numbers are stable across saves;
removing a joined member is refused; an empty team is valid; no invite token or install line is ever stored or
returned by this service.
""",
  owns=f"{TM}/team.ts, {TM}/api.ts, {TM}/team.test.ts, {TM}/api.test.ts",
  accept=AUXACC(["@trellis/mission"], pre=TESTF(TM + "/team.test.ts", TM + "/api.test.ts"))),

 dict(cid="T200", wave="15.0", core=0, pts={"UI-TERM": 2}, mockup=None,
  title="terminal service on the overlord: request, owner approval of every command, send to the chosen machine, result back, all in the ledger",
  wired=("handleTerminal in mission/src/terminal/api.ts is added to the missions http() chain by T211 in "
         "aux-node/src/wire_ui_overlord.ts (called from missions.ts; main.ts -> startServices -> startMissions); it "
         "sends terminal.run over the fleet port and receives terminal.out; for the overlord's own machine it calls "
         "term.run on its own core"),
  entry="driven from the real entry by T211's aux-node/src/wire_ui_overlord.test.ts (POST /mission/api/terminal, decide, result through startMissions with a fake fleet port)",
  body="""Read first: spec 015 design decision 7 and scenario 6; tasks.md 'HTTP shapes' (terminal), 'Events' and
'Contracts' (term.run, terminal.run, terminal.out); mission/src/trust/orders.ts and chat/api.ts (an owner decision as a
ledger-first aux action: append, then apply; actor human:<login>); aux/packages/aux-node/src/wire_trust_overlord.ts
(how an overlord wire file sends a fleet kind and ledger-appends through the core); mission/src/store/api.ts (AppendFn
and ulid); aux-sdk ledgerAppend.
1. terminal/service.ts (replace the stub): `createTerminal({append, sendRun, localRun, now, ttlMs = 120000})`:
   `request({node, command, by})` appends terminal_requested {request_id, node, command, by} through the core FIRST
   (the core redacts known vault secret values from terminal_* payloads on append, T192; also drop the command text from
   the in-memory row if the append fails), keeps a row {state: awaiting_approval, expires_at}; `decide({request_id, decision, by})` appends
   terminal_decided {request_id, decision approve|deny, by}; deny ends the row (state denied) and expiry appends terminal_decided {decision: expire, by: overlord} and ends it
   (state expired); nothing is sent in either case; approve sets running and sends terminal.run {request_id, command, approved_by, timeout_s} to the
   node over the fleet port (or calls localRun for the overlord's own node id); `onOut(msg)` takes terminal.out {request_id,
   exit_code, output, truncated, decision, error?} and finishes the row (done, refused when decision is forbid or
   stopped, failed on an error). Rows live in memory (the last 50) with the output of at most 32 KiB each; the ledger
   keeps only the three events (the core on the machine appends terminal_result). A row is decided once; a second
   approval or an approval by another login than the one who asked is E_CONFLICT. Only the signed-in owner login may
   request or decide (the proxied login, as trust/api.ts).
2. terminal/api.ts: `handleTerminal(deps, req, res)`: POST /mission/api/terminal, POST /mission/api/terminal/<id>/decide,
   GET /mission/api/terminal?after= (tasks.md shapes), and a `terminal` event on the existing SSE stream for each state
   change.
Tests (fake append, fake fleet port, fake clock): the three-event order; nothing is sent before approval; deny sends
nothing; expiry after ttl sends nothing; approve sends exactly one terminal.run with approved_by human:<login>; a
terminal.out finishes the row; a forbidden result shows as refused; second approval is E_CONFLICT; the in-memory output
is cut at 32 KiB; the node must be a known active machine (fleet status) or the overlord itself.
""",
  owns=f"{TE}/service.ts, {TE}/api.ts, {TE}/service.test.ts, {TE}/api.test.ts",
  accept=AUXACC(["@trellis/mission"], pre=TESTF(TE + "/service.test.ts", TE + "/api.test.ts"))),

 dict(cid="T201", wave="15.0", core=0, pts={"UI-TERM": 1}, mockup=None,
  title="terminal handler on a minion: terminal.run to the core term.run, terminal.out back",
  wired=("createTerminalHandler in fleet/src/minion/terminal.ts is registered by T212 in aux-node/src/wire_ui_minion.ts "
         "(called from fleet.ts startFleet, minion branch; main.ts -> startServices -> startFleet) on the minion's "
         "fleet message handler, and calls the node's own core term.run"),
  entry="driven from the real entry by T212's aux-node/src/wire_ui_minion.test.ts (terminal.run through startFleet on the in-memory hub, term.out comes back)",
  body="""Read first: spec 015 design decision 7; tasks.md 'Contracts' (terminal.run, terminal.out, term.run);
aux/packages/fleet/src/minion/ (index.ts, how update.ts and the task handlers receive fleet messages and answer
through the port; T169's update handler is the closest pattern); aux-sdk client (the core call helper the minion code
already uses).
1. fleet/src/minion/terminal.ts (replace the stub): `createTerminalHandler({core, send, agentName, onError})` returning
   `handle(msg)` for kind terminal.run {request_id, command, approved_by, timeout_s?}: calls core term.run
   {request_id, command, approved_by, agent: agentName, timeout_s} and answers with terminal.out {request_id, exit_code,
   output, truncated, decision, error?} over `send`. A core error (for example E_UNAVAILABLE) is answered as terminal.out
   with exit_code -1 and error set, never thrown, and never retried: a command runs at most once. A request_id already
   handled is ignored (replay of the same fleet message).
2. The handler never executes anything itself: no child_process import in this file (a test greps for it).
Tests with a fake core and a fake port: a permitted command answered; a core error answered as terminal.out; a
duplicate request_id answered once; approved_by passed through unchanged; no child_process.
""",
  owns=f"{FL}/src/minion/terminal.ts, {FL}/src/minion/terminal.test.ts",
  accept=AUXACC(["@trellis/fleet"], pre=TESTF(FL + "/src/minion/terminal.test.ts"))),

 # ================================================================ wave 15.1: pages (static, mostly agy)
 dict(cid="T202", wave="15.1", core=0, pts={"UI-WELCOME": 2}, mockup="1-welcome.html",
  title="Welcome page: how should I address you, provider, model, AI key, Continue",
  wired=("served by the mission web service at /mission/static/welcome.html (mission/src/web/routes.ts static mount, "
         "mounted by startMissions in aux-node/src/missions.ts, main.ts -> startServices); the overlord front door "
         "claim link (fleetd frontdoor_setup.go, T193) lands on it; it calls GET and PUT /mission/api/welcome and POST "
         "/ops/setup/provider"),
  entry=f"this card owns {MS}/welcome.test.mjs and {MU}/welcome.static.test.ts (the shim that runs it under the package test glob)",
  body="""Read first: spec 015 scenario 1 and design decisions 1 and 2; tasks.md 'HTTP shapes' (welcome, flow, POST
/ops/setup/provider); docs/ui-mockups-2026-11-25/1-welcome.html (content and layout only: a title Welcome, one card with
\"How should I address you?\", \"LLM model provider\", \"Model\" and Continue); aux/packages/mission/static/setup.html and
setup.mjs (the plain-ES-module, fake-fetch, textContent-only pattern, owner badge, and its tests setup.test.mjs);
aux/packages/mission/src/ops/setup.static.test.ts (the shim pattern for a static test).
1. static/welcome.html + welcome.css + welcome.mjs: one card: name input (\"How should I address you?\"), provider
   select filled from GET /mission/api/welcome providers (Nous Research first and selected), model select filled from the
   chosen provider's models plus an \"Other model id\" text entry, a password-type AI key input (no autocomplete, never
   pre-filled; when the key is already stored it shows \"A key is stored. Leave empty to keep it.\" and nothing else),
   and Continue. A small line under the provider shows its base URL (read only).
2. Continue: POST /ops/setup/provider {provider, base_url, api, model, key, key_header, key_scheme} (key omitted when
   empty), then PUT /mission/api/welcome {name, provider, model}, then go to the step GET /mission/api/flow names
   (usually /mission/static/mission-setup.html). Errors show in one aria-live line; the key input is cleared right after
   the first request whatever the outcome and the key is never written to the DOM, the console, localStorage or the
   URL.
3. When /mission/api/flow says welcome is done the page opens pre-filled (name, provider, model) so the owner can change
   the model later; it has the shared flow bar of T213 at the top (an element with id flow-slot, filled by flow-nav.mjs;
   leave it empty here).
4. static/welcome.test.mjs and src/ui/welcome.static.test.ts: the model list follows the provider; the key leaves the
   page only in the provider POST; the key is cleared; empty name blocked; Continue order (provider POST first, then
   PUT); a stored key shows the keep-it line; the page text goes through textContent.
""",
  owns=f"{MS}/welcome.html, {MS}/welcome.css, {MS}/welcome.mjs, {MS}/welcome.test.mjs, {MU}/welcome.static.test.ts",
  accept=AUXACC(["@trellis/mission"], pre=TESTF(MS + "/welcome.test.mjs", MU + "/welcome.static.test.ts"))),

 dict(cid="T203", wave="15.1", core=0, pts={"UI-MISSION": 3}, mockup="2-mission-setup.html",
  title="Mission setup page: main objective, sub objectives, user roles, systems, More details fold, assistant on the right",
  wired=("served by the mission web service at /mission/static/mission-setup.html (mission/src/web/routes.ts static mount, "
         "mounted by startMissions in aux-node/src/missions.ts, main.ts -> startServices); it posts POST "
         "/mission/api/missions (created by mission.create in aux-node/src/missions.ts) and mounts the assistant panel "
         "of T205"),
  entry=f"this card owns {MS}/mission-setup.test.mjs and {MU}/mission-setup.static.test.ts",
  body="""Read first: spec 015 scenario 2 and design decision 6; tasks.md 'HTTP shapes' (POST /mission/api/missions,
assist patches); docs/ui-mockups-2026-11-25/2-mission-setup.html (content and layout only: four numbered sections 1 Main
Mission Objective, 2 Sub Mission Objectives with + Add sub objective, 3 User Roles with + Add role, 4 Systems /
Applications with + Add system, a Next button, and the Agent Chat column on the right); aux/packages/mission/static/
index.html lines 38-127 and mission.mjs (the existing New mission form: field ids field-objective, field-area-asset,
field-scope, field-window-from/to/tz, criteria-input, app-source/app-id/app-target, constraint-input, interest-input,
goal-text, and how mission.mjs builds the create body: reuse its helpers by import, do not copy them).
1. static/mission-setup.html + .css + .mjs: left column the four sections as in the mockup; an auto-growing list for
   sub objectives (one text input per row, remove button), roles (name + what they do, remove), systems (one text per
   row, placeholder \"https://... or a folder or application name\", remove). Section 1 is a textarea; the goal text of
   the create call is the main objective.
2. A \"More details\" fold (closed by default; native details element) under section 4 holding today's fields with their
   existing ids and behaviour: area / asset, scope, working window (from, to, timezone), success criteria, constraints,
   interests.
3. Right column: the shared assistant panel (T205, `mountAssist(el, {screen: \"mission\", getForm, applyPatch})`): getForm
   returns the current form values; applyPatch fills the form from a patch {objective?, sub_objectives?, roles?,
   systems?}, replacing only the keys present.
4. Next: POST /mission/api/missions {text, fields: {objective, success_criteria, scope, area_asset, time_window,
   constraints, interests, sub_objectives, roles, systems}}; on success go to team.html (or the step
   GET /mission/api/flow names); a created mission id is remembered in sessionStorage only as the page's own id. An empty
   main objective blocks Next with one inline message. The page opens with the existing draft mission pre-filled when
   one exists (GET /mission/api/missions) and its Next then saves nothing new (it just moves on).
5. static/mission-setup.test.mjs and src/ui/mission-setup.static.test.ts: add and remove rows; the create body has the
   fields in the right places (the More details values included); systems and sub objectives are sent as arrays of
   trimmed non-empty strings; applyPatch fills only the keys given; Next with an empty objective is blocked.
""",
  owns=f"{MS}/mission-setup.html, {MS}/mission-setup.css, {MS}/mission-setup.mjs, {MS}/mission-setup.test.mjs, {MU}/mission-setup.static.test.ts",
  accept=AUXACC(["@trellis/mission"], pre=TESTF(MS + "/mission-setup.test.mjs", MU + "/mission-setup.static.test.ts"))),

 dict(cid="T204", wave="15.1", core=0, pts={"UI-TEAM": 2}, mockup="3-team.html",
  title="Team page: team size, one member and one machine with its own agent each, install line, request sent then joined",
  wired=("served by the mission web service at /mission/static/team.html (mission/src/web/routes.ts static mount, "
         "mounted by startMissions in aux-node/src/missions.ts, main.ts -> startServices); it calls GET and PUT "
         "/mission/api/team (T199), POST /ops/setup/install-line with a label and POST /ops/setup/approve/<node> "
         "(fleetd frontdoor_setup.go), and mounts the assistant panel of T205"),
  entry=f"this card owns {MS}/team.test.mjs and {MU}/team.static.test.ts",
  body="""Read first: spec 015 scenario 3 and design decision 5; tasks.md 'HTTP shapes' (team, install-line with
label); docs/ui-mockups-2026-11-25/3-team.html (content and layout only: 1 Team Size with - and + and the text
\"members + agents\", 2 Member & Agent Pairs: one row per member with a name field, the paired \"Agent #n\" and a
status badge, Next, the Agent Chat column); aux/packages/mission/static/setup.mjs (the Tailscale auth key step, the
install line with the OS tabs and the copy button, the live join list and the approve button: IMPORT its helpers
(deriveSteps, the fetch wrappers) instead of copying; if a helper you need is not exported, add the export in setup.mjs
and keep its tests green: setup.mjs and setup.test.mjs are on your owns line for that only).
1. static/team.html + .css + .mjs: team size counter (min 0), changing it adds or removes rows at the end (a joined or
   pending member's row cannot be removed: its - is disabled with a one-line reason). Each row: member name, \"Agent #n\"
   (agent_no from the service), a status badge from the service state: Not sent, Request sent, Joined - approve (pending,
   with an Approve button posting /ops/setup/approve/<node_id>), Joined, Expired; the badge text is the only difference
   in styling per state, no click-to-simulate.
2. \"Send request\" on a row: first make sure the Tailscale auth key exists (the step of setup.mjs, shown once at the top
   of the page only while GET /ops/setup says none is stored), then POST /ops/setup/install-line {os, label: member_id}
   and show the line with the OS tabs and Copy under that row, with the line's expiry. (A member is a machine: the owner
   runs the line on that member's computer; there is no email.)
3. The member list is saved with PUT /mission/api/team on name blur and on size change; the page polls GET
   /mission/api/team every 3 seconds (the interval of the existing join list) so Request sent turns into Joined without
   a reload.
4. Right column: the shared assistant panel (T205, screen team, patch {size?, members?: [{name}]}). Next goes to the
   step GET /mission/api/flow names (operate.html).
5. static/team.test.mjs and src/ui/team.static.test.ts: size counter and rows; badges for the five states; Send request
   posts the label and shows the line; polling flips Request sent to Joined; Approve posts for a pending member; removing a
   joined member is blocked.
""",
  owns=(f"{MS}/team.html, {MS}/team.css, {MS}/team.mjs, {MS}/team.test.mjs, {MU}/team.static.test.ts, {MS}/setup.mjs, "
        f"{MS}/setup.test.mjs"),
  accept=AUXACC(["@trellis/mission"], pre=TESTF(MS + "/team.test.mjs", MU + "/team.static.test.ts"))),

 dict(cid="T205", wave="15.1", core=0, pts={"UI-ASSIST": 2}, mockup="2-mission-setup.html",
  title="assistant panel: the Agent Chat column on the right, real replies, Apply suggestion, same module on three pages",
  wired=("mission-setup.mjs, team.mjs and operate.mjs (served by startMissions in aux-node/src/missions.ts, main.ts -> "
         "startServices) import mountAssist; the panel calls GET and POST /mission/api/assist (T197, mounted by T211)"),
  entry=f"this card owns {MS}/assist-panel.test.mjs and {MU}/assist-panel.static.test.ts",
  body="""Read first: spec 015 design decision 4 and scenario 2; tasks.md 'HTTP shapes' (assist: shapes and patches);
docs/ui-mockups-2026-11-25/2-mission-setup.html (the Agent Chat column: a header \"Agent Chat\" with a status dot, a
message list, one input and Send; the mockup answers with canned text, the real one does not); aux/packages/mission/
static/chat.mjs (mountChat: DOM pattern, SSE handling, textContent only) and chat.css.
1. static/assist-panel.mjs + assist-panel.css: `mountAssist(el, {screen, missionId?, getForm, applyPatch, fetch?, doc?})`:
   loads GET /mission/api/assist?screen=&mission_id= (history), renders owner and agent lines, Send posts {screen, text,
   form: getForm(), mission_id}; while waiting it shows a quiet \"thinking\" line and disables Send; the status dot is
   green when the last call succeeded, amber while waiting, red on an error.
2. When a reply carries a patch the agent line gets an \"Apply suggestion\" button; clicking it calls applyPatch(patch)
   once (then the button reads \"Applied\") and does NOT submit anything: the owner still presses the page's own Next.
3. The error E_UNAVAILABLE (no model set up) shows as an agent line with a link to welcome.html; any other error shows the
   message and keeps the input text.
4. Plain ES module, textContent only, ember tokens, no page of its own (the three pages host it).
5. static/assist-panel.test.mjs and src/ui/assist-panel.static.test.ts: history render; send flow and the thinking line;
   Apply calls applyPatch once with the patch; no submit; the unavailable line; the error keeps the typed text.
""",
  owns=f"{MS}/assist-panel.mjs, {MS}/assist-panel.css, {MS}/assist-panel.test.mjs, {MU}/assist-panel.static.test.ts",
  accept=AUXACC(["@trellis/mission"], pre=TESTF(MS + "/assist-panel.test.mjs", MU + "/assist-panel.static.test.ts"))),

 dict(cid="T206", wave="15.1", core=0, pts={"UI-OPERATE": 3}, mockup="4-operation.html",
  title="Operation page: stage bar, mission picker, Stop, main canvas, second canvas, terminal slot, assistant, approvals and audit kept",
  wired=("served by the mission web service at /mission/static/operate.html (mission/src/web/routes.ts static mount, "
         "mounted by startMissions in aux-node/src/missions.ts, main.ts -> startServices); it mounts the stage bar "
         "(T208), the terminal panel (T209), the assistant (T205), the Stop control and the approvals and audit tabs "
         "through ops.mjs, and frames /canvas/ with the embed mode of T207"),
  entry=f"this card owns {MS}/operate.test.mjs and {MU}/operate.static.test.ts",
  body="""Read first: spec 015 scenario 4 and design decisions 8 and 9; docs/ui-mockups-2026-11-25/4-operation.html
(content and layout only: Main Canvas with an Open control, Terminal, Canvas 2 with an Open control, Agent Chat on the
right); aux/packages/mission/static/index.html and mission.mjs (the mission picker, the New mission button, the
mission-state pill, #mode-slot, #stop-slot), ops.mjs (what the operations modules mount), tabs-live.mjs (the live pane
list and focusPaneOnCanvas), tabs-approvals.mjs, audit-tab.mjs, recommend-card.mjs, confirm-card.mjs, change-card.mjs,
stop.mjs (mountStop), counts.mjs (alerts): what to KEEP; this page is the operating screen, the old /mission/ page stays
as it is.
1. static/operate.html + .css + .mjs, top to bottom: header bar (brand, mission picker with Refresh and \"New mission\"
   linking to mission-setup.html, the mission-state pill, the stage bar slot #stage-slot (T208 fills it), the owner badge,
   #stop-slot filled by mountStop). Left area, a two-by-two grid: Main Canvas, Canvas 2, Terminal (#terminal-slot, T209
   fills it), and a Mission panel (the plan board of kanban.mjs). Right column: the assistant (screen operate, mission
   id = the picked mission). Below the grid a drawer with the tabs Approvals, Alerts, Audit and Findings through the
   existing tab registry (ops.mjs and tabs.mjs), so approval, confirm, recommendation and change cards still show where
   the owner works.
2. Canvases: each is a card with a pane picker (the panes of the picked mission from the same source tabs-live.mjs uses,
   labelled node and app title, plus \"No pane\") and a frame whose src is /canvas/?pane=<node>%00<pane>&embed=1 (T207
   makes the canvas honour it); Main Canvas defaults to the first live pane, Canvas 2 to the second or none; the choice
   is remembered per mission in sessionStorage. No pane: the card says \"No pane is open for this mission yet\".
3. Mission picker: GET /mission/api/missions, remembers the picked mission, the page reads it from ?mission= first.
4. static/operate.test.mjs and src/ui/operate.static.test.ts (fake DOM, fake fetch): the layout slots exist; the picker
   loads and remembers; a canvas frame src is built from the pane choice; Canvas 2 differs from Main by default; the
   Stop, mode, approvals and audit slots are mounted; a mission without panes shows the empty line.
""",
  owns=f"{MS}/operate.html, {MS}/operate.css, {MS}/operate.mjs, {MS}/operate.test.mjs, {MU}/operate.static.test.ts",
  accept=AUXACC(["@trellis/mission"], pre=TESTF(MS + "/operate.test.mjs", MU + "/operate.static.test.ts"))),

 dict(cid="T207", wave="15.1", core=0, pts={"UI-OPERATE": 1}, mockup="4-operation.html",
  title="canvas embed mode: /canvas/?pane=<node>%00<pane>&embed=1 selects that pane and hides the page chrome so two canvases can sit in one page",
  wired=("the canvas app (aux/packages/canvas/static/app.mjs) is served by the overlord front door /canvas/ "
         "(fleetd canvas.go, started by trellisd serve) and by the aux canvas socket; the Operation page (T206) frames it "
         "twice; today chat.mjs canvasHref builds ?pane= and nothing reads it"),
  entry=f"this card owns {CV}/static/lib/embed.test.mjs (pane query parsing and the embed switch under the package test glob)",
  body="""Read first: spec 015 scenario 4 design decision 8; aux/packages/canvas/static/app.mjs (the pane picker option
value is `<node_id>\\0<pane_id>`; how the page selects and opens a pane), index.html (header, #pane-picker), app.css;
aux/packages/mission/static/chat.mjs canvasHref and tabs-live.mjs focusPaneOnCanvas (who builds the link); the canvas
README (aux/packages/canvas/static/README.md).
1. static/lib/embed.mjs: `parseEmbed(search)` -> {pane: {node, pane} | null, embed: boolean} from ?pane= (accepts the
   %00-joined `<node>\\0<pane>` the picker uses and a bare pane id, picking the node from the pane list when only the id
   is given) and &embed=1.
2. app.mjs: at start, after the pane list loads, select the pane parseEmbed names (when present) exactly as if the owner
   picked it; with embed true add class `embed` to the body: app.css hides the header, the pane picker and the side
   panel in that mode and lets the pane view fill the frame; the lease and input controls stay (the owner can still take
   over a pane from the frame).
3. Without the query the page behaves exactly as today.
4. static/lib/embed.test.mjs: parse cases (both pane forms, embed on and off, nothing); the body class is set; the
   existing canvas tests stay green.
""",
  owns=f"{CV}/static/lib/embed.mjs, {CV}/static/lib/embed.test.mjs, {CV}/static/app.mjs, {CV}/static/app.css, {CV}/static/index.html",
  accept=AUXACC(["@trellis/canvas"], pre=TESTF(CV + "/static/lib/embed.test.mjs"))),

 dict(cid="T208", wave="15.1", core=0, pts={"UI-OPERATE": 1}, mockup="4-operation.html",
  title="stage bar Setting-up, Apprentice, Operator, Supervisor: Apprentice is the Advisor mode renamed in the UI, Setting-up is a mission before Start",
  wired=("mountStageBar is mounted into #stage-slot by operate.mjs (T206), served by startMissions in aux-node/src/missions.ts "
         "(main.ts -> startServices); it reads and sets the mode through the existing GET and POST /mission/api/<id>/mode "
         "of aux-node/src/wire_trust_overlord.ts"),
  entry=f"this card owns {MS}/stage-bar.test.mjs and {MU}/stage-bar.static.test.ts; the rename is covered by the existing {MS}/mode.test.mjs, which this card updates",
  body="""Read first: spec 015 design decision 9 and scenario 4; aux/packages/mission/static/mode.mjs (MODES, MODE_LABELS,
MODE_DESCRIPTIONS, normalizeMode, the mode chip and the control) and mode.test.mjs; docs/ui-mockups-2026-11-25/
4-operation.html header (the four stage names); specs/012-trust-modes/spec.md (what each mode does: unchanged).
1. Rename in the UI only: the stored and wire value stays \"advisor\" (events, API, tests, the policy rules); only the
   label and wording change: MODE_LABELS.advisor = \"Apprentice\" and MODE_DESCRIPTIONS.advisor keeps its meaning (agents
   observe and draft; you execute every action); every visible string, aria label and test expectation in mode.mjs and
   mode.test.mjs follows. Do NOT rename the value anywhere else; a grep test asserts the source still uses \"advisor\" as
   the wire value.
2. static/stage-bar.mjs + stage-bar.css: `mountStageBar(el, {missionId, fetch, doc, onChange})` shows four stages in the
   order Setting-up, Apprentice, Operator, Supervisor with the current one marked. `stageOf(mission, mode)` -> \"setting_up\"
   when the mission state is draft or planned (before Start), else the mode (advisor/operator/supervisor). Clicking Apprentice, Operator or
   Supervisor posts the mode through the existing mode route (the SOP picker of mode.mjs stays where it is); Setting-up is
   not clickable (it is where a draft or planned mission is; Start moves it out) and is shown disabled with the tooltip \"Starting
   the mission leaves Setting-up\".
3. A mission that has started but has no mode yet shows Operator (the default of mode.mjs normalizeMode).
4. static/stage-bar.test.mjs and src/ui/stage-bar.static.test.ts: the four stages in order; stageOf for draft, planned,
   running and each mode; a click posts the wire value (advisor for Apprentice); Setting-up does nothing; the updated mode.test.mjs.
""",
  owns=f"{MS}/stage-bar.mjs, {MS}/stage-bar.css, {MS}/stage-bar.test.mjs, {MU}/stage-bar.static.test.ts, {MS}/mode.mjs, {MS}/mode.test.mjs",
  accept=AUXACC(["@trellis/mission"], pre=TESTF(MS + "/stage-bar.test.mjs", MU + "/stage-bar.static.test.ts"))),

 dict(cid="T209", wave="15.1", core=0, pts={"UI-TERM": 2}, mockup="4-operation.html",
  title="Terminal panel: machine picker, command line, every command waits for the owner's Run, output and ledger id",
  wired=("mountTerminal is mounted into #terminal-slot by operate.mjs (T206), served by startMissions in "
         "aux-node/src/missions.ts (main.ts -> startServices); it calls POST /mission/api/terminal, POST "
         "/mission/api/terminal/<id>/decide and GET /mission/api/terminal (T200, mounted by T211)"),
  entry=f"this card owns {MS}/terminal.test.mjs and {MU}/terminal.static.test.ts",
  body="""Read first: spec 015 design decision 7 and scenario 6; tasks.md 'HTTP shapes' (terminal);
docs/ui-mockups-2026-11-25/4-operation.html (the Terminal card: a dark output area with a $ prompt line; the mockup is
simulated in the browser, ours is real); aux/packages/mission/static/confirm-card.mjs and tabs-approvals.mjs (how an
owner confirmation looks and posts); stop.mjs (the stop state: the panel is disabled while the stop switch is set).
1. static/terminal.mjs + terminal.css: `mountTerminal(el, {fetch, doc, getMachines})`: a machine select (online machines
   from GET /mission/api/machines, the overlord itself included, default the first minion), a line input with the $
   prompt, and a scrolling log; the input placeholder says \"Every command waits for your OK and is recorded. Do not type secrets.\". Pressing Enter does NOT run anything: it posts the command and shows the log line
   \"<machine>$ <command>\" with two buttons, Run and Cancel, and the text \"waits for your OK\" (the confirmation is the
   approval: one command, one click, no remembered approval, no 'always').
2. Run posts /decide approve, Cancel posts deny; the line then shows running, then the output (preformatted,
   textContent, at most 32 KiB, a \"cut\" note when truncated), the exit code and the duration; refused results show the
   decision in plain words (\"refused by policy\", \"stopped\"); an unanswered line expires after 2 minutes (state from the
   service).
3. The log follows GET /mission/api/terminal and the `terminal` SSE event; history survives a reload (the service keeps
   the last 50). Up and Down walk the typed history of this page. While the stop switch is set the input is disabled with
   the line \"Stopped\".
4. static/terminal.test.mjs and src/ui/terminal.static.test.ts: Enter posts but does not run; Run approves exactly once;
   Cancel denies; output and exit code render; refused and expired states; truncated note; the machine select sends the
   chosen node; stop disables the input; output is inserted with textContent.
""",
  owns=f"{MS}/terminal.mjs, {MS}/terminal.css, {MS}/terminal.test.mjs, {MU}/terminal.static.test.ts",
  accept=AUXACC(["@trellis/mission"], pre=TESTF(MS + "/terminal.test.mjs", MU + "/terminal.static.test.ts"))),

 dict(cid="T210", wave="15.1", core=0, pts={"UI-TERM": 1}, mockup=None,
  title="Audit tab rows for the terminal: request, owner decision and result of every command",
  wired=("the Audit projection (mission/src/trust/audit.ts) is fed by the missions ledger cursor in aux-node/src/missions.ts "
         "(main.ts -> startServices -> startMissions) and served through wire_trust_overlord.ts; audit-tab.mjs renders it"),
  entry=("this card owns aux/packages/mission/src/trust/terminal_audit.test.ts (terminal events through the real audit "
         "projection and handler) and the existing static audit-tab.test.mjs it extends"),
  body="""Read first: spec 015 scenario 6; tasks.md 'Events'; mission/src/trust/audit.ts (how the rows are projected and
paged, row kinds, filters, the export), trust/api.ts (GET /mission/api/<id>/audit and the export), static/audit-tab.mjs
and audit-tab.test.mjs (what a row shows); docs/spec/05-design.md 3.2 only if a field name is unclear.
1. audit.ts: terminal_requested, terminal_decided and terminal_result become audit rows of kind terminal (not tied to a
   mission: they show in every mission's audit and in the unscoped audit export), with the time, the machine, the actor
   (human:<login> for requested and decided, the machine's agent account for the result), the command (from
   terminal_requested only), the decision and, for the result, the exit code and the output size; request_id joins the
   three into one row that moves requested -> approved or denied -> done.
2. audit-tab.mjs: render that row (one line: time, machine, `command`, decision, exit code), filterable by the kind
   terminal.
3. The row never contains command output (the ledger does not hold it).
Tests: three events join into one row in order; a denied command ends at denied; a result without a request (replicated
late) still shows; the tab renders the row; existing audit tests unchanged.
""",
  owns=f"{M}/src/trust/audit.ts, {M}/src/trust/terminal_audit.test.ts, {MS}/audit-tab.mjs, {MS}/audit-tab.test.mjs",
  accept=AUXACC(["@trellis/mission"], pre=TESTF(M + "/src/trust/terminal_audit.test.ts"))),

 # ================================================================ wave 15.2: wiring and the live scenario
 dict(cid="T211", wave="15.2", core=0, pts={"UI-FLOW": 2}, mockup=None,
  title="overlord wiring: welcome, flow, assist, team and terminal services in the missions chain, terminal.out received, assistant agent profile written",
  wired=("wireUiOverlord in aux-node/src/wire_ui_overlord.ts is called from startMissions in aux-node/src/missions.ts "
         "(chain main.ts -> startServices -> startMissions, next to wireTailOverlord) and chains the four handlers into "
         "the missions http()"),
  entry=f"this card owns {AN}/src/wire_ui_overlord.test.ts: every route answers through startMissions with a fake core, a scripted turn and an in-memory fleet port (not 503)",
  body="""Read first: spec 015 design decisions 1, 4, 5, 7; tasks.md 'HTTP shapes'; aux/packages/aux-node/src/
wire_tail_overlord.ts and wire_trust_overlord.ts (the finished wiring pattern: deps, router chaining, ledger feed,
Disposer) and their tests wire_tail_overlord.test.ts, wire_trust_overlord.test.ts; missions.ts (where the runTurn is
built and wireUiOverlord is already called by T192); the merged T196 to T201 .sf/result.json notes are pasted below by
the orchestrator when it releases this card (everything you need is in this body).
1. Fill wireUiOverlord: create the welcome service (config dir and state dir from the missions config), the flow
   function (missions list, team list, fleet status), the assist service with the runTurn, the team service with the core
   client's fleet.invites and fleet.status, the terminal service with the core ledger append, the fleet port send of
   terminal.run and the local runner (the overlord's own core term.run); chain handleWelcome, handleAssist, handleTeam,
   handleTerminal into the missions http() like wireTailOverlord does; subscribe terminal.out on the fleet port to
   onOut; publish the `terminal` SSE event.
2. The overlord's assistant agent profile `overlord-assist` (persona text, role, toolsets []) is created on first start
   if it does not exist, with the model of the planner agent (the Welcome save keeps it in step, T196).
3. A failure of any one service is reported through onError and leaves the others mounted.
4. schema/v1/aux-api.json: implemented true for the welcome, flow, assist, team and terminal routes; scripts/api_compat.py
   passes.
Tests (aux-node/src/wire_ui_overlord.test.ts): GET /mission/api/flow, GET and PUT /mission/api/welcome, POST
/mission/api/assist, GET and PUT /mission/api/team, POST /mission/api/terminal then decide approve then a terminal.out
from the fake port finishing the row, each through the real startMissions; wireUiOverlord is called exactly once; a
service that throws at start leaves the others answering.
""",
  owns=f"{AN}/src/wire_ui_overlord.ts, {AN}/src/wire_ui_overlord.test.ts, schema/v1/aux-api.json",
  accept=AUXACC(["@trellis/aux-node", "@trellis/mission"], pre=TESTF(AN + "/src/wire_ui_overlord.test.ts"),
                tail=" && python3 scripts/api_compat.py")),

 dict(cid="T212", wave="15.2", core=0, pts={"UI-TERM": 1}, mockup=None,
  title="minion wiring: terminal.run handled on every minion, answered with terminal.out",
  wired=("wireUiMinion in aux-node/src/wire_ui_minion.ts is called from startFleet's minion branch in "
         "aux-node/src/fleet.ts (chain main.ts -> startServices -> startFleet, next to wireTailMinion) and registers "
         "the terminal handler on the minion's fleet message intake"),
  entry=f"this card owns {AN}/src/wire_ui_minion.test.ts: terminal.run through startFleet's minion branch on the in-memory hub with a fake core, term.out comes back",
  body="""Read first: spec 015 design decision 7; aux/packages/aux-node/src/wire_tail_minion.ts and
wire_trust_minion.ts with their tests (the finished minion wiring pattern: how a fleet kind reaches a handler and how
the minion answers); fleet.ts (the minion branch and the message dispatch); fleet/src/minion/terminal.ts (T201).
1. Fill wireUiMinion: build createTerminalHandler with the node's core client, the fleet send function and the agent
   name from the aux config (the node's first agent), register it for the kind terminal.run, return a Disposer that
   unregisters it.
2. A node with no agent configured answers terminal.out with an error \"no agent on this machine\" instead of dropping the
   request.
Tests: terminal.run reaches the handler through startFleet and a fake core's term.run is called with the approved_by of the
message; terminal.out is sent back; no-agent error answer; wireUiMinion called once; the dispose unregisters.
""",
  owns=f"{AN}/src/wire_ui_minion.ts, {AN}/src/wire_ui_minion.test.ts",
  accept=AUXACC(["@trellis/aux-node", "@trellis/fleet"], pre=TESTF(AN + "/src/wire_ui_minion.test.ts"))),

 dict(cid="T213", wave="15.2", core=0, pts={"UI-FLOW": 1}, mockup=None,
  title="pages wiring: flow bar on the four pages, root and old first-run page forward by state, new pages served",
  wired=("mission/src/web/routes.ts (the static mount and the /mission redirect, mounted by startMissions in "
         "aux-node/src/missions.ts, main.ts -> startServices) serves the four pages and sends /mission and "
         "/mission/static/setup.html to the step GET /mission/api/flow names"),
  entry=f"this card owns {M}/src/web/ui_pages.test.ts: the real web router serves each page, redirects by flow state, and ships the flow bar",
  body="""Read first: spec 015 design decision 1 and scenario 7; mission/src/web/routes.ts (the /mission redirect at line
~375, the static mount at ~482, serveStaticFile) and static-page.test.ts; static/setup.html and setup.mjs (the first-run
page: owner, Tailscale auth key, install line, join list, Ready for operations); the four new pages (welcome, mission-setup,
team, operate; each has an empty element id flow-slot).
1. static/flow-nav.mjs + flow-nav.css: `mountFlowNav(el, {current, fetch})`: a thin bar with the four steps Welcome,
   Mission, Team, Operate (links to the four pages), the current one marked, steps not done yet shown quietly but still
   clickable (the owner may go back and forth), filled from GET /mission/api/flow. Add the bar to the four pages by
   importing it in each page's module (small edits in welcome.mjs, mission-setup.mjs, team.mjs, operate.mjs: the only
   change you make in them) and the old setup.html shows it too.
2. routes.ts: GET /mission and GET /mission/ serve the old Mission page only when a mission exists and welcome is done,
   else answer 302 to /mission/static/<welcome|mission-setup|team|operate>.html by the flow step; the overlord root
   keeps working as before (fleetd sends the claim link to welcome.html since T193). The old /mission/ page stays
   reachable at /mission/static/index.html for any link that points at it.
3. setup.html stays as the legacy first-run page (the Team page uses its pieces); its Ready button text and behaviour
   stay, and it gets a link \"Back to the new flow\" to welcome.html. Nothing is removed.
Tests: each of the four pages and flow-nav.mjs is served with the right content type; /mission redirects by flow state
(no welcome, welcome without mission, mission without team, all done) with a fake flow; the flow bar renders the four
steps and marks the current one (static test through the shim src/ui/flow-nav.static.test.ts).
""",
  owns=(f"{M}/src/web/routes.ts, {M}/src/web/ui_pages.test.ts, {MS}/flow-nav.mjs, {MS}/flow-nav.css, {MS}/flow-nav.test.mjs, "
        f"{MU}/flow-nav.static.test.ts, {MS}/welcome.mjs, {MS}/mission-setup.mjs, {MS}/team.mjs, {MS}/operate.mjs, "
        f"{MS}/setup.html"),
  accept=AUXACC(["@trellis/mission"], pre=TESTF(M + "/src/web/ui_pages.test.ts", MS + "/flow-nav.test.mjs"))),

 dict(cid="T214", wave="15.2", core=0, pts={"UI-E2E": 3}, mockup=None,
  title="e2e009 UI-flow subtests on the live rig: welcome, mission setup, team, operate, a terminal command approved and ledgered",
  wired=("core/e2e/e2e009 drives the real overlord and the two minions installed from the product's own install lines "
         "(trellis-boot -> trellisd serve and fleetd, aux main.ts) over HTTP and the tailnet; nothing in-process (e2e009 drive)"),
  entry=f"this card owns {E9}/ui_flow_test.go; the real run is the orchestrator's",
  body="""Read first: spec 015 scenarios 1 to 6 and 8; core/e2e/e2e009 (rig_test.go modelEgressConfig and the rig
set-up, scenarios_test.go S1 to S6, trust_modes_test.go M1 to M4 and fleet_tail_test.go F1 to F6 as the pattern for
subtests that run after the existing ones and switch nothing back), scripts/e2e009.sh (--dry), docs/e2e009.md.
1. core/e2e/e2e009/ui_flow_test.go, subtests run after M and F:
   U1 Welcome: GET /mission/api/flow says step welcome; POST /ops/setup/provider (provider nous, the scripted upstream's
   base URL in place of the real host, key test-key) then PUT /mission/api/welcome; the key is in the vault list
   (secret.list shows the name, never the value), absent from every response and from the ledger; egress.toml has the
   profile; a model call through /egress/nous reaches the scripted upstream with the injected Authorization header.
   U2 Mission setup: POST /mission/api/assist (scripted reply with a patch) returns the patch; POST /mission/api/missions with
   a main objective, two sub objectives, one role and one system (the env app origin): the mission goes draft -> planned,
   its plan has two steps, the planner prompt (read from the scripted turn) holds the roles and sub objectives.
   U3 Team: PUT /mission/api/team with two members; mint an install line with a label per member through POST
   /ops/setup/install-line; GET /mission/api/team shows request_sent, then, once the rig's minions join with those lines,
   pending and, after POST /ops/setup/approve/<node>, joined, with Agent #1 and #2.
   U4 Operate: the stage is Setting-up while the mission is planned and the mode after Start; set Apprentice (wire value advisor)
   and back to Operator; GET /mission/api/<id>/mode agrees.
   U5 Terminal: POST /mission/api/terminal {node: minion 1, command: an echo of a marker} -> awaiting_approval and
   NOTHING ran (the marker is absent from the minion); decide deny on a second command -> nothing ran; decide approve ->
   done with the marker in the output and exit 0; the overlord ledger has terminal_requested, terminal_decided and (by
   replication) terminal_result for each, command text only in the first, no output text anywhere; a command that
   touches a forbidden path is refused with decision forbid and exit -1; with the stop switch set the next command is
   refused with decision stopped.
2. Reuse the rig and scripted model; the app stays generic (TRELLIS_E2E_APP_ORIGIN). scripts/e2e009.sh, e2e009-win.sh
   and e2e009.ps1 pass TRELLIS_E2E_UI_FLOW through; docs/e2e009.md gets a 'ui flow' section (what each subtest proves, how
   to run, the Windows lane list from spec.md).
Tests: the accept below (vet under both OS and tags, the runner's --dry); the live run is the orchestrator's.
""",
  owns=(f"{E9}/ui_flow_test.go, {E9}/rig_test.go, {E9}/scenarios_test.go, {E9}/testdata/ui-flow.json, scripts/e2e009.sh, "
        f"scripts/e2e009-win.sh, scripts/e2e009.ps1, docs/e2e009.md"),
  accept=(TESTF(E9 + "/ui_flow_test.go") + E2EVET(["e2e009"]) + " && bash scripts/e2e009.sh --dry && "
          "grep -q 'ui flow' docs/e2e009.md && echo accept-ok")),

 # ================================================================ wave 15.3: finish
 dict(cid="T215", wave="15.3", core=0, pts={}, mockup=None,
  title="finish: no wave-0 stub left, the flow proven wired from main.ts and from trellisd main.go end to end, implemented flags, owner guide, size and notes",
  wired=("aux-node/src/ui_wiring.test.ts boots the real main.ts wiring (as main_wiring.test.ts does) on an overlord and a "
         "minion config; core/cmd/trellisd/ui_wiring_test.go drives provider setup, fleet.invites and term.run through "
         "trellisd main.go run() and serve"),
  entry=f"this card owns {AN}/src/ui_wiring.test.ts and {CMD}/ui_wiring_test.go",
  body="""Read first: tasks.md 'HTTP shapes'; the merged T192-T214 .sf/result.json notes are pasted below by the
orchestrator when it releases this card (everything you need is in this body).
1. No stub left: the accept line greps that no STUB(T192..T215) marker is left in aux/packages, core, packaging or
   scripts; if one is, the card that owned it did not finish: name it in .sf/result.json and stop (do not fill it).
2. aux/packages/aux-node/src/ui_wiring.test.ts: through the same entry functions main.ts calls (startPanes, startServices
   with the overlord and the minion branch, fake core and an in-memory fleet port between them): GET /mission/api/flow,
   /mission/api/welcome, /mission/api/team and /mission/api/terminal answer (not 503) through the real router; POST
   /mission/api/terminal then approve reaches the minion's fake core term.run and the result comes back; the four
   pages are served; wireUiOverlord and wireUiMinion are each called exactly once.
3. core/cmd/trellisd/ui_wiring_test.go: run() serve on a temp state (as tail_wiring_test.go does): POST /ops/setup/provider
   through the front door stores the key, fleet.invites and term.run answer through the real api server (term.run on a
   forbidden command is refused, not a stub error).
4. docs/ui-flow.md (plain words, for the owner): the four screens, what each field does, where the AI key lives (the
   vault, never shown again), the terminal rule (every command waits for your OK and is written in the audit with who
   approved it), what Apprentice means (it is the old Advisor mode), what is not built yet (list from spec.md 'Not in
   this sprint').
5. scripts/core_size_budget.json is NOT edited; run `bash scripts/core_size.sh` and put the measured numbers in
   .sf/result.json notes (the orchestrator updates the Obsidian codemap notes for the changed routes, units and config
   keys in the same hand-off).
""",
  owns=f"{AN}/src/ui_wiring.test.ts, {CMD}/ui_wiring_test.go, docs/ui-flow.md",
  accept=(TESTF("docs/ui-flow.md", AN + "/src/ui_wiring.test.ts", CMD + "/ui_wiring_test.go") + NOSTUB +
          " && python3 scripts/api_compat.py && " +
          GOACC(["./cmd/trellisd/..."], tail=AUXTAIL(["@trellis/aux-node", "@trellis/mission", "@trellis/fleet", "@trellis/canvas"])))),
]

FORBIDDEN = re.compile(r"\b(owns|accept|repo|spec|base):", re.I)
# app-agnostic: no customer app, neighbour service or demo address named in a card
APP_NAMES = re.compile(r"god'?s.?eye|gev\b|10\.33\.93\.72|4173|hermes|squads|mission.control", re.I)
WIRE_POINTS = re.compile(r"main\.ts|main\.go|fleetd|trellisd|e2e00\d drive")
TESTFILE = re.compile(r"(\.test\.(ts|mjs)|_test\.go|scripts/test_[a-z_]+\.py)$")
# entry-point files: only the contracts card (wave 0) and the cards named here may own them
ENTRY_FILES = {f"{AN}/src/main.ts": {"T192"}, f"{AN}/src/fleet.ts": {"T192"}, f"{AN}/src/missions.ts": {"T192"},
               f"{AN}/src/wire_services.ts": {"T192"}, f"{AN}/src/wire_ui_overlord.ts": {"T192", "T211"},
               f"{AN}/src/wire_ui_minion.ts": {"T192", "T212"}, f"{CMD}/main.go": {"T192"},
               f"{M}/src/web/routes.ts": {"T192", "T213"}}

# Builder split: t3-agy takes the self-contained static pages (no core, no schema, no entry-point file), one card in
# three; core, services, the terminal, wiring, the e2e and the contracts card stay on t3-claude.
AGY_CARDS = {"T202", "T203", "T204", "T205", "T206", "T207", "T208", "T209"}
CLAUDE_ONLY = {"T192", "T193", "T194", "T195", "T196", "T197", "T198", "T199", "T200", "T201", "T210", "T211",
               "T212", "T213", "T214", "T215"}
AGY_BAD_OWNS = re.compile(r"(^|,\s*)(core/|packaging/|scripts/|schema/)")


def who(c):
    return "t3-agy" if c["cid"] in AGY_CARDS else WHO


def cap(core):
    return int(round(core * 1.25 / 10.0)) * 10 if core else 0


def is_ui(c):
    return "/static/" in c["owns"]


def done_of(c):
    return DONE["15.0+"] if (c["wave"] == "15.0" and c["cid"] != "T192") else DONE[c["wave"]]


def body_of(c):
    b = TOP.format(owns=c["owns"], accept=c["accept"]) + HEAD.format(
        cid=c["cid"], wave=c["wave"], title=c["title"], done=done_of(c), cap=cap(c["core"]), core=c["core"]) + c["body"]
    b += f"\nWIRED AT (real entry point): {c['wired']}.\n"
    b += f"ENTRY TEST (drives this card's code from that entry point): {c['entry']}.\n"
    if c.get("mockup"):
        b += (f"\nMOCKUP: the owner's mockup docs/ui-mockups-2026-11-25/{c['mockup']} gives the content and the layout; "
              f"read it once, do not copy its CSS.\n")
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
    assert ids == [f"T{n}" for n in range(FIRST, FIRST + len(ids))], ids  # continues after sprint 14 (T169-T189; T190-T191 free)
    assert CARDS[0]["wave"] == "15.0" and CARDS[0]["cid"] == "T192", "the contracts card is first"
    assert [c for c in CARDS if c["wave"] == "15.0"][0] is CARDS[0], "contracts card first in wave 0"
    waves = [c["wave"] for c in CARDS]
    assert waves == sorted(waves, key=float), "cards listed in wave order"
    assert set(waves) == {"15.0", "15.1", "15.2", "15.3"}, waves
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
        later = re.findall(r"T\d\d\d", ent)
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
        # static page cards: every UI test file has its shim under the package glob (src/**/*.test.ts)
        if c["cid"] in AGY_CARDS and c["cid"] != "T207":
            assert any("/src/ui/" in p and p.endswith(".static.test.ts") for p in owned), (c["cid"], "static test shim missing")
        assert sum(c["pts"].values()) <= 8, c["cid"]
        for s in c["pts"]:
            assert s in STORIES, (c["cid"], s)
        if is_ui(c) and c["cid"] not in {"T192", "T210", "T213"} and c["cid"] != "T207":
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
    # parallel cards of a wave own disjoint files; T192 merges alone before the rest of wave 15.0 is created
    for w in sorted({c["wave"] for c in CARDS}):
        paths = [(c["cid"], p.strip()) for c in CARDS if c["wave"] == w and c["cid"] != "T192" for p in c["owns"].split(",")]
        for i, (a, p) in enumerate(paths):
            for b, q in paths[i + 1:]:
                if a == b:
                    continue
                pp, qq = p.rstrip("*").rstrip("/"), q.rstrip("*").rstrip("/")
                assert not (pp == qq or (p.endswith("**") and q.startswith(pp + "/")) or
                            (q.endswith("**") and p.startswith(qq + "/"))), (w, a, p, b, q)
    # wave 0 owns every stub that a later card fills: the finish card's stub grep has something to find
    stubbed = {"term.go", "welcome.ts", "providers.ts", "flow.ts", "assist.ts", "team.ts", "service.ts", "terminal.ts",
               "wire_ui_overlord.ts", "wire_ui_minion.ts", "invites_api.go"}
    w0 = {p.strip().rsplit("/", 1)[-1] for p in CARDS[0]["owns"].split(",")}
    assert stubbed <= w0, ("wave 0 must create every stub", stubbed - w0)
    for c in CARDS:
        if c["cid"] in CLAUDE_ONLY:
            assert who(c) == "t3-claude", (c["cid"], "core/services/terminal/wiring stay on claude")
        if c["cid"] in AGY_CARDS:
            assert c["core"] == 0 and not AGY_BAD_OWNS.search(c["owns"]), (c["cid"], "agy only for static page cards without core, packaging, scripts or schema files")
            assert not any(p.strip() in ENTRY_FILES for p in c["owns"].split(",")), (c["cid"], "agy owns no entry-point file")
    assert AGY_CARDS | CLAUDE_ONLY == set(ids) and not AGY_CARDS & CLAUDE_ONLY, "every card has one builder rule"
    agy = sum(1 for c in CARDS if who(c) == "t3-agy")
    assert 0.25 <= agy / len(CARDS) <= 0.35, agy  # owner: roughly one third on agy
    core = sum(c["core"] for c in CARDS)
    assert CORE_NOW + HEADROOM_14 + core * OVERRUN < CORE_CEILING, ("core ceiling at the overrun", CORE_NOW + core * OVERRUN)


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
        st = ", ".join(f"{k} {v}" for k, v in c["pts"].items()) or ("contracts" if c["cid"] == "T192" else "finish")
        print(f"| {c['cid']} | {c['wave']} | {who(c)} | {sum(c['pts'].values())} | {st} | "
              f"{c['core']} / {cap(c['core'])} | {c.get('mockup') or '-'} |")
    print(f"| **Total** | | | **{t['points']}** | | **{t['core_estimate']} / {t['core_caps']}** | |")
    print()
    print("| Story | Points left (cards) |")
    print("|---|---|")
    for s, (p, pl, left) in STORIES.items():
        print(f"| {s} | {left} |")
    print(f"| **Total** | **{sum(v[2] for v in STORIES.values())}** |")
    print()
    for w, d in t["waves"].items():
        print(f"- wave {w}: {len(d['cards'])} cards ({', '.join(d['cards'])}), {d['points']} points, {d['core']} core lines")
    print(f"- builders: {len(t['agy_cards'])} of {t['cards']} cards on t3-agy ({', '.join(t['agy_cards'])}), "
          f"share {t['agy_share']}")
    print(f"- points: {t['points']} (new owner stories, counted from what the code does not do yet; plan.md 'Evidence')")
    print(f"- core: estimate {t['core_estimate']} (caps {t['core_caps']}), at x{OVERRUN} {t['core_at_overrun']}; "
          f"now {t['core_now']}, projected {t['projected']} (plus up to {HEADROOM_14} still to come from the sprint-14 cards) "
          f"of ceiling {t['ceiling']}")
    print(f"- deferred: {', '.join(t['deferred']) or 'none'}")


# Cards listed here stay in the plan but are never created by --create (owner deferrals). Empty for sprint 15.
DEFERRED: set = set()
DEFERRED_NOTE = ""


def create(wave, topic):
    rc = run_card_mod()
    only = set(ARGS[ARGS.index("--only") + 1].split(",")) if "--only" in ARGS else None
    skip = set(ARGS[ARGS.index("--skip") + 1].split(",")) if "--skip" in ARGS else set()
    for c in [c for c in CARDS if c["wave"] == wave]:
        if (only is not None and c["cid"] not in only) or c["cid"] in skip:
            continue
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
