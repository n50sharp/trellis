"""Kheira v1.2.0 factory cards: memory down (R206) and housekeeping (R207).
Cheng 11 Dec (verbatim): R206 "Create a new V1.2.0 list first. 1) Remediate the Kheira codebase to reduce the overall memory
requirement down. Currently it taking over 7Gbyte RAM." R207 "I think it important to house keep the codebase. Take the size of
the codebase for every future version." / "Track the size".
Measured (Ryzen, read-only, research/v1.2/02-memory.md): trellisd alone holds 7.5 GB private of 8.4 GB for all Kheira processes;
aux-node 0.4-0.6 GB and ~1.5 CPU cores at idle; 3 idle agent-runtimes ~100 MB each. Plan and ranking: research/v1.2/00-plan.md;
housekeeping lists: research/v1.2/01-housekeeping.md (harness).
Written by ChiefEngineer (card t_d58ffa47), DRY RUN by default. Nothing here creates a card unless --create is given.
Usage: python3 scripts/v120_cards.py [--wave=N] [--only=key,key] [--md]     dry run: parse check + table (--md: markdown)
       python3 scripts/v120_cards.py --create --wave=N                       create ONE wave (orchestrator)
Waves 5-11 (keys n1-n53, card t_6af10328): the thermo-nuclear clean-up, Cheng 12 Dec "remove all the unnecessary checks and
slop"; behaviour unchanged; design and ranking in research/v1.2/03-thermo-nuclear.md; `after` completed by _autolink().
Order: the two meters (m0a, m0b) are in wave 1 so every later card proves its saving with the same 'mem' log line.
No two cards of one wave own the same file (asserted); cards that share a file are chained by `after` across waves.
"""
import fnmatch, importlib.util, json, os, re, subprocess, sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.join(os.path.dirname(os.path.dirname(HERE)), "trellis")  # the trellis repo
CREATE = "--create" in sys.argv
sys_argv0 = list(sys.argv)
spec = importlib.util.spec_from_file_location("v0111", os.path.join(REPO, "scripts/v0111_cards.py"))
sys.argv = ["x"]; m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
sys.argv = sys_argv0
P = "aux/packages"
LEARN = ".trail/learnings/**"
ST = f"{P}/mission/static/"
COMMON = m.COMMON.replace("docs/v0111-plan.md and ", "").replace("The evidence per item is in the owner's", "The owner's")
REUSE = ("\n\nREUSE FIRST (owner rule from day one): before writing new code, look for the same thing in Hermes Agent "
         "(/home/ngom/.hermes/hermes-agent), in pi (aux/node_modules/@earendil-works/) and in Kheira itself (trail ask: never add a "
         "second copy). Every commit carries one trailer line per source, e.g. \\\"Reuse: aux-sdk atomic_file.ts -> <your file>\\\" or "
         "\\\"Reuse: none - <searched> - <why it does not fit>\\\".")
D = "/home/ngom/fleet-workspaces/trellis-harness/"
PLAN = D + "research/v1.2/00-plan.md"
MEM = D + "research/v1.2/02-memory.md"
HK = D + "research/v1.2/01-housekeeping.md"
A1, A2, A3 = (D + "research/v1.2/appendix/" + f for f in ("A1-ts-dead-code.md", "A2-go-dead-code.md", "A3-test-duplicates.md"))
B1, B2 = D + "research/v1.2/appendix/B1-trellisd-memory-code.md", D + "research/v1.2/appendix/B2-aux-process-model.md"
PROBE = "bash " + D + "research/v1.2/mem-probe.sh ryzen <label>"
V120 = ("\n\nv1.2.0 RULES (every card): R206 memory down, R207 housekeeping. Your design file is named in the steps (if it is not "
        "readable on your machine, the steps here are complete). No behaviour change the owner can see unless a step says so; "
        "nothing slows a chat reply (R200). Every card PROVES its effect with a number: the unit test named below, and the "
        "measurement line named in 'Measure' that the orchestrator reads after the v1.2.0 install with " + PROBE + " (read-only "
        "probe) and the 'mem' log lines. HOUSEKEEPING: a new test case goes into the module's main test file; never add a new "
        "<module>_<card>.test.ts unless this card names it in owns. Test globs: agent-runtime, aux-node, memory, tools, skills and "
        "cli run only flat src/*.test.ts; mission runs src/**/*.test.ts (a static *.test.mjs needs a *.static.test.ts bridge under "
        "mission/src). Anything you add (timer, log line, option) is wired in the live path in a file this card owns; if that needs a "
        "file you do not own, stop and say so in the handoff.")
TN = D + "research/v1.2/03-thermo-nuclear.md"
TNRULE = ("\n\nTHERMO-NUCLEAR RULES (every n-card, Cheng 12 Dec): SAME BEHAVIOUR. First pin today's behaviour with tests that pass on "
          "the OLD code and still pass after; then delete complexity (do not just move it); no new option, flag or mode. Quote `wc -l` "
          "of the owned product files before/after in the handoff. A new test case goes into the module's main test file unless this "
          "card names a new test file. Test globs: agent-runtime, aux-node, memory, tools, skills, cli run only flat src/*.test.ts; "
          "mission runs src/**/*.test.ts (a static *.test.mjs needs a *.static.test.ts bridge under mission/src). Import across "
          "packages by @trellis/<pkg>, never ../../<pkg>/src. Evidence and line numbers (approximate, re-check with trail): " + TN +
          " item named in step 1.")
COMMON_TN = COMMON + REUSE + TNRULE
COMMON = COMMON + REUSE + V120
F = "/home/ngom/.local/bin/kheira-accept"  # Cheng 5 Dec: card checks run on Ryzen (WSL)
GO = "bash /home/ngom/trellis-demo/ryzen-test.sh . go"  # core: gofmt, vet linux+windows, go test, on Ryzen
MEMLINE = ("The 'mem' line (same shape in trellisd, aux-node and agent-runtime; one info line every 5 min and once at start, msg "
           "'mem'): proc, rss_mb, heap_mb (Go HeapInuse / V8 heapUsed), sys_mb (Go Sys / V8 heapTotal+external), cpu_pct over the "
           "window, plus the per-process fields named in the card. No owner text, no secret.")


def ACC(*pkgs, go=False, py=None):
    parts = ([GO] if go else []) + ([F + " " + " ".join(f"--filter @trellis/{p}" for p in pkgs) + " test"] if pkgs else [])
    parts += [f"python3 -I {py}"] if py else []
    return " && ".join(parts) + " && echo accept-ok"


def TR(*qs):
    return "Find the code with Trail (shell): " + "; ".join(qs) + "."


TESTS1ST = "Tests first, each failing before the change. Run the unit tests the way your brief says (Ryzen only)."
AN, AR, ME, MI = f"{P}/aux-node/src/", f"{P}/agent-runtime/src/", f"{P}/memory/src/", f"{P}/mission/src/"
MS = f"{P}/mission/static/"
C = "core/"
CI = "core/internal/"
CT = "core/cmd/trellisd/"
MERGE = ("Merge, do not rewrite: move every test() into the keep file with its title VERBATIM (card ids in titles stay, CHANGELOG "
         "greps them), share one copy of the rig/boot helper, delete the dropped files. Proof in the handoff: on Ryzen run the "
         "package suite before and after with --test-reporter=spec; the sorted list of test titles is identical and the pass count "
         "equal (paste both counts and the diff of the title lists, which must be empty); plus node --test "
         "--experimental-test-coverage before/after: no product line loses coverage. Lines saved: quote `wc -l` before/after. ")

CARDS = [
 # ------------------------------------------------------------------ wave 1: meters + independent fixes
 dict(key="m0a", who="t3-claude", pts=3, wave=1, after=[],
  title="v1.2.0 M0a memory meter in trellisd: one 'mem' line every 5 min (Go heap, idempotency cache, subscribers)",
  owns=[CT + "mem_meter.go", CT + "mem_meter_test.go", CT + "main.go", CI + "api/api.go", CI + "api/idem_stats_test.go",
        CI + "live/service.go", CI + "fleetd/ops.go", LEARN],
  accept=ACC(go=True),
  steps=["Why: R206. trellisd holds 7.5 GB private on Ryzen (" + MEM + " section 1) and has no pprof, no MemStats, no limit, so "
         "nothing proves which part holds it. This meter is the instrument every later card measures with. " +
         TR("trail skeleton core/cmd/trellisd/main.go", "trail ask 'runServe serve loop start goroutine log'",
            "trail ask 'idempotencyLRU put cache'", "trail ask 'live Subscribe subs fleetd Runtime Subscribe'"),
         MEMLINE + " trellisd fields: heap_inuse_mb, heap_sys_mb, heap_released_mb, next_gc_mb, num_gc, goroutines, gomemlimit_mb "
         "(debug.SetMemoryLimit(-1) read-back), idem_entries, idem_bytes (sum of cached result bytes), live_subs, fleet_subs.",
         "api.go: add Server.CacheStats() (entries, bytes) under the existing lock. live/service.go and fleetd/ops.go: add "
         "SubscriberCount(). runServe starts the meter goroutine on the same context (stops on shutdown).",
         "No behaviour change. The line goes where trellisd's other info lines go (the log doctor reads). Measure: after install "
         "the probe still shows trellisd's rss, and the 'mem' line gives heap_inuse_mb vs rss_mb: the baseline every later card "
         "compares with.", TESTS1ST],
  test="mem_meter_test.go: the meter writes one 'mem' line at start with every field named and numbers >= 0; idem_stats_test.go: "
       "3 calls with request_id -> CacheStats entries 3 and bytes = sum of the result sizes",
  out="any fix (cards m1-m4); aux side (m0b)."),
 dict(key="m0b", who="t3-agy", pts=2, wave=1, after=[],
  title="v1.2.0 M0b memory meter in aux-node: 'mem' line every 5 min (rss, heap, CPU, core RPCs per method)",
  owns=[AN + "mem_meter.ts", AN + "mem_meter.test.ts", AN + "main.ts", f"{P}/aux-sdk/src/client.ts", LEARN],
  accept=ACC("aux-node", "aux-sdk"),
  steps=["Why: R206. aux-node is 0.4-0.6 GB and burns ~1.5 CPU cores at idle on Ryzen (main thread 60 %, 4 V8 worker threads "
         "~25 % each = garbage collection; " + MEM + " section 2). " +
         TR("trail skeleton aux/packages/aux-node/src/main.ts", "trail skeleton aux/packages/aux-sdk/src/client.ts",
            "trail ask 'aux-node logger info line'"),
         MEMLINE + " aux-node fields: rss_mb, heap_used_mb, heap_total_mb, external_mb, array_buffers_mb (process.memoryUsage), "
         "cpu_pct (process.cpuUsage delta), elu (performance.eventLoopUtilization over the window), rpc_per_min (all core calls) "
         "and rpc_top: the 5 methods with the most calls in the window, each 'method:calls:kB received'.",
         "aux-sdk client.ts: count calls and received bytes per method (a Map of small counters, reset by the meter each window); "
         "export a stats() reader. No other change. Measure: the 'mem' line at idle on Ryzen names the busiest core methods "
         "(the baseline for m5a/m5b) and cpu_pct.", TESTS1ST],
  test="mem_meter.test.ts: with a fake clock and a fake client, one 'mem' line at start and one after 5 min; rpc_top lists the "
       "busiest method first with calls and kB; counters reset after each line",
  out="agent-runtime's own line (card m7); any fix."),
 dict(key="m4", who="t3-agy", pts=2, wave=1, after=[],
  title="v1.2.0 M4 embedded NATS limits (pending 8 MiB, write deadline 2 s, JetStream memory 64 MiB) + front-door idle timeouts",
  owns=[CI + "natsx/server.go", CI + "natsx/limits_test.go", CI + "fleetd/frontdoor_tls.go", CI + "fleetd/frontdoor_timeouts_test.go",
        LEARN],
  accept=ACC(go=True),
  steps=["Why: R206, suspect 4 and 5 of " + B1 + ": natsx/server.go:103-118 sets no MaxPending (default 64 MiB per client), no "
         "WriteDeadline, no JetStreamMaxMemory (default 75 % of RAM); the front-door servers set only ReadHeaderTimeout. " +
         TR("trail skeleton core/internal/natsx/server.go", "trail skeleton core/internal/fleetd/frontdoor_tls.go"),
         "natsx: MaxPending 8 MiB, WriteDeadline 2 s, JetStreamMaxMemory 64 MiB (all streams are FileStorage, so this only caps "
         "memory storage). Keep MaxPayload as it is (live frames are up to 512 KiB).",
         "frontdoor_tls.go: IdleTimeout 60 s and ReadTimeout 30 s on each server. NO WriteTimeout: the canvas reverse proxy streams "
         "frames (FlushInterval -1) and a WriteTimeout would cut every God's Eye stream. Also delete the unused `once` field "
         "(staticcheck U1000). Measure: trellisd heap_inuse_mb in the 'mem' line with God's Eye open on effibit01 for 1 h "
         "(orchestrator), before/after.", TESTS1ST],
  test="limits_test.go: natsx.Start options carry the three limits; a subscriber that sleeps while 300 KiB frames are published "
       "for 5 s is cut as a slow consumer and server memory stays under 16 MiB for it; frontdoor_timeouts_test.go: an idle keep-alive "
       "conn is closed after IdleTimeout (short value in test), a streaming response longer than ReadTimeout still completes",
  out="frame sizes, JetStream stream config."),
 dict(key="m7", who="t3-claude", pts=3, wave=1, after=[],
  title="v1.2.0 M7 agent-runtime: keep at most 8 sessions in memory (LRU, saved first) + its own 'mem' line",
  owns=[AR + "loop.ts", AR + "session_lru.test.ts", AR + "main.ts", LEARN],
  accept=ACC("agent-runtime"),
  steps=["Why: R206. Each agent-runtime keeps every session it ever touched (sessions, provenanceTables, checkpointers maps, "
         "agent-runtime/src/loop.ts:465-470) with the whole transcript, until the process exits; peaks 192-583 MB on Ryzen "
         "(" + B2 + " suspect 6). " + TR("trail skeleton aux/packages/agent-runtime/src/loop.ts",
                                          "trail ask 'checkpointer save session transcript resume'", "trail ask 'sessions.set sessions.delete'"),
         "First prove how a session comes back after a process restart (checkpointer / ledger). Then: an LRU of 8 sessions in "
         "memory; evicting = the same path as a clean stop for that one session (saved first, then the three map entries go). The "
         "next turn on an evicted session reloads it the same way a restart does. Never evict a session with a running turn.",
         MEMLINE + " agent-runtime fields: agent, sessions_in_memory, evictions. Measure: probe peak_ws_mb and rss of each "
         "agent-runtime after a day with missions, before/after.", TESTS1ST],
  test="session_lru.test.ts: 10 sessions -> 8 in memory; a turn on evicted session 1 sees its earlier messages (same history as "
       "before eviction); a session with a running turn is never evicted; the 'mem' line shows sessions_in_memory 8",
  out="idle stop of the whole process (m6); compaction."),
 dict(key="m9", who="t3-agy", pts=1, wave=1, after=[],
  title="v1.2.0 M9 embedder: ONNX runtime with 1 thread and loaded on the first embed, not at aux start",
  owns=[ME + "minilm.ts", ME + "minilm.test.ts", LEARN],
  accept=ACC("memory"),
  steps=["Why: R206. MiniLM (23 MB model) + onnxruntime load at aux-node start and the session uses intraOpNumThreads "
         "min(4, cores) (memory/src/minilm.ts:132-137) for a 384-d model. " + TR("trail skeleton aux/packages/memory/src/minilm.ts"),
         "intraOpNumThreads 1, interOpNumThreads 1; create the session on the first embed() call (one shared promise, so two "
         "concurrent first calls load it once). Same vectors as before. Measure: aux-node rss in the probe right after an aux start "
         "(before any recall) and threads count, before/after.", TESTS1ST],
  test="minilm.test.ts: creating the embedder loads nothing; first embed loads once even with 2 concurrent calls; options carry "
       "1 thread; a fixed sentence gives the same vector as before (cosine > 0.9999)",
  out="the model choice; FTS/vector storage."),
 dict(key="h1", who="t3-agy", pts=2, wave=1, after=[],
  title="v1.2.0 H1 delete 5 dead TS files nothing imports (fast/report, fast/slots, cli logs, electron, prefix_divergence)",
  owns=[MI + "fast/report.ts", MI + "fast/report.test.ts", MI + "fast/slots.ts", MI + "fast/slots.test.ts",
        f"{P}/cli/src/logs.ts", f"{P}/cli/src/logs.test.ts", f"{P}/cli/src/logs_groups.test.ts",
        f"{P}/pane/src/desktop/electron.ts", f"{P}/pane/src/desktop/electron.test.ts", AR + "prefix_divergence.ts",
        AR + "prefix_stable.test.ts", LEARN],
  accept=ACC("mission", "cli", "pane", "agent-runtime"),
  steps=["Why: R207. " + HK + " section 1.1 rows 1-5 (proof per row in " + A1 + "): no product file imports these; only their own "
         "tests do. 1,200 product lines + ~740 test lines.",
         "Before deleting each file re-check: `git grep -n <basename>` over the whole repo (core/, scripts/, aux/) and `trail callers` "
         "on its exports; if anything other than its own tests uses it, keep it and say so in the handoff.",
         "prefix_stable.test.ts: delete only the divergedAt/requestPieces cases; keep the rest.", TESTS1ST],
  test="the four package suites pass; `git grep -n -E 'fast/report|fast/slots|desktop/electron|prefix_divergence|cli/src/logs'` "
       "finds no import",
  out="memory/src/eval.ts and tools/src/skill_checkup.ts (kept on purpose); mission/src/learn/rollback.ts (owner decides)."),
 dict(key="h3", who="t3-agy", pts=2, wave=1, after=[],
  title="v1.2.0 H3 one copy of atomic write and UUIDv7: use aux-sdk's, delete the private copies",
  owns=[MI + "welcome/welcome.ts", MI + "welcome/isolation.ts", AN + "agent_profiles.ts", f"{P}/scheduler/src/uuidv7.ts",
        f"{P}/scheduler/src/scheduler.ts", LEARN],
  accept=ACC("mission", "aux-node", "scheduler"),
  steps=["Why: R207 duplicate helpers (" + HK + " section 1.1, " + A1 + " section 3). " +
         TR("trail skeleton aux/packages/aux-sdk/src/atomic_file.ts", "trail skeleton aux/packages/aux-sdk/src/uuidv7.ts"),
         "welcome.ts:79, isolation.ts:56, agent_profiles.ts:115: replace the private tmp+rename helper with aux-sdk atomicWriteFileSync "
         "(import from @trellis/aux-sdk, never a relative path across packages). scheduler: delete src/uuidv7.ts, scheduler.ts imports "
         "the aux-sdk one (same output format; prove it with a test that both give a 36-char v7 with the time prefix).",
         "Leave checkpoints/src/store.ts (no aux-sdk dependency there; adding one is a package.json change) and browser-ext copies.",
         TESTS1ST],
  test="the three package suites pass; `git grep -n -E 'function (atomicWrite|writeAtomic)'` finds none in mission/aux-node",
  out="sleep/delay helpers, sha256 wrappers (later)."),
 dict(key="h4", who="t3-agy", pts=2, wave=1, after=[],
  title="v1.2.0 H4 delete dead Go code found by staticcheck U1000 and deadcode (linux and windows)",
  owns=[CI + "egress/budget.go", CI + "egress/tunnel.go", CI + "egress/tunnel_test.go", CI + "egress/open.go", CI + "deps/deps.go",
        CT + "pane.go", CT + "pane_test.go", CI + "audit/audit.go", CI + "audit/audit_test.go", CI + "realm/pin.go",
        CI + "realm/pin_test.go", CI + "errs/errs.go", CI + "errs/errs_test.go", CI + "events/events.go", CI + "events/events_test.go",
        CI + "sandbox/sandbox.go", CI + "sandbox/sandbox_linux.go", CI + "sandbox/sandbox_other.go", CI + "sandbox/sandbox_test.go",
        CI + "supervisor/handles.go", CI + "vault/vault.go", CI + "broker/helper.go", LEARN],
  accept=ACC(go=True),
  steps=["Why: R207. " + HK + " section 1.2 rows 1-9 (each row's command and result in " + A2 + "). Delete: "
         "egress credentialRateLimited (replaced in 72ec897d), isRefusedIP, parseTarget, CheckTunnelURL (+ its test); package "
         "internal/deps; trellisd runPaneCmd + its test (usage string too); audit DecideAndRecord, failClosed, Decode, kindsOf, "
         "contains, WithPermitSampleN (+ their tests); realm ReasonFromOpenErr, PeerRejectedEvent; errs Meaning, IsValidCode, Specs, "
         "AllCodes, AllSpecs; events AllKinds, IsValidKind, PayloadFields (tests that only check those catalogs go too); sandbox "
         "Wrap, WrapCommand, wrapCommandOS (trellis-priv uses WrapExec); supervisor ResolveExtraHandleArgs, formatExtraHandles; "
         "vault unprotectKey; broker helperRun.",
         "Do NOT touch the fence apply path (owner decides) or the legacy readers (nousauth.LegacyEgressSecret, fleetd.legacyKeySet, "
         "old vault key formats: live callers).",
         "Proof: paste `staticcheck -checks U1000` and `deadcode ./cmd/... ./e2e/...` (linux and GOOS=windows) before/after for these "
         "names, and `wc -l` of the owned files before/after.", TESTS1ST],
  test="go vet linux+windows and all core tests pass on Ryzen; deadcode no longer lists the deleted names",
  out="test doubles in product files (tailnet/fake.go, supervisor FakeClock, fleet/memtransport.go: v1.3), fence."),
 dict(key="h5", who="t3-agy", pts=2, wave=1, after=[],
  title="v1.2.0 H5 trellis-priv stops linking NATS/tailscale/sqlite (one import) + release builds with -s -w",
  owns=["core/cmd/trellis-priv/main.go", "core/cmd/trellis-priv/deps_test.go", CI + "nodeexe/nodeexe_linux.go",
        CI + "nodeexe/nodeexe_windows.go", CI + "proc/proc_linux.go", CI + "proc/proc_windows.go", "scripts/release.sh",
        "scripts/test_release.py", LEARN],
  accept=ACC(go=True, py="scripts/test_release.py"),
  steps=["Why: R207 release size + smaller privileged binary. " + HK + " section 1.2 'trellis-priv': main.go:32 `const defaultNode = "
         "proc.DefaultNodeExe` pulls internal/proc -> api -> fleetd -> natsx/tailnet into the SYSTEM/root helper (681 packages). "
         "Measured by an overlay build: 185 packages, 25.7 -> 9.4 MB stripped.",
         "New tiny package internal/nodeexe (no imports) holds the per-OS DefaultNodeExe; proc re-exports it (proc.DefaultNodeExe = "
         "nodeexe.Path) so no other caller changes; trellis-priv imports nodeexe only.",
         "deps_test.go: `go list -deps` of ./cmd/trellis-priv (with the go-tags) must contain none of nats-server, tailscale.com, "
         "gvisor.dev, modernc.org/sqlite.",
         "scripts/release.sh: add -s -w to LDFLAGS (keeps buildinfo and panic stacks). test_release.py pins it. Quote the "
         "binary sizes before/after in the handoff (linux and windows).", TESTS1ST],
  test="deps_test.go fails before (lists nats-server) and passes after; test_release.py checks '-s -w' is in the ldflags",
  out="supervisor -> audit -> ledger -> sqlite chain in trellis-priv (second step, later)."),
 dict(key="h7", who="t3-agy", pts=1, wave=1, after=[],
  title="v1.2.0 H7 overlord get folder keeps only the current and previous .deb (Ryzen has 70 old ones, 2.8 GB)",
  owns=["packaging/get/install.ps1", "packaging/get/install.sh", "packaging/get/test-install.ps1", LEARN],
  accept=ACC(py="scripts/test_install_overlord.py"),
  steps=["Why: R207 housekeeping on the installed machine: C:\\ProgramData\\Trellis\\get holds every trellis_<ver>_amd64.deb since "
         "0.8.0 (70 files, 3.5 GB folder) because install.ps1:354 copies the release in and never removes old ones (" + HK +
         " section 4). " + TR("trail ask 'GetDir copy release install line'"),
         "After the copy: delete trellis_*_amd64.deb files whose version is neither the new one nor the one installed before it. "
         "Nothing else in the folder is touched. Same in install.sh for a Linux overlord. One plain line in the install log: "
         "'removed N old packages (X MB)'.", TESTS1ST],
  test="test-install.ps1 and the python install test: a get folder with 5 old debs + current -> only current and previous remain; "
       "install.ps1/install.sh in the folder untouched",
  out="harness backups (orchestrator side), node.db size."),
 dict(key="t1", who="t3-claude", pts=3, wave=1, after=[],
  title="v1.2.0 T1 switch on 8 test files that never run (aux-sdk jsonrpc/log, 5 static pages, sign-artifact)",
  owns=[f"{P}/aux-sdk/package.json", f"{P}/aux-sdk/src/index.test.ts", f"{P}/aux-sdk/src/jsonrpc.test.ts", f"{P}/aux-sdk/src/log.test.ts",
        MI + "ui/static_unbridged.static.test.ts", MS + "assist-panel-r148b.test.mjs", MS + "context-meter.test.mjs",
        MS + "sample-tag-css.test.mjs", MS + "terminal-restore.test.mjs", MS + "version-label.test.mjs",
        "aux/scripts/sign-artifact.test.mts", "scripts/ci.sh", LEARN],
  accept=ACC("aux-sdk", "mission"),
  steps=["Why: R207. " + HK + " section 2 'Never run': aux-sdk's test script runs only src/index.test.ts, so jsonrpc.test.ts (302 "
         "lines) and log.test.ts (213) never run; 5 mission static tests have no bridge; sign-artifact.test.mts is not in ci.sh.",
         "This card MAY edit aux-sdk/package.json scripts.test only (glob src/*.test.ts); no dependency change. One new bridge "
         "mission/src/ui/static_unbridged.static.test.ts imports the 5 static tests. ci.sh runs sign-artifact.test.mts.",
         "They drifted while unrun: fix a failing TEST when the product is right; when the product is wrong, mark that case "
         "{ todo: 'v1.2.0 found: <one line>' } and list it in the handoff (no product change in this card).", TESTS1ST],
  test="aux-sdk and mission suites show the new test titles running (paste the counts before/after)",
  out="merging duplicate tests (t2-t5)."),
 # ------------------------------------------------------------------ wave 2: trellisd + aux fixes that need the meters
 dict(key="m1", who="t3-claude", pts=3, wave=2, after=["m0a"],  # biggest expected saving: not the simple lane
  title="v1.2.0 M1 idempotency cache: byte budget 32 MiB, never cache read-only methods, entries expire after 10 min",
  owns=[CI + "api/api.go", CI + "api/idem_mem_test.go", LEARN],
  accept=ACC(go=True),
  steps=["Why: R206, suspect 1 of " + B1 + " (PROVEN by code): api.go:66 caps the request_id cache at 1024 ENTRIES, not bytes, and "
         ":881 stores every successful result; aux-sdk client.ts:490 sends a fresh request_id on EVERY call, so nothing is ever "
         "replayed and the cache only retains: ledger.read pages (up to 500 events), blob.get (up to ~11 MB base64), fleet.status. " +
         TR("trail skeleton core/internal/api/api.go", "trail ask 'idempotencyLRU put evict'"),
         "Keep the replay guarantee for mutating methods (same request_id + same fingerprint -> same result). Do not cache methods "
         "that only read (ledger.read, blob.get, *.status, *.list, health.ping, audit export, fleet.status: one explicit allow-list "
         "of cached methods is clearer than a deny-list). Cap total cached bytes at 32 MiB (evict oldest), entry TTL 10 min.",
         "Measure: m0a's 'mem' line idem_bytes <= 32 MiB at all times; heap_inuse_mb of trellisd after 24 h on Ryzen (target in "
         + PLAN + ").", TESTS1ST],
  test="idem_mem_test.go: 1024 ledger.read calls with unique request_id and 1 MiB results -> runtime.GC(); HeapInuse grows < 48 MiB "
       "(before: ~1 GiB); a mutating call replayed with the same request_id returns the cached result; an entry older than 10 min "
       "is gone",
  out="the aux side sending fewer request_ids (not needed after this)."),
 dict(key="m2", who="t3-agy", pts=1, wave=2, after=["m0a"],
  title="v1.2.0 M2 trellisd soft memory limit: 1 GiB by default (GOMEMLIMIT or [core] memory_limit_mb override)",
  owns=[CT + "memlimit.go", CT + "memlimit_test.go", CT + "main.go", LEARN],
  accept=ACC(go=True),
  steps=["Why: R206. No GOMEMLIMIT anywhere: with GOGC=100 the Go runtime may hold up to 2x the live heap (" + B1 + " 'GC headroom'). "
         + TR("trail ask 'runServe config core section'"),
         "At serve start: if the GOMEMLIMIT env var is set, leave it; else debug.SetMemoryLimit(memory_limit_mb or 1024 MiB). GOGC "
         "stays 100. A soft limit never kills: if the live heap is above it the runtime just collects more often, so this card "
         "comes after the retention fixes in the plan order (m1, m3) and m0a's line shows gomemlimit_mb.",
         "Measure: 'mem' line gomemlimit_mb 1024 and heap_sys_mb / rss_mb after 24 h.", TESTS1ST],
  test="memlimit_test.go: no env -> limit 1 GiB; env set -> untouched; config 2048 -> 2 GiB; 0 or negative -> default",
  out="GOGC tuning."),
 dict(key="m3", who="t3-claude", pts=3, wave=2, after=["m0a"],
  title="v1.2.0 M3 live and fleet subscribers: write deadline 5 s, at most 64 each, frame queue 8 deep",
  owns=[CI + "live/service.go", CI + "live/service_mem_test.go", CI + "api/live.go", CI + "api/fleet.go", CI + "fleetd/ops.go",
        CI + "fleetd/ops_mem_test.go", LEARN],
  accept=ACC(go=True),
  steps=["Why: R206, suspects 2 and 3 of " + B1 + ": live/service.go:467 gives each live.subscribe a 256-message channel of "
         "frames (up to 512 KiB each) and api/live.go:59-75 blocks in enc.Encode with no write deadline, so a client that stops "
         "reading pins up to 128 MiB until the pipe closes; the subscriber count has no cap. fleet.subscribe (fleetd/ops.go:230-231, "
         "api/fleet.go:185-200) is the same with 256 envelopes. " +
         TR("trail skeleton core/internal/live/service.go", "trail ask 'takeover Run enc.Encode live subscribe'"),
         "Live: queue depth 8 for frame kinds (only the newest frame matters; drop oldest), 64 for others; a write that makes no "
         "progress for 5 s ends the takeover and unsubscribes; at most 64 subscribers, the 65th gets E_UNAVAILABLE with a plain "
         "message. Fleet: same deadline and cap, out channel 64.",
         "Measure: 'mem' line live_subs and fleet_subs stay small after a day of God's Eye use on Ryzen; heap_inuse_mb.", TESTS1ST],
  test="service_mem_test.go: 8 subscribers that never read + 300 frames of 300 KiB -> HeapInuse grows < 40 MiB and the stalled "
       "takeovers end within 6 s; the 65th subscribe is refused; ops_mem_test.go: same for fleet.subscribe",
  out="frame encoding, NATS (m4)."),
 dict(key="m5a", who="t3-claude", pts=3, wave=2, after=["m0b"],
  title="v1.2.0 M5a aux ledger polling: trust starts at the ledger head (no 500/s replay); missions polls 5 s when none runs",
  owns=[AN + "wire_trust_overlord.ts", AN + "wire_trust_overlord.test.ts", AN + "missions.ts", AN + "missions.test.ts", LEARN],
  accept=ACC("aux-node"),
  steps=["Why: R206 CPU and memory churn (" + B2 + " suspects 2-4). wire_trust_overlord.ts:349 reads ledgerRead(1, 100000) to find "
         "the head, but core caps a read at 500 (core/internal/api/api.go:54,1334), so after every aux start trust replays the whole "
         "ledger 500 events per second through the correlator. missions.ts polls every 1 s (2 ledger reads) and degradedTick lists "
         "ALL missions every second even when none runs. " +
         TR("trail ask 'ledger head seq stat'", "trail skeleton aux/packages/aux-node/src/missions.ts"),
         "Trust: find the head with one call (an existing head/stat method if trail finds one; else page forward with 500 until a "
         "short page, ONCE, without feeding the correlator). Missions: 1 s while a mission runs or a rerun is asked, 5 s otherwise; "
         "degradedTick only when a mission is running.",
         "Measure: m0b's 'mem' line rpc_per_min and cpu_pct at idle on Ryzen before/after (target in " + PLAN + "); after an aux "
         "restart no minutes-long CPU burst.", TESTS1ST],
  test="wire_trust_overlord.test.ts: a 60,000-event fake ledger -> the correlator sees 0 old events and the first new one; "
       "missions.test.ts: no running mission -> one poll per 5 s (fake clock) and no missions.list call; a started mission -> 1 s",
  out="the memory projection poll (m5b)."),
 dict(key="m5b", who="t3-agy", pts=2, wave=2, after=["m0b"],
  title="v1.2.0 M5b memory projection polls 1 s only while a turn runs (15 s otherwise), not while any agent process exists",
  owns=[AN + "api.ts", AN + "memory.ts", AN + "memory.test.ts", LEARN],
  accept=ACC("aux-node"),
  steps=["Why: R206. api.ts:195 passes isActive: agents.hasRunningAgents(), which is true whenever an agent-runtime PROCESS exists "
         "(3 idle ones on Ryzen), so the memory projection reads the ledger every 1 s forever (memory.ts:475-492). " +
         TR("trail ask 'isActive hasRunningAgents memory poll'", "trail ask 'activeTurns'"),
         "isActive = a turn is running (api.ts already keeps activeTurns) or a background job runs; idle poll 15 s. A new owner "
         "message still shows in recall: the turn start makes it active, and the projector syncs once at turn start.",
         "Measure: 'mem' line rpc_per_min at idle drops by ~60/min.", TESTS1ST],
  test="memory.test.ts: agents running but no turn -> projector.sync every 15 s (fake clock); a turn starts -> one sync at once "
       "and every 1 s until it ends",
  out="other pollers (m5a)."),
 dict(key="m6", who="t3-claude", pts=3, wave=2, after=["m0b"],
  title="v1.2.0 M6 idle agent processes stop after 30 min without a turn (overlord, assist, plan); warm again on demand",
  owns=[AN + "agents.ts", AN + "agents.test.ts", LEARN],
  accept=ACC("aux-node"),
  steps=["Why: R206. Only the background agent stops when idle (background.ts:519-526); overlord, overlord-assist and overlord-plan "
         "run until aux exits: ~320 MB on Ryzen doing nothing (" + B2 + " Q1). " +
         TR("trail skeleton aux/packages/aux-node/src/agents.ts", "trail ask 'IDLE_EXIT_MS lastWorkAt background idle stop'",
            "trail ask 'session.warm startAgent'"),
         "Reuse the background pattern: per agent, last-turn time; 30 min without a turn and no running turn, no open approval, "
         "no mission step -> a clean stop (the same path as agent.signal stop). The next chat.send / session.warm / cron job starts it "
         "as today. R200 speed: the chat page's session.warm on open already starts it before the owner types; quote the F1 "
         "'assist timing' first-word ms for a cold start in the handoff.",
         "Measure: the probe on Ryzen after 35 min idle shows no agent-runtime process (~320 MB less).", TESTS1ST],
  test="agents.test.ts: fake clock, 3 agents idle 31 min -> 3 stops; a running turn or open approval blocks the stop; chat.send "
       "after a stop starts the agent and the turn completes",
  out="merging agents into one process (later)."),
 dict(key="h2", who="t3-agy", pts=2, wave=2, after=["m9"],
  title="v1.2.0 H2 delete product code only tests use (UiaLearnService, SecretStreamScrubber, SilenceTimer, 4 more)",
  owns=[MI + "learn/uia_learn.ts", MI + "learn/uia_learn.test.ts", MI + "learn/index.ts", f"{P}/aux-sdk/src/redact.ts",
        f"{P}/aux-sdk/src/redact.test.ts", f"{P}/pane/src/live/input.ts", f"{P}/pane/src/live/input.test.ts", AN + "restart.ts",
        AN + "restart.test.ts", AN + "restart_idle.test.ts", ME + "config.ts", ME + "config.test.ts", ME + "model-files.ts",
        ME + "index.ts", ME + "minilm.test.ts", ME + "eval.test.ts", LEARN],
  accept=ACC("mission", "aux-sdk", "pane", "aux-node", "memory"),
  steps=["Why: R207. " + HK + " section 1.1 'test-only exports' (" + A1 + " section 2t): exported symbols that no product code "
         "uses, only tests: UiaLearnService (107 lines), SecretStreamScrubber (61), SilenceTimer (33), createToolRestartBridge (30), "
         "configureEmbedder (73), fetchModelFiles (54).",
         "For each: `trail callers <name>` and `git grep -n -w <name>` over the repo; delete the symbol and the test cases that only "
         "test it; keep it (and say so) if a product file uses it. Barrel re-exports (learn/index.ts, memory/src/index.ts) go too.",
         TESTS1ST],
  test="the five package suites pass; git grep -w finds none of the deleted names",
  out="the other 63 test-only exports (v1.3); nodeDbFleetStore and mountMissionRoutes (used by many tests as rigs: keep)."),
 dict(key="t4", who="t3-agy", pts=4, wave=2, after=["t1"],
  title="v1.2.0 T4 merge mission static page tests per page (assist-panel 15 files, memory 3, operate 4, welcome, learn)",
  owns=[MS + "assist-panel*.test.mjs", MS + "approvals-in-chat.test.mjs", MS + "assist_stream_r200.test.mjs", MS + "memory*.test.mjs",
        MS + "operate*.test.mjs", MS + "r113c-rules-drawer.test.mjs", MS + "r180-one-canvas.test.mjs", MS + "welcome*.test.mjs",
        MS + "learn*.test.mjs", MS + "minion-operate.test.mjs", MS + "minion_r196.test.mjs", MS + "audit-tab.test.mjs",
        MI + "trust/audit_v0111.test.ts", MI + "ui/*.static.test.ts", f"{P}/mission/package.json", LEARN],
  accept=ACC("mission"),
  steps=["Why: R207. " + HK + " section 2, groups 3, 5, 6, 10, 25, 30, 47, 22 of " + A3 + ": each card pinned the same page in a new "
         "file with its own copy of the fakedom boot. ~2,600 lines saved. Keep files: assist-panel.test.mjs, memory.test.mjs, "
         "operate.test.mjs, welcome.test.mjs, learn.test.mjs, minion-operate.test.mjs, audit-tab.test.mjs.",
         MERGE + "This card MAY edit mission/package.json scripts.test only, so the mission suite runs static/*.test.mjs directly "
         "(then delete the 51 one-line bridges in src/ui; keep d52/r83/r89 which hold real tests). Also fold the repeated "
         "'this id/file must be gone' tombstone asserts into one tombstone test.", TESTS1ST],
  test="mission suite: same sorted test-title list before/after (empty diff), same pass count; static tests still run",
  out="mission src tests (t5a)."),
 dict(key="t5a", who="t3-agy", pts=4, wave=2, after=[],
  title="v1.2.0 T5a merge mission src tests split per card (assist_*_r200, objective_d108*, explore_chat_* 13 files, runner)",
  owns=[MI + "assist/assist*.test.ts", MI + "learn/objective*.test.ts", MI + "assist/explore_chat*.test.ts", MI + "runner/r197_modes*.test.ts",
        MI + "learn/r158_plan_journal.test.ts", MI + "runner/r158*.test.ts", MI + "runner/r175_r177_step_check.test.ts",
        MI + "runner/review_t99bb8177_*.test.ts", MI + "runner/step_check_v1014.test.ts", MI + "learn/explore*.test.ts",
        MI + "assist/mission_lines*.test.ts", MI + "web/ui_pages.test.ts", MI + "web/static-page.test.ts", MI + "trust/modes*.test.ts",
        MI + "assist/approvals*.test.ts", MI + "runner/steps*.test.ts", MI + "assist/chat_actions*.test.ts",
        MI + "assist/r155_stop_ends_mission.test.ts", MI + "chat/r155_stop_ends_mission.test.ts", MI + "learn/http_share.test.ts", LEARN],
  accept=ACC("mission"),
  steps=["Why: R207. " + HK + " section 2, groups 9, 11, 12, 19 (mission half), 20, 21, 29, 33, 38-40, 42, 43, 45, 46 of " + A3 +
         " (keep file per group named there). ~1,340 lines saved.", MERGE, TESTS1ST],
  test="mission suite: same sorted test-title list before/after (empty diff), same pass count",
  out="static page tests (t4)."),
 # ------------------------------------------------------------------ wave 3
 dict(key="m10", who="t3-claude", pts=3, wave=3, after=["m5a"],
  title="v1.2.0 M10 aux keeps only open missions in memory (chat events, reports, sets); ended ones read from disk",
  owns=[MI + "chat/api.ts", MI + "chat/api.test.ts", AN + "missions.ts", AN + "missions.test.ts", MI + "kanban/project.ts",
        MI + "kanban/project.test.ts", LEARN],
  accept=ACC("mission", "aux-node"),
  steps=["Why: R206 (" + B2 + " suspect 5): MissionChat.events/seen (mission/src/chat/api.ts:144-145,172-173), missions.ts sets/maps "
         "(gapsRaised, reportedMissions, lastReports, rerunHandled: :837,1772-1799) and KanbanProjection tasks/reports/reportHistory "
         "(kanban/project.ts:155-163) keep every mission since the ledger began, filled by the boot replay, never trimmed. " +
         TR("trail skeleton aux/packages/mission/src/chat/api.ts", "trail ask 'reportHistory lastReports rerunHandled'"),
         "Keep in memory: open missions + ended ones touched in the last 24 h, max 200 chat lines each; older ended missions are read "
         "from the ledger/sqlite when a page asks (same output).",
         "Measure: m0b 'mem' line heap_used_mb right after an aux restart and after 24 h, before/after.", TESTS1ST],
  test="api.test.ts: 500 ended missions replayed -> memory holds only open + last-24h ones; opening an old mission's chat shows "
       "the same lines as before; project.test.ts: report history of an ended mission still readable",
  out="the ledger replay itself (m5a)."),
 dict(key="r1", who="t3-agy", pts=2, wave=3, after=["h5"],
  title="v1.2.0 R1 release bundle: onnxruntime only for its own OS, no .d.ts/.map/dependency TS sources (~200 MB less)",
  owns=["scripts/release.sh", "scripts/test_release.py", LEARN],
  accept=ACC(py="scripts/test_release.py"),
  steps=["Why: R207 release size (" + HK + " section 3): each aux tar carries onnxruntime for the other OS too (linux tar: win32 "
         "31 MB; windows tar: linux 46 MB) and ~67 MB of *.d.ts, *.d.mts, *.map, dependency src/ TypeScript and README files. " +
         TR("trail ask 'aux bundle node_modules copy strip release'"),
         "release.sh, per target: delete node_modules/onnxruntime-node/bin/napi-v6/<other os>; delete *.d.ts, *.d.mts, *.d.cts, "
         "*.map, and node_modules/*/src or */*/src only for packages whose package.json main/exports point outside src (openai). Keep "
         "LICENSE files (THIRD_PARTY_NOTICES). Never touch node_modules/@trellis.",
         "Measure: the Release MB column of docs/codebase-size.md for 1.2.0 and the chain's BUNDLE_IMPORTS_OK check on the stripped "
         "bundle; quote tar sizes before/after.", TESTS1ST],
  test="test_release.py: a fake bundle with both onnx dirs, .d.ts, .map and openai/src -> only the target onnx dir, no .d.ts/.map, "
       "openai/src gone, LICENSE kept, @trellis untouched",
  out="dropping unused LLM SDKs (aws/google: needs a check of pi-ai lazy imports, v1.3); one module copy (m8)."),
 dict(key="t3", who="t3-agy", pts=4, wave=3, after=["m5b", "h2"],
  title="v1.2.0 T3 merge aux-node tests split per card (memory_*, browser_ext_*, wire_ui_minion_*, panes_*, wire_ui_overlord_*)",
  owns=[AN + "memory*.test.ts", AN + "browser_ext*.test.ts", AN + "wire_ui_minion*.test.ts", AN + "panes*.test.ts", AN + "d49_panes.test.ts",
        AN + "wire_ui_overlord*.test.ts", AN + "wire_turns_r148.test.ts", AN + "wire_ui_turns_r123.test.ts", AN + "mission_http.test.ts",
        AN + "mission_ui_fields.test.ts", AN + "api.test.ts", AN + "api-s4.test.ts", AN + "r181_minion*.test.ts",
        AN + "wire_ui_skills_share.test.ts", LEARN],
  accept=ACC("aux-node"),
  steps=["Why: R207. " + HK + " section 2, groups 7, 8, 15, 18, 19 (aux-node half), 23, 27, 32, 34 of " + A3 + " (keep file per "
         "group named there). ~1,500 lines saved.", MERGE, TESTS1ST],
  test="aux-node suite: same sorted test-title list before/after (empty diff), same pass count",
  out="wire_learn/missions tests (t2)."),
 dict(key="t5b", who="t3-agy", pts=3, wave=3, after=["h2"],
  title="v1.2.0 T5b merge split tests in agent-runtime, tools, browser-ext, pane, memory, aux-sdk (13 groups)",
  owns=[AR + "session_warm_r200.test.ts", AR + "reply_bench.test.ts", AR + "turn_timing_r200.test.ts", AR + "recall_*.test.ts",
        AR + "vision_*.test.ts", AR + "pane-host.test.ts", AR + "pane_host_d42.test.ts", f"{P}/tools/src/memory_manage*.test.ts",
        f"{P}/tools/src/app_learn*.test.ts", f"{P}/tools/src/pane.test.ts", f"{P}/tools/src/r178_pane_id.test.ts",
        f"{P}/tools/src/r180b_pane_session.test.ts", f"{P}/browser-ext/src/sidepanel*.test.ts", f"{P}/browser-ext/test/sidepanel.test.ts",
        f"{P}/pane/src/driver/click_reliability.test.ts", f"{P}/pane/src/driver/backend_node_r154.test.ts",
        f"{P}/aux-sdk/src/redact.test.ts", ME + "redact.test.ts", ME + "recall*.test.ts", LEARN],
  accept=ACC("agent-runtime", "tools", "browser-ext", "pane", "memory", "aux-sdk"),
  steps=["Why: R207. " + HK + " section 2, groups 14, 16, 17, 24, 26, 28, 35, 36, 37, 41, 44, 48 of " + A3 + " (keep file per group "
         "named there). ~900 lines saved.", MERGE, TESTS1ST],
  test="each of the six suites: same sorted test-title list before/after (empty diff), same pass count",
  out="mission and aux-node tests (t2-t5a)."),
 dict(key="t6", who="t3-claude", pts=5, wave=3, after=[],
  title="v1.2.0 T6 core e2e: one shared e2ekit package instead of 5 copied harnesses (e2e005-e2e009), ~5,000 lines",
  owns=["core/e2e/**", CI + "fence/fence_privileged_windows_test.go", CI + "supervisor/launch_privileged_windows_test.go",
        CI + "testutil/winpriv/**", LEARN],
  accept=ACC(go=True),
  steps=["Why: R207. " + HK + " section 2 group 1 and 13 (" + A3 + "): harness_test.go, helpers_linux/windows_test.go, upstream_test.go, "
         "unit_test.go, coord_test.go, win_lane_test.go are re-copied per spec; 6,014 lines of older copies match the newest "
         "verbatim. Windows privileged helpers are duplicated between fence and supervisor.",
         "New package core/e2e/e2ekit (//go:build e2e) with the e2e009 versions; each spec keeps its scenario files and thin "
         "wrappers where a signature differs. internal/testutil/winpriv (build tag privileged && windows) for the shared helpers.",
         "Proof (these files only run in the e2e and privileged lanes): on Ryzen `go vet -tags e2e,privileged ./e2e/...` linux and "
         "GOOS=windows, then each scripts/e2e00N.sh lane that ran green for v1.1.2 runs green again with the same PASS list; paste "
         "both PASS lists. If a lane cannot run, stop and say which.", TESTS1ST],
  test="go vet with e2e,privileged tags clean on linux and windows; the e2e lanes' PASS lists equal before/after",
  out="e2e scenario content."),
 # ------------------------------------------------------------------ wave 4
 dict(key="t2", who="t3-agy", pts=4, wave=4, after=["m10"],
  title="v1.2.0 T2 merge aux-node wire_learn_* (17 files) and missions_* (10 files) tests into their main test files",
  owns=[AN + "wire_learn*.test.ts", AN + "missions*.test.ts", LEARN],
  accept=ACC("aux-node"),
  steps=["Why: R207. " + HK + " section 2, groups 2 and 4 of " + A3 + ": keep wire_learn.test.ts and missions.test.ts (r145 and v1012 "
         "share the same rig verbatim). ~1,840 lines saved.", MERGE, TESTS1ST],
  test="aux-node suite: same sorted test-title list before/after (empty diff), same pass count",
  out="other aux-node groups (t3)."),
 dict(key="m8", who="t3-claude", pts=5, wave=4, after=["m6", "r1"],
  title="v1.2.0 M8 one copy of each package at run time: aux runs from the stripped @trellis JS, packages/ TS not shipped",
  owns=["scripts/release.sh", "scripts/release-strip-workspace.cjs", AN + "agents.ts", AN + "agents.test.ts", "scripts/live_check.py",
        "scripts/test_live_check.py", "scripts/test_release.py", LEARN],
  accept=ACC("aux-node", py="scripts/test_release.py") .replace(" && echo accept-ok", " && python3 -I scripts/test_live_check.py && echo accept-ok"),
  steps=["Why: R206 + R207 (" + B2 + " suspect 7, PROVEN by code): the bundle ships every package twice (packages/*/src TS for the "
         "entry points, node_modules/@trellis/*/src stripped JS for name imports), and aux-node loads both: memory.ts:51-53 imports "
         "@trellis/memory (JS) while memory.ts:58-63 imports ../../memory/src/*.ts (TS). Two copies of a module = double code and "
         "split module state (e.g. minilm.ts cachedOrt). 17 MB per tar too. " +
         TR("trail ask 'DEFAULT_AGENT_ENTRYPOINT agent-runtime main'", "trail skeleton scripts/release-strip-workspace.cjs"),
         "Inside node_modules/@trellis/aux-node/src the stripped relative imports ../../memory/src/x.js resolve to the SAME files as "
         "@trellis/memory, so running from there gives one copy without touching the 315 relative imports. Do: agents.ts resolves "
         "the agent-runtime entry next to its own file (main.js when running as .js, main.ts in the repo); the bundle drops "
         "packages/ and ships aux-node/agent-runtime entries under node_modules/@trellis; live_check.py looks for the new entry.",
         "The Windows aux loop (aux-run.cmd) and the Linux unit start node with the entry path: those live in the harness/installer; "
         "list in the handoff the exact new path so the orchestrator updates them in the same release. Measure: probe rss of aux-node "
         "and each agent-runtime before/after; process.moduleLoadList (or a startup log of loaded @trellis URLs) shows each module "
         "once.", TESTS1ST],
  test="agents.test.ts: entry resolves to main.js when THIS_DIR holds .js and to main.ts in the repo; test_release.py: the bundle "
       "has no packages/ dir and has node_modules/@trellis/aux-node/src/main.js; test_live_check.py: the live check accepts it",
  out="converting the relative imports to package names (not needed for one copy)."),
 dict(key="h8", who="t3-agy", pts=1, wave=4, after=[],
  title="v1.2.0 H8 size ceilings: codebase_size.py fails the chain when a version grows past them without a reason",
  owns=["scripts/codebase_size.py", "scripts/codebase_size_budget.json", "scripts/test_codebase_size.py", LEARN],
  accept=ACC(py="scripts/test_codebase_size.py"),
  steps=["Why: R207 'Track the size' (" + HK + " section 5). codebase_size.py already appends one row per version. Add "
         "codebase_size_budget.json (ceilings: product_lines, test_lines, total_lines, release_mb; first values from the 1.2.0 row "
         "+ 2 %) and a --check mode: exit 1 with a plain line naming the column when a new row is over its ceiling and CHANGELOG has "
         "no '| size |' row for that version.",
         "Count scripts/*_cards.py and scripts/*_card.py as 'plan' lines (a new column), not product code: they are factory "
         "card scripts, not Kheira.", TESTS1ST],
  test="test_codebase_size.py: a row over budget without a CHANGELOG reason -> exit 1 naming the column; with the reason -> 0; card "
       "scripts counted as plan lines",
  out="moving the card scripts to the harness repo (orchestrator step in 00-plan)."),
]

# ====================================================================== thermo-nuclear clean-up (t_6af10328, waves 5-11)
# Cheng 12 Dec (verbatim): "For v1.2.0 ask chiefenginner to use thermo-nuclear skill to check the codebase and remove all the
# unnecessary checks and slop i. The code base." Evidence + ranking: research/v1.2/03-thermo-nuclear.md (harness). Every n-card
# keeps behaviour; `after` is completed from shared files (_autolink below), so the listed `after` is the minimum.
TNB = ("Kheira v1.2.0 thermo-nuclear clean-up (Cheng 12 Dec: 'remove all the unnecessary checks and slop'). Behaviour stays the "
       "same. Find code with Trail first (trail ask / callers / skeleton, as shell commands). Tests first. Add a Trail learning. No deploy.")
SWEEP = ("Comments only. Remove card ids, version tags and change history from comments (R123, D108i, C18, T046, t_1234abcd, "
         "'v1.1.2 X2:', 'Review t99...', 'Ryzen v1.0.16:'); keep the sentence that says WHY the code is shaped this way now; delete "
         "comments that only narrate the next line or only name history; delete commented-out code. Never touch code, strings, log "
         "text, test titles, CHANGELOG or docs. If a test reads a file's source text and asserts a comment, leave that comment and "
         "list it in the handoff. Proof in the handoff: `git diff -U0 | grep -E '^[-+][^-+]' | grep -vE '^[-+][[:space:]]*(//|/[*]|[*]|#|$)'` "
         "prints nothing (only comment lines changed), plus the count of removed lines.")
GOV = "go vet with -tags e2e,privileged on linux and GOOS=windows"


SPT = ("docs/v1.3.0/sidepanel-talk-design.md in the harness repo (~/fleet-workspaces/trellis-harness/docs/v1.3.0/"
       "sidepanel-talk-design.md)")  # v13q-v13s: Talk in the add-on side panel (t_8d621b28)


def TNC(**c):
    c.setdefault("tn", True)
    c.setdefault("brief", TNB)
    c.setdefault("common", COMMON_TN)
    return c


CARDS += [
 # ------------------------------------------------------------------ wave 5: deletions and duplicates, low risk
 TNC(key="n1", who="t3-agy", pts=2, wave=5, after=[],
  title="v1.2.0 N1 Go: one atomic write + one create-exclusive (internal/fsx), one systemctl/cmd runner; copies deleted",
  owns=[CI + "fsx/fsx.go", CI + "fsx/fsx_test.go", CI + "realm/realm.go", CI + "boot/boot.go", CI + "broker/grant.go",
        CI + "release/release.go", CI + "supervisor/restart_linux.go", CI + "supervisor/restart_windows.go",
        CI + "supervisor/restart_cmd.go", LEARN],
  accept=ACC(go=True),
  steps=["Why: item N1. Proven identical bodies: broker/grant.go:106 createExclusive == realm/realm.go:64 createExclusive; "
         "supervisor/restart_linux.go:48 runSystemctl == restart_windows.go:48 runWinCmd (same body, two names). " +
         TR("trail grep 'func writeAtomic' core", "trail callers createExclusive"),
         "New internal/fsx (standard library only): WriteAtomic(path, data, perm) and CreateExclusive(path, data). Replace "
         "realm.writeAtomic (realm.go:83), boot.writeAtomic (boot.go:269) and release.atomicWriteFile (release.go:1014) ONLY where "
         "the body does the same (temp file in the same dir, fsync, rename); keep a copy that differs and say why. One runCmd in "
         "restart_cmd.go (no build tag) replaces runSystemctl/runWinCmd.",
         "Leave vault writeAtomicForScope (per-scope ACL), tailnet writeAtomicFile (injected temp) and cred.WriteKeyAtomic.", TESTS1ST],
  test="fsx_test.go: WriteAtomic replaces content and leaves no temp file, also after a failed write; CreateExclusive fails on an "
       "existing file; realm, boot, broker, release and supervisor tests pass unchanged",
  out="vault, tailnet and cred writers; Windows security helpers (accounts/vault DPAPI, v1.3)."),
 TNC(key="n2a", who="t3-claude", pts=4, wave=5, after=["h4"],
  title="v1.2.0 N2a Go: one TOML-subset parser (internal/tomlsub) for doctor aux.toml, egress.toml and sandbox.toml",
  owns=[CI + "tomlsub/tomlsub.go", CI + "tomlsub/tomlsub_test.go", CT + "doctor_aux.go", CT + "doctor_aux_test.go",
        CI + "egress/config.go", CI + "egress/config_test.go", CI + "sandbox/sandbox.go", CI + "sandbox/sandbox_test.go", LEARN],
  accept=ACC(go=True),
  steps=["Why: item N2. Ten hand-written TOML readers in core strip comments differently, so one line can mean two things. "
         "doctor_aux.go:356-823 holds the most complete parser (tables, keys, quotes, arrays, scalars, inline comments); "
         "egress/config.go has its own stripComment/unquote/parseStringArray and sandbox.go its own stripTOMLComment/"
         "unquoteTOMLString (byte-identical to egress unquote). " + TR("trail skeleton core/cmd/trellisd/doctor_aux.go",
                                                                     "trail grep stripComment core"),
         "Move the doctor_aux parser unchanged into internal/tomlsub: Parse(data, path) -> Doc with Table(name), typed getters and "
         "line numbers for errors. egress and sandbox read through it; their private parsers go. doctor_aux keeps "
         "validateAuxConfigValues and the checks (file 1,167 -> < 750 lines).",
         "Pin first: a table test of each old reader on its fixtures and on edge lines (key = 'a#b' # c in double quotes, single "
         "quotes, escapes, arrays over several lines). Where the old readers disagreed, the tomlsub result wins; list every changed "
         "edge line in the handoff.", TESTS1ST],
  test="tomlsub_test.go: the edge-line table; egress and sandbox config tests pass unchanged; doctor_aux_test passes",
  out="core.toml readers (n2b); frontdoor_setup.go (it rewrites the file)."),
 TNC(key="n4", who="t3-claude", pts=5, wave=5, after=["m1"],
  title="v1.2.0 N4 core API: one route table (permissions, params, handler) instead of four dispatch layers",
  owns=[CI + "api/api.go", CI + "api/tail.go", CI + "api/ops.go", CI + "api/hooks.go", CI + "api/broker.go", CI + "api/budget.go",
        CI + "api/pane_tools.go", CI + "api/audit.go", CI + "api/restart.go", CI + "api/http.go", CI + "api/routes.go",
        CI + "api/routes_test.go", LEARN],
  accept=ACC(go=True, py="scripts/test_api_compat.py"),
  steps=["Why: item N4. dispatch (api.go:983) is a switch, then a default ladder (dispatchTail, ad-hoc ifs for gate.run, "
         "telemetry.flight_recorder, escalation.consume, then dispatchOps), plus the registered() hook map; permissions live apart in "
         "MethodPermissions (api.go:115, 80 lines) and OpPermissions. A new method is edited in 3-4 places. " +
         TR("trail skeleton core/internal/api/api.go", "trail callers dispatchTail", "trail callers registered"),
         "One table map[string]route{perms, params mode, handler}; dispatch = one lookup; an unregistered method or a nil subsystem "
         "gives E_UNAVAILABLE in one place. MethodPermissions is derived from the table (keep the exported name if gen or "
         "api_compat reads it). One decode helper replaces decodeParams (broker.go:80), decodeBudgetParams (budget.go:62), "
         "decodePaneParams (pane_tools.go:319) and the inline unmarshals in ops/audit/restart/http; each route keeps its CURRENT "
         "strictness (empty or null params, unknown fields).",
         "routes_test.go first, on the OLD code: a golden list of every method -> permissions, params strictness and the error for "
         "an unknown method. Same list after.", TESTS1ST],
  test="routes_test.go golden list equal before/after; scripts/test_api_compat.py passes; all api tests pass",
  out="live.go and fleet.go dispatch (called from the table as they are); ledger.read strategy (n5)."),
 TNC(key="n8", who="t3-agy", pts=1, wave=5, after=["t1"],
  title="v1.2.0 N8 secret masking: one test pins pane and browser-ext masking tables equal (they are hand copies)",
  owns=["scripts/test_mask_parity.py", "scripts/ci.sh", LEARN],
  accept=ACC(py="scripts/test_mask_parity.py"),
  steps=["Why: item N8. aux/packages/pane/src/driver/netcapture.ts and browser-ext/src/netcapture.ts carry hand copies of "
         "ASSET_EXT, ANALYTICS, SENSITIVE_KEY, SENSITIVE_HEADER, looksSecret, maskText/maskBody/maskUrl/maskHeaders (identical "
         "today). The add-on has no shared runtime (its build strips types per file), so a shared import is not possible; a drift in "
         "secret masking would be silent.",
         "scripts/test_mask_parity.py (python, no deps): extract those definitions from both files and assert they are equal; do "
         "the same for the sensitive-field patterns in pane/src/driver/sensitive.ts vs browser-ext/src/sensitive.ts and for "
         "keys.ts. Where they differ TODAY, do not change product code: mark the case expected-different with the reason and list "
         "it in the handoff (owner decision). ci.sh runs the test.", TESTS1ST],
  test="test_mask_parity.py passes on main and fails when one regex in one copy is edited (prove with a temp copy in the test)",
  out="one shared driver core for pane and browser-ext (v1.3)."),
 TNC(key="n8b", who="t3-claude", pts=2, wave=6, after=["n8"],
  title="v1.2.0 N8b add-on secret masking catches every key name the pane does (pwd, credential, accesskey ...)",
  owns=[f"{P}/browser-ext/src/sensitive.ts", f"{P}/browser-ext/src/sensitive_parity.test.ts", "scripts/test_mask_parity.py", LEARN],
  accept=ACC("browser-ext", py="scripts/test_mask_parity.py"),
  steps=["Why: item N8 follow-up (found by card n8; orchestrator decision 12 Dec, safer side): the add-on's redactSensitiveText (browser-ext/src/"
         "sensitive.ts) redacts a key only when its name CONTAINS password/passwd/secret/token/apikey/api_key, while the pane's "
         "copy (pane/src/driver/sensitive.ts) also redacts names ending in pwd, credential, accesskey and its other suffixes, and "
         "masks secret-looking text (SECRET_TEXT_RE). So a field such as dbPwd or awsAccessKey is masked on the canvas but not in "
         "the add-on. " + TR("trail skeleton aux/packages/browser-ext/src/sensitive.ts",
                             "trail skeleton aux/packages/pane/src/driver/sensitive.ts"),
         "Make the add-on redact the UNION of both rules: every key the pane redacts and every key the add-on redacts today "
         "(keep tokenCount-style names redacted as today; do not narrow anything). Add SECRET_TEXT_RE masking. Placeholder text "
         "may stay [REDACTED]. Do not touch the pane copy.",
         "scripts/test_mask_parity.py: drop the cases this closes from EXPECTED_DIFFERENT so the parity test now pins them equal; "
         "keep the remaining owner-decision cases (keys.ts aliases, targetDescriptor) as they are.", TESTS1ST],
  test="sensitive_parity.test.ts: dbPwd, awsAccessKey, userCredential and a secret-looking value are redacted by the add-on "
       "(each fails before); test_mask_parity.py passes with the shorter EXPECTED_DIFFERENT list",
  out="one shared driver core for pane and browser-ext (v1.3); keys.ts alias differences."),
 TNC(key="b1", who="t3-claude", pts=5, wave=10, after=["n16b", "n16c", "n21", "n40"],
  title="v1.2.0 B1 what the owner types in a chat starts with no approval card (explore, watch, learn, read code) (R210)",
  owns=[f"{P}/aux-node/src/wire_learn.ts", f"{P}/aux-node/src/wire_learn.test.ts", f"{P}/mission/src/assist/explore_chat.ts",
        f"{P}/mission/src/assist/explore_chat.test.ts", f"{P}/mission/src/assist/source_chat.ts",
        f"{P}/mission/src/assist/source_chat.test.ts", LEARN,
        # 13 Dec: N16a/N16b/N16c moved the approval code out of wire_learn.ts; own where it lives now (+ the tests that pin it)
        f"{P}/aux-node/src/learn_*.ts", f"{P}/aux-node/src/wire_source_chat*.ts", f"{P}/aux-node/src/explore_hosts*.ts",
        f"{P}/aux-node/src/wire_explore_hosts*.ts", f"{P}/aux-node/src/wire_ui_minion.test.ts", f"{P}/aux-node/src/fast_act.test.ts",
        f"{P}/aux-node/src/r79_ext_learn.test.ts", f"{P}/mission/src/assist/index.ts", f"{P}/mission/src/assist/approvals_*.ts",
        f"{P}/mission/src/browserext/http.test.ts", f"{P}/mission/src/runner/r205b_*.ts", f"{P}/tools/src/app_*.test.ts",
        f"{P}/browser-ext/src/sidepanel*.test.ts", f"{P}/browser-ext/test/sidepanel.test.ts",
        f"{P}/aux-node/src/wire_learn_*.test.ts", f"{P}/aux-node/src/wire_services.test.ts"],
  accept=ACC("aux-node", "mission"),
  steps=["Why: item R210 (CHANGELOG, Cheng 12 Dec). On the Ryzen overlord (v1.1.2) \"explore\" on its attached God's Eye View showed no "
         "approval card; ~2 min later the clean-up dropped it and the chat said \"You did not approve exploring\" (E_DENIED from an "
         "aborted wait in wire_learn.ts); later asks got no reply. Cheng's "
         "decisions, verbatim: \"This explore skill should not be affected by the mode which only affect mission. So there should "
         "not any approval require\" and \"Basically, the user is the one entering the request, so there should not another "
         "approval required. So anything the user type in the chat should not have approval\". " +
         TR("trail callers exploreApprovalText", "trail ask 'approvals.request learn-api learn-tool'"),
         "A request the owner typed in a chat (Overlord chat, a mission chat, a minion's chat; any machine; any mission mode) starts "
         "with NO approval card: exploring, watch-and-learn, learning an app/tool/API (the approvals.request calls in wire_learn.ts "
         "for explore, watch, learn-api, learn-tool), and reading an app's source code (source_chat.ts's ONE approval card). Remove "
         "those cards and their E_DENIED wording; keep one-session-per-tab, time limits and Stop as today. Unchanged: mission step "
         "approvals (mode-governed) and the pane driver's stop before a risky action it chose (payment, delete, final submit; "
         "actions.ts needsApproval), kept by Cheng (\"go with 1\"); a test pins it.",
         "Also find, with a failing test, why later asks got no answer (a hold, session or 'working' chat "
         "left behind) and fix it. Write the cause in the handoff and the learning.",
         "REPEAT, so a gate is required (Cheng 12 Dec standing rule: a fix for a problem that came back needs code written as a "
         "gate). Exploring God's Eye View failed before (v1.1.1, v1.1.2). Add an end-to-end test of the "
         "real chat route (explore typed in the Overlord chat, overlord-local pane) to a started session with no approval and a "
         "second ask answered, in the mission package's normal test run so the merge check fails if it breaks.", TESTS1ST],
  test="tests: explore, watch-and-learn, learn-api/tool and read-code asked from the Overlord chat, a mission chat and a minion "
       "chat start with no approval request in every mission mode (each fails before); a second ask after one ended early gets an "
       "answer (fails before); a mission step in Apprentice mode still asks; a risky click (payment) chosen by the agent during a chat task still asks",
  out="end-to-end gate in the mission tests (above); plus the orchestrator adds a post-install gate step: explore God's Eye View "
      "from the Overlord chat on Ryzen starts with no approval; the install is not reported OK until it passes."),
 TNC(key="b2", who="t3-agy", pts=2, wave=12, after=["n41", "n51", "n53", "t5b"],
  title="v1.2.0 B2 agent chat box is at least 3 lines tall on every panel: overlord, minion, browser add-on (R211)",
  owns=[f"{P}/mission/static/assist-panel.mjs", f"{P}/mission/static/assist-panel.css", f"{P}/mission/static/chat.css",
        f"{P}/mission/src/ui/chat_input.static.test.ts", f"{P}/browser-ext/static/sidepanel.html",
        f"{P}/browser-ext/static/sidepanel.css", f"{P}/browser-ext/src/sidepanel.test.ts", LEARN],
  accept=ACC("mission", "browser-ext"),
  steps=["Why: item R211 (CHANGELOG, Cheng 13 Dec, verbatim): \"the agent chat for all panel (overlord, minion, browser "
         "extension) the input filed should be at least 3 lines height and not just one.\" Today the chat box is a one-line "
         "textarea: assist-panel.mjs sets rows=1 (the shared Agent Chat on the overlord and minion pages) and the add-on's "
         "sidepanel.html has rows=\"1\". " + TR("trail ask 'assist-input textarea rows'", "trail skeleton aux/packages/mission/static/assist-panel.mjs"),
         "Make the chat input show at least 3 lines of text when empty, on the overlord page, the minion page and the browser "
         "add-on side panel (rows=3 plus a CSS min-height of 3 lines in assist-panel.css, chat.css and sidepanel.css, so no "
         "style squeezes it back to one line). It may still grow for longer text if it does today, up to its current limit. "
         "Enter still sends, Shift+Enter still adds a line; the Send button stays aligned with the box. Change nothing else.",
         "Fix proof: a test that fails before (rows/min-height is one line) and passes after, for the shared panel "
         "(mission/src/ui/chat_input.static.test.ts, named by subject; the mission test run only picks up src/**) and the add-on side panel (put it in sidepanel.test.ts, the add-on's main test file).",
         TESTS1ST],
  test="tests: the shared Agent Chat input and the add-on's chat input each render with rows >= 3 and a 3-line min-height "
       "(fail before); Enter-to-send unchanged",
  out="orchestrator checks the three panels by eye after the v1.2.0 install (overlord page, minion page, add-on)."),
 TNC(key="n10", who="t3-agy", pts=2, wave=5, after=["m7"],
  title="v1.2.0 N10 agent-runtime: delete the in-agent review/curator path every real process switches off",
  owns=[AR + "loop.ts", AR + "main.ts", AR + "background/mode.ts", AR + "learning.test.ts", AR + "background/runtime.test.ts", LEARN],
  accept=ACC("agent-runtime"),
  steps=["Why: item N10. loop.ts:139 inAgentLearning defaults to true, but the only product constructor (main.ts:42) passes "
         "AGENT_PROCESS_OPTIONS = { inAgentLearning: false } (background/mode.ts:7); the option's own comment says the default is kept "
         "only for the old B2 tests (learning.test.ts) and should go with them. So reviewer, startReview, runReviewFor, startCurator "
         "and the curator timer in loop.ts (~2100-2240, 2766) never run in a real process. " +
         TR("trail callers startCurator", "trail callers reviewIdle", "trail callers AGENT_PROCESS_OPTIONS"),
         "Delete the option, that code and AGENT_PROCESS_OPTIONS (main.ts and background/runtime.test.ts stop passing it). Keep "
         "review.ts (the background agent uses it). learning.test.ts: delete; first check each of its cases is covered by the "
         "background jobs tests and move any uncovered one there (name it in the handoff).", TESTS1ST],
  test="agent-runtime suite green; git grep -n inAgentLearning finds nothing; a turn makes no curation-lane call (existing test)",
  out="loop.ts split (n11)."),
 TNC(key="n13", who="t3-agy", pts=3, wave=5, after=["t2"],
  title="v1.2.0 N13 wire_learn.ts quick wins: one ask-the-owner helper, one origin parser, machine name once, no identity table",
  owns=[AN + "wire_learn.ts", AN + "origin.ts", AN + "wire_learn.test.ts", LEARN],
  accept=ACC("aux-node"),
  steps=["Why: item N13. In wire_learn.ts: approvals.request + Promise.race timeout + cancelTask is pasted at ~1574, ~1607, ~2352 "
         "and ~2987 (abort variant); the machine-name expression `(o.machine ?? (() => 'this machine'))()` appears 10 times "
         "(os.hostname() fallback at ~1516, ~1617); five private URL-origin parsers (safeOrigin ~621, sameOrigin ~1008, originOfUrl "
         "~1789, originOnly ~3406, originOnlyOf ~3605); KEY_CODES (~146) maps every key to itself except space -> 'Space'; "
         "`watchApprovalsAgent = approvals` (~1767) is a second name; uniqueName (~1780) lists every skill up to 20 times. " +
         TR("trail skeleton aux/packages/aux-node/src/wire_learn.ts"),
         "askOwner(approvals, {tag, what, waitMs, signal}) -> Promise<boolean>; resolve the machine name once (keep both fallbacks "
         "as two named values if they differ); origin.ts originOf(url): string | null and sameOrigin(a, b), each caller keeps its "
         "own fallback explicitly; KEY_CODES -> a one-line function; one approvals name; list skills once. Import the atomic save "
         "from @trellis/aux-sdk (atomicWriteFile), not the skills alias atomicWrite (card n12 deletes it).", TESTS1ST],
  test="wire_learn.test.ts: askOwner true on approve, false on deny and on timeout (fake clock) and the task is cancelled on "
       "timeout; originOf for http, https, 'null' and a bad URL; the wire_learn suites stay green",
  out="origin parsers in other aux-node files; the wire_learn split (n16a, n16b)."),
 TNC(key="n14", who="t3-agy", pts=2, wave=5, after=[],
  title="v1.2.0 N14 minion pages: one handler per route (open-app and panes are handled twice) + a test for the file list",
  owns=[AN + "minion_pages.ts", AN + "minion_pages.test.ts", LEARN],
  accept=ACC("aux-node"),
  steps=["Why: item N14. minion_pages.ts handles POST /mission/api/minion/open-app at ~430 AND ~513, GET /mission/api/minion/panes "
         "at ~423 AND ~525 with different replies (the second leaves out local panes); which copy answers depends on whether "
         "panesHost and canvas are set. The error-status mapping (400/501/502) is pasted at ~421 and ~521, the pane-row mapping at "
         "~478-485. /ops/stop works through res.once('finish') plus a stoppedByUs flag. " +
         TR("trail skeleton aux/packages/aux-node/src/minion_pages.ts"),
         "Pin first: for the 4 setups (panesHost+canvas, browserExt only, both, none) record status and JSON of both routes on the "
         "OLD code. Then one route table [method, path, handler] with one errorStatus(code); /ops/stop becomes an explicit "
         "restart-hook-then-local-stop chain. Same 4 x 2 results.",
         "The static file list (~lines 20-88) has 404'd a minion page each time a new file was forgotten (its comments say so 4 "
         "times). Add a test that walks the imports and ensureCss names reachable from minion-operate.html and asserts each is in "
         "the list.", TESTS1ST],
  test="minion_pages.test.ts: the 4-setup x 2-route matrix equal before/after; /ops/stop answers the same both ways; the "
       "import-walk test passes on main and fails when an entry is removed",
  out="serving static files by a deny-list instead of a list (owner decision, security)."),
 TNC(key="n22", who="t3-claude", pts=5, wave=5, after=["t5a"],
  title="v1.2.0 N22 mission runner: one step-end path and one answer resolver; run.ts split (2,690 -> < 1,000 lines)",
  owns=[MI + "runner/run.ts", MI + "runner/step_loop.ts", MI + "runner/watch_step.ts", MI + "runner/turn_text.ts",
        MI + "runner/run_lifecycle.ts", MI + "runner/step_loop.test.ts", MI + "trust/policy.ts", MI + "trust/policy.test.ts", LEARN],
  accept=ACC("mission"),
  steps=["Why: item N22. #runSteps (run.ts ~1564-1851) repeats the step-end tail by hand (results.push, note, report, "
         "`delete run.capStep` x10, `pauseNext = true` x7, five hand-built skipped StepResults); the owner's answer is handled by "
         "two if-chains with slightly different rules (watch 'nothing chosen' ~1708-1729, unconfirmed step ~1813-1846); "
         "#modeOf(...) === 'advisor'/'supervisor' is compared 9 times in the loop. " +
         TR("trail skeleton aux/packages/mission/src/runner/run.ts", "trail callers runSteps"),
         "type StepEnd + one #finishStep(end); one resolveAnswer(answer, ctx) -> StepAction for both paths. Where the two chains "
         "differ today, keep the difference as an explicit ctx field (pinned by a test) and list each one in the handoff for the "
         "owner. trust/policy.ts: askBeforeEachStep(mode), askWhenUnconfirmed(mode), reportNoAnswer(mode) replace the mode string "
         "compares in the runner. StepResult keeps its fields (the UI reads them).",
         "Split: turn_text.ts (the prompt text at the top of run.ts), watch_step.ts (#runWatch, #watchOtherWay, #watchViaAgent), "
         "run_lifecycle.ts (#openRun, #waitForApp, #halt, endMission, stopTask), step_loop.ts. MissionRunner stays the coordinator.",
         TESTS1ST],
  test="step_loop.test.ts first, on the old loop: each step end gives the same results, notes and report lines; worked / retry / "
       "skip / goto n / stop / timeout on both paths give the same next step; runner suite green; wc -l run.ts < 1000",
  out="unifying the two answer rule sets (owner decision); trust mode strings outside the runner (n21)."),
 TNC(key="n23", who="t3-claude", pts=5, wave=5, after=["t5a"],
  title="v1.2.0 N23 assist: turn data travels with the call (3 global maps go); prompts, JSON reader, machines, chat files out",
  owns=[MI + "assist/assist.ts", MI + "assist/machines.ts", MI + "assist/prompts.ts", MI + "assist/partial_json.ts",
        MI + "assist/chat_files.ts", MI + "assist/partial_json.test.ts", MI + "plan/turn.ts", AN + "wire_turns.ts",
        # 13 Dec: step 2 (the 3 maps) needs these too (builder stopped rather than edit outside owns)
        AN + "wire_ui_overlord.ts", AN + "agent_chat_route.ts", MI + "assist/assist.test.ts", MI + "assist/api.test.ts",
        AN + "wire_turns_r200.test.ts", AN + "wire_turns.test.ts", MI + "assist/assist_stream_r200.test.ts", LEARN],
  accept=ACC("mission", "aux-node"),
  steps=["Why: item N23. assist.ts ~982-1045 keeps recentTurnTimings, recallTexts and replySinks as module-global maps (with "
         "withRecallText, withReplySink, recordTurnTiming, recallTextFor) because AssistRunTurn (~55) passes only the prompt and "
         "session; aux-node wire_turns.ts reads them back. plan/turn.ts has its own copy of the lenient JSON extractor. " +
         TR("trail callers recallTextFor", "trail callers recordTurnTiming", "trail skeleton aux/packages/mission/src/assist/assist.ts"),
         "Widen the AssistRunTurn options to {session_id, profile, recall_text?, onEvent?, onTiming?}; wire_turns.ts takes them from "
         "the options; the three maps and their helpers go.",
         "Move out of assist.ts, unchanged: machines.ts (friendlyMachineName, findMachine, namedMachines), prompts.ts (SYSTEM, "
         "SHAPE, assistPrompt, followUpPrompt, handoffPrompt, retryPrompt), partial_json.ts (readString, readPartialReply, "
         "balancedEnd, extractJson; plan/turn.ts uses it instead of its own), chat_files.ts (fileStore, readAssistChatsSync, "
         "moveLegacyAssistHistory). assist.ts 2,150 -> < 1,300 lines.", TESTS1ST],
  test="partial_json.test.ts: the assist and plan extractors give the old results on the existing fixtures and on truncated "
       "JSON; a turn's recall text and reply events reach wire_turns through the options; mission and aux-node suites green",
  out="splitting ask() into a Turn object (v1.3)."),
 TNC(key="n24", who="t3-claude", pts=4, wave=5, after=["t5a"],
  title="v1.2.0 N24 learn: exploreObjectives (one 808-line function) -> a run context + nav, items and features modules",
  owns=[MI + "learn/objective.ts", MI + "learn/objective_nav.ts", MI + "learn/objective_items.ts", MI + "learn/objective_features.ts",
        MI + "learn/objective.test.ts", LEARN],
  accept=ACC("mission"),
  steps=["Why: item N24. exploreObjectives (objective.ts ~439-1247) has ~60 inner closures and mutable lets, a seed-item pass "
         "(~863-1040) and a feature pass (~1085-1155); the page helpers (home, atStart, openedBy, switchBack, settle, fresh, press, "
         "pressAppWide, CLOSER) are re-created on every call. " + TR("trail skeleton aux/packages/mission/src/learn/objective.ts"),
         "An ExploreRun context record; objective_nav.ts (page helpers, pure given the surface), objective_items.ts (the seed pass; "
         "exploreItemCards already started it), objective_features.ts; one finish(ctx) builds the result. Same results.",
         TESTS1ST],
  test="objective.test.ts: one new case drives both passes on a fake surface and snapshots the result on the old code; all "
       "objective cases green after",
  out="the other learn/ explore modules (v1.3)."),
 TNC(key="n33", who="t3-agy", pts=2, wave=5, after=[],
  title="v1.2.0 N33 canvas page: drop its second copy of approval-class and pause inference; drop the dead chat form",
  owns=[f"{P}/canvas/static/app.mjs", f"{P}/canvas/static/index.html", f"{P}/canvas/static/app.css",
        f"{P}/canvas/src/server/cache.ts", f"{P}/canvas/src/server/static-page.test.ts", f"{P}/canvas/src/server/cache.test.ts", LEARN],
  accept=ACC("canvas"),
  steps=["Why: item N33. canvas/static/app.mjs:90 inferApprovalClass and :105 inferPausedFrom re-derive what "
         "src/server/cache.ts:17 inferApprovalClass and :33 inferNonPausedState already put on every item (the client copy "
         "hardcodes 'submit_unknown_form'). #chat-input ships disabled and the chatForm/btnChatSend listeners only "
         "preventDefault (app.mjs:1122-1126). " + TR("trail callers inferApprovalClass", "trail grep chat-form aux/packages/canvas"),
         "First prove the server sends approval_class and the paused-from field on every item and lease frame (test on cache.ts); "
         "if it does, the client uses them and its two inference functions go; if a frame can come without them, keep the client "
         "copy and say which. Remove the dead chat form, its listeners and its CSS.", TESTS1ST],
  test="cache.test.ts: every item and lease frame carries the two fields; canvas suite green",
  out="mountCanvas split of app.mjs (v1.3)."),
 # ------------------------------------------------------------------ wave 6
 TNC(key="n2b", who="t3-claude", pts=4, wave=12, after=["n2a", "m2", "n3"],
  title="v1.2.0 N2b Go: core.toml parsed once into one typed config; five hand-written readers deleted",
  owns=["core/cmd/trellisd/serve_egress.go", "core/cmd/trellisd/serve_broker.go", "core/cmd/trellisd/fleet.go", "core/cmd/trellisd/memlimit.go", "core/cmd/trellisd/fleet_test.go", "core/cmd/trellisd/serve_broker_test.go", "core/cmd/trellisd/memlimit_test.go", CI + "budget/config.go", CI + "budget/config_fleet.go", CI + "budget/config_test.go", CI + "nousauth/nousauth.go",
        CI + "nousauth/fallback.go", CI + "nousauth/nousauth_test.go", CT + "prototype.go", CT + "pane.go", CT + "pane_test.go",
        CT + "main.go", CT + "coreconfig.go", CT + "coreconfig_test.go", LEARN],
  accept=ACC(go=True),
  steps=["Why: item N2. core.toml is read by budget/config.go (+stripComment/unquote), config_fleet.go, nousauth.go:74 "
         "(+stripComment), fallback.go:63, cmd prototype.go:25 and pane.go:60, each with its own line scanner, and runServe passes "
         "the path on so the file is parsed at least five times at start. " + TR("trail grep core.toml core", "trail ask 'runServe coreConfig'"),
         "All read through internal/tomlsub (card n2a). runServe loads core.toml once into CoreConfig{Budget, Fleet, Nous, "
         "Prototype, Egress, Pane} (coreconfig.go) and passes each table instead of the path.",
         "Leave fleetd/frontdoor_setup.go (it rewrites the file line by line). Pin first: every reader's result on its existing "
         "fixtures equals before.", TESTS1ST],
  test="coreconfig_test.go: one core.toml fixture -> every table equals what the old readers returned (golden values from the "
       "current tests); the file is read once per start (counting reader)",
  out="aux.toml (aux side, n15)."),
 TNC(key="n5", who="t3-claude", pts=4, wave=6, after=["n4"],
  title="v1.2.0 N5 ledger paging owned by package ledger (one Page reader, one event-row scan); API handlers shrink",
  owns=[CI + "ledger/ledger.go", CI + "ledger/query.go", CI + "ledger/import.go", CI + "ledger/page.go", CI + "ledger/page_test.go",
        CI + "api/api.go", CI + "api/audit.go", LEARN],
  accept=ACC(go=True),
  steps=["Why: item N5. handleLedgerRead (api.go, 157 lines, 4 paging loops) and handleAuditExport (audit.go, 142) hold the read "
         "strategy; their matches closure re-implements ledger/query.go eventMatchesFilter; the 17-column event row is listed and "
         "scanned in ledger.go Read and Verify, query.go scanEventRows and import.go. " +
         TR("trail skeleton core/internal/ledger/query.go", "trail callers eventMatchesFilter"),
         "ledger.Page(filter, cursor, limit) -> (events, next) owns index-vs-scan and local-vs-imported; one eventCols const and one "
         "scanEvent(rows); Verify iterates scanEvent. The API keeps only the agent-principal rule. Same results, same 500 cap.",
         TESTS1ST],
  test="page_test.go first, golden from the old handlers: same events and next cursor for index, scan, imported and node_id "
       "filters and the 500 cap; ledger_read_r82_test and ledger_imported_test pass unchanged",
  out="ledger write path."),
 TNC(key="n7", who="t3-agy", pts=1, wave=6, after=["h4"],
  title="v1.2.0 N7 Go test helpers: one copy each (ledger reader x3, set diff x2, policy engine x2) in internal/testkit",
  owns=[CI + "testkit/testkit.go", CI + "testkit/**", CI + "release/release_test.go", CI + "supervisor/supervisor_linux_test.go",
        CI + "supervisor/supervisor_windows_test.go", CI + "egress/egress_test.go", CI + "join/join_test.go",
        CI + "events/events_test.go", CI + "errs/errs_test.go", LEARN],
  accept=ACC(go=True),
  steps=["Why: item N7. readLedgerEvents is copied in release_test.go:111, supervisor_linux_test.go:33, supervisor_windows_test.go:38; "
         "errs_test diffSets == events_test diffKindSets; egress_test testEngine == join_test engine.",
         "internal/testkit (imported only by tests, so never linked into a binary) holds one copy each; the test files use it.",
         TESTS1ST],
  test="all core tests pass; go list -deps ./cmd/... does not contain internal/testkit",
  out="Windows privileged helpers (t6); e2e helpers (t6)."),
 TNC(key="n11", who="t3-claude", pts=5, wave=6, after=["n10"],
  title="v1.2.0 N11 agent-runtime loop.ts: one TurnStop value instead of 8 flags; split into modules (3,021 -> < 1,000)",
  owns=[AR + "loop.ts", AR + "turn_stop.ts", AR + "session_store.ts", AR + "model_call.ts", AR + "idle_capsule.ts", AR + "steer.ts",
        AR + "turn_stop.test.ts", AR + "redact.ts", AR + "fast_privacy.ts", AR + "index.ts", f"{P}/aux-sdk/src/index.ts", LEARN],
  accept=ACC("agent-runtime", "aux-sdk"),
  steps=["Why: item N11. A turn's outcome is spread over budgetStop, capHit, wallCapHit (== capHit.reason 'wall_cap'), "
         "denialBreakerDetail, visionStopDetail, errorResult, cancelled, clarifyText; finalizeTurn (~2685-2775) rebuilds the stop "
         "reason with a 7-step if/else whose order is the policy. The abort fan-out is pasted in the wall timer (~1814) and the hard "
         "stop (~1984). " + TR("trail skeleton aux/packages/agent-runtime/src/loop.ts", "trail callers finalizeTurn"),
         "turn.stop: TurnStop (one union), set once, first writer wins (= today's precedence, pinned by test); one table maps it to "
         "stop reason, synthetic text, guard notice and error event; turn.abortAll() replaces the pasted fan-out.",
         "Split: session_store.ts (createSession, rebuildSessionFromLedger, warm), model_call.ts (executeWithRetryAndFallback, "
         "budget), idle_capsule.ts (+ compaction), steer.ts (steer, btw, follow-ups); AgentRuntime stays the RPC facade. Also: "
         "export redactSecrets and REDACTED from the aux-sdk index; delete the redact.ts shim; importers use @trellis/aux-sdk.",
         TESTS1ST],
  test="turn_stop.test.ts first, on the old code: for each pair of stop causes in one turn, stop reason and text equal today's; "
       "agent-runtime suite green; wc -l loop.ts < 1000",
  out="process model, LRU (m7)."),
 TNC(key="n12", who="t3-agy", pts=2, wave=6, after=["h3", "n13"],
  title="v1.2.0 N12 delete re-export shims and alias names (tools atomic_file.ts, atomicWrite); checkpoints uses shared save",
  owns=["aux/pnpm-lock.yaml", f"{P}/tools/src/index.ts", f"{P}/tools/src/atomic_file.test.ts", f"{P}/tools/src/atomic_file_retry.test.ts", f"{P}/skills/src/usage.ts", MI + "browserext/pairing_store.ts", MI + "openapp/service.ts", MI + "rules/drafts.ts", f"{P}/tools/src/atomic_file.ts", f"{P}/tools/src/files.ts", f"{P}/skills/src/common.ts", f"{P}/skills/src/adopt.ts",
        f"{P}/skills/src/curator.ts", f"{P}/skills/src/notes.ts", f"{P}/skills/src/skills.ts", f"{P}/skills/src/usage.ts",
        f"{P}/fleet/src/minion/update.ts", MI + "minionui/ui.ts", MI + "team/team.ts", MI + "chat/work.ts", MI + "welcome/isolation.ts",
        MI + "welcome/welcome.ts", MI + "canvasstate/state.ts", MI + "learn/seed.ts", MI + "learn/vocab.ts", MI + "plan/skills_sync.ts",
        f"{P}/checkpoints/src/store.ts", f"{P}/checkpoints/src/store.test.ts", f"{P}/checkpoints/package.json", LEARN],
  accept=ACC("tools", "skills", "fleet", "mission", "checkpoints"),
  steps=["Why: item N12. tools/src/atomic_file.ts only re-exports @trellis/aux-sdk 'to keep the old import path'; 9 files import "
         "it by a relative path (fleet minion/update.ts, mission minionui/ui.ts, team/team.ts, chat/work.ts, welcome/isolation.ts, "
         "welcome/welcome.ts, canvasstate/state.ts, learn/seed.ts, learn/vocab.ts). tools/src/files.ts and skills/src/common.ts "
         "export `atomicWrite = atomicWriteFile` (a second name). checkpoints/src/store.ts:63 has its own atomicWriteFile with no "
         "fsync and no rename retry (Windows).",
         "Import from @trellis/aux-sdk; delete the shim and both aliases (callers use atomicWriteFile). This card MAY add the "
         "dependency '@trellis/aux-sdk': 'workspace:*' to checkpoints/package.json (no other package.json change); store.ts uses "
         "the shared save.", TESTS1ST],
  test="the five suites green; git grep -nE 'tools/src/atomic_file|atomicWrite\\b' finds nothing; store.test.ts: a manifest "
       "write leaves no temp file",
  out="canonical JSON copies (different semantics, v1.3)."),
 TNC(key="n15", who="t3-claude", pts=4, wave=6, after=["n14", "m10", "m0b"],
  title="v1.2.0 N15 aux.toml read once into one typed config; TOML-subset parser out of config.ts (1,047 -> < 700)",
  owns=[AN + "missions.test.ts", AN + "config.ts", AN + "toml_subset.ts", AN + "config.test.ts", AN + "background.ts", AN + "fleet.ts", AN + "minion_pages.ts",
        AN + "missions.ts", AN + "tailnet.ts", AN + "wire_changes_minion.ts", AN + "wire_services.ts", AN + "wire_ui_minion.ts",
        AN + "main.ts", LEARN],
  accept=ACC("aux-node"),
  steps=["Why: item N15. aux.toml is read and parsed in 13 places in 8 files (config.ts ~847, 989, 1009, 1020, 1037; "
         "background.ts ~76; fleet.ts ~117; minion_pages.ts ~129; missions.ts ~229; tailnet.ts ~147, 168; wire_changes_minion.ts "
         "~69), each with `configDir ? (readTomlFile(path.join(configDir, 'aux.toml')) ?? {}) : {}` and private str/pos/table "
         "coercers. " + TR("trail grep aux.toml aux/packages/aux-node/src", "trail callers readTomlFile"),
         "loadAuxToml(configDir): AuxToml in config.ts (one decoder per section, the defaults each reader has today), called once "
         "at node start and passed down. Move the TOML-subset parser (config.ts ~80-530) unchanged into toml_subset.ts. Also "
         "missions.ts:219 originAllowed(_apps, url) ignores _apps: drop the parameter.",
         "Some tests read main.ts / wire_services.ts source text (panes.test.ts, wire_trust_minion.test.ts, "
         "missions_watch_pictures.test.ts): keep those exact lines; if one must change, stop and list it.", TESTS1ST],
  test="config.test.ts: one aux.toml fixture -> loadAuxToml gives the values each old reader returned; a missing file gives the "
       "defaults; the file is parsed once per start (counting reader)",
  out="the startOverlord split (n17)."),
 TNC(key="n16a", who="t3-claude", pts=5, wave=6, after=["n13"],
  title="v1.2.0 N16a wire_learn.ts split 1: explore port, ext recording, repair and step learning into own modules",
  owns=[AN + "wire_learn.ts", AN + "learn_explore_port.ts", AN + "learn_ext_recording.ts", AN + "learn_repair.ts", AN + "learn_step.ts",
        AN + "wire_learn.test.ts", LEARN],
  accept=ACC("aux-node"),
  steps=["Why: item N16. createLearnWiring (wire_learn.ts ~1430-3643) is one 2,213-line closure holding ~15 subsystems with "
         "shared mutable state; close() (~3601-3640) tears ~15 resources down by hand. " +
         TR("trail skeleton aux/packages/aux-node/src/wire_learn.ts", "trail ask 'explorePort repairHooks stepRecs'"),
         "Move 4 subsystems out, each a factory that takes what it uses as parameters and returns {api, dispose}: explorePort "
         "(~2578-2962), ext recording (~3036-3206), repair hooks (~3225-3316), step learning (~3327-3406). close() runs one "
         "disposer list.", TESTS1ST],
  test="wire_learn.test.ts: close() disposes every module exactly once (spy); the wire_learn suites green unchanged",
  out="part 2 (n16b)."),
 TNC(key="n18", who="t3-claude", pts=4, wave=6, after=["m5b", "t3"],
  title="v1.2.0 N18 aux-node MemoryService (1,663-line class) split: history, skill health, manage rows, sleep inputs",
  owns=[AN + "memory.ts", AN + "memory_history.ts", AN + "memory_skill_health.ts", AN + "memory_manage.ts", AN + "memory_sleep.ts",
        AN + "memory.test.ts", LEARN],
  accept=ACC("aux-node"),
  steps=["Why: item N18. MemoryService (memory.ts ~364-2027) holds recall/remember, history search/grep/expand, capsules, "
         "outcomes, notes, skill health and reviews, owner changes, save-check and conflicts, facts, sleep inputs, importance and "
         "five list projections, and reaches the global background service (#queue -> nodeBackground()). " +
         TR("trail skeleton aux/packages/aux-node/src/memory.ts", "trail callers nodeBackground"),
         "Move history, skill health, manage/list rows and sleep inputs into the four modules; MemoryService keeps the DB handle and "
         "the bus methods as one-line delegations; the background enqueue is passed in, not read from nodeBackground(). Bus method "
         "names and replies unchanged.", TESTS1ST],
  test="memory.test.ts: one call per bus method gives the same reply before/after (snapshot); wc -l memory.ts < 1000",
  out="typed bus params (v1.3)."),
 # ------------------------------------------------------------------ wave 7
 TNC(key="n6", who="t3-agy", pts=2, wave=13, after=["n2b", "n4"],
  title="v1.2.0 N6 Go boundaries: one restart result type; term accounts typed (no any adapter in runServe)",
  owns=["core/internal/api/gen/main.go", "schema/v1/core-api.json", CI + "api/restart.go", CI + "fleetd/frontdoor_restart.go", CI + "term/term.go", CI + "term/term_test.go", CT + "main.go", LEARN],
  accept=ACC(go=True),
  steps=["Why: item N6. api.RestartResult (restart.go:22) has the same fields as fleetd.RestartResponse "
         "(frontdoor_restart.go:26); runServe copies one into the other in two closures (main.go ~642-656). term.Config.Accounts is "
         "`any // an agentLister` (term.go:64, type-asserted at ~179; main.go ~629 builds `var termAccounts any`).",
         "Define the result once in fleetd; api uses it; the two closures go. Type Accounts as the agentLister interface.", TESTS1ST],
  test="restart and term tests pass unchanged; a compile-time assertion that the accounts value implements agentLister",
  out="fleetd Runtime overlord/minion split (v1.3)."),
 TNC(key="n16b", who="t3-claude", pts=5, wave=7, after=["n16a"],
  title="v1.2.0 N16b wire_learn.ts split 2: pane actor interceptors instead of patching actor.act; file < 1,000 lines",
  owns=[AN + "wire_learn.ts", AN + "learn_tool_access.ts", AN + "learn_api_capture.ts", AN + "learn_agent_watch.ts",
        AN + "learn_trials.ts", AN + "wire_learn.test.ts", f"{P}/pane/src/controller/act.ts",
        f"{P}/pane/src/controller/act_interceptor.test.ts", LEARN],
  accept=ACC("aux-node", "pane"),
  steps=["Why: item N16. hookActor (~1797-1885) replaces actor.act AND actor.driver.snapshot and restores them with "
         "hasOwnProperty plus a 'someone wrapped on top' escape; hookRepair (~3275-3316) swaps actor.act again; ctl.open is replaced "
         "by guardedOpen (~2970-2980). " + TR("trail skeleton aux/packages/pane/src/controller/act.ts", "trail callers hookActor"),
         "PaneActor.use(interceptor) -> dispose in act.ts (before(request), after(outcome), onSnapshot(view), registration order). "
         "Explore check, download refusal, off-site bounce, feature capture and repair become interceptors; all "
         "had/prev/orig/wrapped/restore code goes.",
         "Move the tool client + approvals (~1540), API capture ports (~1625), Watch/Learn sessions (~1730-2310) and test "
         "panes/arrival/trials (~3406-3498) into the four modules. The ext-tab vs desktop forks (ext?.isExtId(paneId), 6 places) "
         "pick the backend once per pane id inside them. Duck-typed checks on methods the interface already requires (typeof "
         "ext.status !== 'function') go.", TESTS1ST],
  test="act_interceptor.test.ts: interceptors run in order, dispose removes only its own, a refusing before() gives the same "
       "outcome the patch gave; wire_learn suites green; wc -l wire_learn.ts < 1000",
  out="act.ts process-wide setters (setApprovalHoldMs, setSkillRunner: v1.3)."),
 TNC(key="n16c", who="t3-claude", pts=3, wave=9, after=["n16b", "n40"],
  title="v1.2.0 N16c learn repair and the open guard become pane actor interceptors (left over from N16b)",
  owns=[AN + "learn_repair.ts", AN + "learn_explore_port.ts", AN + "wire_learn.test.ts", AN + "wire_learn_repair.test.ts", LEARN],
  accept=ACC("aux-node"),
  steps=["Why: item N16 step 2 was only half done in N16b (review cycle 3 of t_2a641047, 13 Dec): hookRepair in learn_repair.ts (~93-116) still swaps the pane actor's act by hand with had/prev/orig/wrapped/restore, and the ctl.open guard in learn_explore_port.ts (~468-486, rawOpen/ownOpen/delete) is still a manual patch. N16b added useActInterceptor (aux-node) on top of PaneActor.use (pane/src/controller/act.ts). " + TR("trail callers useActInterceptor", "trail skeleton aux/packages/aux-node/src/learn_repair.ts"),
         "Convert hookRepair to useActInterceptor: its before() disposes itself when service.repairing() is off. Convert the open guard the same way, or, if PaneActor has no hook for open, say so in the handoff and leave it with a one-line reason. All had/prev/orig/wrapped/restore code in learn_repair.ts goes. Behaviour stays the same: wire_learn_repair.test.ts passes unchanged except where it asserts actor.act !== original (change that to assert the interceptor ran and was disposed).",
         "Handoff: wc -l before/after for the owned files. Truthful Trail learning.", TESTS1ST],
  test="tests: a hand-over repair refuses/repairs through the interceptor and is disposed when repairing() turns off; the old act is never swapped by hand",
  out="the pane-hook code in aux-node has one mechanism (interceptors)."),
 TNC(key="n17", who="t3-claude", pts=5, wave=7, after=["n15", "t2"],
  title="v1.2.0 N17 missions.ts: startOverlord split into overlord_* modules; mission exports its port types (59 casts go)",
  owns=[AN + "missions.ts", AN + "overlord_chat.ts", AN + "overlord_plan.ts", AN + "overlord_judge.ts", AN + "overlord_web.ts",
        AN + "missions.test.ts", MI + "index.ts", LEARN],
  accept=ACC("aux-node", "mission"),
  steps=["Why: item N17. startOverlord (missions.ts ~715-2210) is a 1,495-line closure with 59 `as never` casts where aux-node "
         "adapters and @trellis/mission types drifted (createGapHandler ~851-889, planMission ~1091, missionPlainName x7, "
         "listMissions ~1409). " + TR("trail skeleton aux/packages/aux-node/src/missions.ts",
                                      "trail grep 'as never' aux/packages/aux-node/src/missions.ts"),
         "Export the port types the casts hide (GapDeps, PlanDeps, MissionRecord, ...) from mission/src/index.ts; type the adapters "
         "once; 0 `as never` left in missions.ts. Split into overlord_chat/plan/judge/web. Exported names other packages import stay.",
         TESTS1ST],
  test="git grep -c 'as never' missions.ts = 0; missions and mission suites green; wc -l missions.ts < 1000",
  out="fleet.ts startOverlord/startMinion naming."),
 TNC(key="n20", who="t3-agy", pts=3, wave=7, after=["n12", "m10"],
  title="v1.2.0 N20 mission: one HTTP helper module (read body, send JSON, error status) instead of ~47 copies",
  owns=[MI + "http.ts", MI + "http.test.ts", MI + "*/api.ts", MI + "browserext/http.ts", MI + "canvasstate/minion_panes.ts",
        MI + "chat/minion_agents.ts", MI + "judge/confirm.ts", MI + "learn/health_http.ts", MI + "learn/plan_journal_http.ts",
        MI + "memory/memory_http.ts", MI + "minionui/ui.ts", MI + "team/team.ts", MI + "terminal/service.ts", MI + "trust/audit.ts",
        MI + "trust/recommend.ts", MI + "voice/server.ts", MI + "web/routes.ts", LEARN],
  accept=ACC("mission"),
  steps=["Why: item N20. 27 route modules each define json/send/sendJson (24 copies), readBody/readJson (13), fail (10) and a "
         "code -> status map (14). They drifted: a bad JSON body is {} in some, E_BAD_REQUEST in others, OpenAppError in openapp; "
         "5 of the 13 body readers cap the size (8 KB to 256 KB), 8 read without a cap; headers differ. " + TR("trail grep 'function readBody' aux/packages/mission/src"),
         "src/http.ts: readJsonObject(req, {maxBytes, badJson}), sendJson(res, status, body, headers?), sendError(res, err), one "
         "ERROR_STATUS map. Each module passes options that keep its CURRENT behaviour (pin per module first). Making bad JSON a "
         "400 and capping every body is an owner decision listed in the design file: do not change it here.", TESTS1ST],
  test="http.test.ts: empty body, bad JSON (both modes), over the cap, error -> status; each module's existing route tests green",
  out="the route-table helper; coerce helpers (n21)."),
 TNC(key="m8b", who="t3-claude", pts=2, wave=12, after=["m8", "b1"],
  title="v1.2.0 M8b version API finds the aux manifest from node_modules/@trellis/mission (M8 broke it)",
  owns=[MI + "web/version.ts", MI + "web/version.test.ts", "scripts/test_release.py", LEARN],
  accept=ACC("mission"),
  steps=["Why: item M8 (found on the Ryzen install of v1.2.0, 13 Dec). After M8 the aux bundle has no packages/ dir: mission lives at "
         "node_modules/@trellis/mission/src/web/version.js. DEFAULT_AUX_MANIFEST in web/version.ts is new URL('../../../../manifest.json') "
         "= <bundle>/ when mission sat under packages/, but = <bundle>/node_modules/ now. So GET /mission/api/version answered version \"\" "
         "(source none), the install smoke failed, and the release-deploy waited for a version that never came. "
         "Fix: try both places (../../../../manifest.json for the repo layout, ../../../../../../manifest.json for the bundle), first one that exists wins; "
         "no other path in the packages needs this (checked: every other import.meta.url path goes to a sibling package, which still works).",
         "Test first, failing before: version.test.ts resolves the manifest from a fake bundle tree laid out as node_modules/@trellis/mission/src/web "
         "and from the packages/ tree; and scripts/test_release.py (or the nearest release test) asserts the built bundle contains manifest.json at the "
         "place the resolver reaches from node_modules/@trellis/mission/src/web. " + TR("trail grep 'DEFAULT_AUX_MANIFEST' aux/packages/mission/src"),
         TESTS1ST],
  test="version.test.ts: manifest found from both layouts; release test: bundle manifest reachable from the stripped mission package",
  out="the install itself: the release-deploy smoke on Ryzen is the proof."),
 TNC(key="k1", who="t3-claude", pts=3, wave=14, after=["m8b", "k2"],
  title="v1.2.0 K1 exploring never overwrites a clean working skill: test old and new, keep the better one",
  owns=[MI + "learn/service*.ts", MI + "learn/skill_duel*.ts", MI + "learn/near_copy*.ts", MI + "learn/explore_skill*.ts", MI + "learn/objective_nav*.ts",
        MI + "learn/skill_run.ts", AN + "wire_learn.ts", AN + "learn_explore_port.ts", AN + "wire_learn_*.test.ts", LEARN],
  accept=ACC("mission", "aux-node"),
  steps=["Why: item K1 (owner rule, Cheng 14 Dec). Today updateObjective() in learn/service.ts (called from the save path when the same objective "
         "exists in the same app, and for a not-working near-copy) ALWAYS replaces the skill's steps with the fresh exploring result, even when the old "
         "skill has always worked; a worse run can overwrite a good skill. Owner rule: if the current skill has worked without failure, do not replace it. "
         "Test the existing and the new one again, judge which is better (faster, fewer steps, more robust), keep that one.",
         "Add learn/skill_duel.ts. CLEAN = test.status is working AND the skill's run records (learn/skill_run.ts recordRun: outcome "
         "worked/failed, ms, skill_hash) show no failed run for the current steps_version. In updateObjective (and the near-copy-not-working branch), when the existing "
         "skill is CLEAN: do NOT write it yet. Run service.verify on the existing skill and service.verify(id, pane, {data: candidate}) (the existing dry run: "
         "writes nothing) on the same pane, 2 times each, same inputs. Judge (pure, unit-tested): the candidate must pass all its runs, else the old stays. Candidate wins only if it is better on at least one of (a) median ms lower by 10% or more, (b) fewer steps, (c) a more robust way "
         "(tool or API way beats read beats click), and is not worse than the old on the others by more than 10% "
         "ms or 1 step. A tie keeps the old. App not open, unsafe to test (unsafeReason), or a run throws: the old stays untouched.",
         "Old wins: leave the skill file as it is, audit learn_kept {skill, old, new: steps, ms, passes}, say so in the exploring summary in plain words. New wins: today's updateObjective write "
         "but with the candidate's duel result stored as its test (working, at, reason with the numbers) so it is not tested a third time. Existing skill NOT clean (not working, untested, failed run on record): replace as today.",
         "Tests first, each failing before the change (skill_duel.test.ts + service.test.ts with the fake pane the learn tests already use): clean old + worse new "
         "(more steps) -> old kept, file bytes unchanged, learn_kept audited; clean old + faster/shorter new, both pass twice -> new written, version + 1, old steps kept; "
         "new fails one run -> old kept; old has a failed run on record -> replaced without a duel; app not open or unsafe -> old kept; tie -> old kept. "
         "" + TR("trail grep 'updateObjective' aux/packages/mission/src"),
         TESTS1ST],
  test="skill_duel.test.ts + service.test.ts: six cases above, each red before / green after",
  out="exploring over a working skill keeps it unless the new one tests better."),
 TNC(key="k2", who="t3-claude", pts=3, wave=13, after=["m8b"],
  title="v1.2.0 K2 exploring typed on the machine starts at once; sent from the overlord to a minion it asks first",
  owns=[AN + "learn_agent_watch.ts", AN + "learn_agent_watch.test.ts", AN + "wire_learn.ts", AN + "wire_learn_explore_origin.test.ts",
        AN + "wire_source_chat.ts", AN + "wire_ui_overlord.ts", AN + "wire_ui_minion.ts", AN + "learn_explore_port.ts", AN + "wire_learn*.test.ts", AN + "wire_explore_hosts_r152.test.ts",
        MI + "assist/explore_chat.ts", MI + "assist/explore_chat.test.ts", LEARN],
  accept=ACC("aux-node", "mission"),
  steps=["Why: item K2 (owner rule, Cheng 14 Dec). B1/R210 removed the exploring approval card for EVERY start: startWatchOnce in learn_agent_watch.ts "
         "starts at once and never looks at who asked (no origin check; found while reading it for the owner's question). The owner's rule is narrower: "
         "whatever the owner types on THIS machine's chat is already the approval (no card). A card is needed only when the exploring task is SENT from "
         "another place (a human or an agent on the overlord, or a mission, sending it by chat to a minion): then the person at the minion's machine must approve.",
         "Find how the request arrives: the overlord adds a canvas-hint line to the explore message for a minion (assist/explore_chat.ts splitCanvasHint) and "
         "the work note before 'Owner:' words (wire_source_chat.ts). Carry one fact down to startWatchOnce: asked_here = typed by the owner in this machine's own "
         "chat; asked_remote = arrived from another machine or an agent's tool call. Do not guess: mark remote whenever the origin is not proven local. "
         "asked_here starts at once (as B1 does now). asked_remote asks this machine's owner first with the card B1 removed (askOwner, same wording as before B1, "
         "waits until answered, deny stops), once per start. The overlord's own machine counts as 'here' for what its owner types there.",
         "Tests first, each failing before the change (wire_learn_explore_origin.test.ts): owner types explore here -> starts, 0 cards; same request arriving "
         "from the overlord/minion link -> exactly 1 card, nothing starts until approve, deny -> nothing starts; agent tool call with no owner turn -> 1 card; "
         "origin unknown -> 1 card. The existing B1 tests (owner chat, no card) must still pass. " + TR("trail grep 'startWatchOnce' aux/packages/aux-node/src", "trail callers startWatch"),
         TESTS1ST],
  test="wire_learn_explore_origin.test.ts: local owner starts at once; remote or unknown origin asks once",
  out="exploring typed on effibit01 starts at once; sent from the overlord it asks the person at effibit01."),
 TNC(key="k3", who="t3-claude", pts=3, wave=13, after=["m8b"],
  title="v1.2.0 K3 settings menu gets back: edit this mission, archive, delete, clean up, delete archived (lost in v1.1.2)",
  owns=[ST + "operate.html", ST + "operate.mjs", ST + "operate-*.mjs", ST + "operate.css", ST + "operate-shell.css", ST + "operate*.test.mjs", ST + "mission-label.test.mjs", ST + "stop.mjs", MI + "ui/operate_menu_missions.static.test.ts", LEARN],
  accept=ACC("mission"),
  steps=["Why: item K3 (owner report, Cheng 14 Dec). The v1.1.2 minimal-page card (R198-B1, commit 2fa05cfe) took these out of the gear menu with no other way to reach them: "
         "Missions (opens mission-setup.html for the shown mission: edit name, objective, details), New mission, Archive this mission, Clean up old missions..., Delete this mission..., "
         "Delete all archived.... So the owner cannot edit, archive or delete a mission. The setup page and its Delete button still exist (mission-setup.html btn-delete-mission); the "
         "archive and cleanup dialogs (archive-dialog, cleanup-dialog) were removed from operate.html too. Reference of how it worked: git show 2fa05cfe~1:aux/packages/mission/static/operate.html and operate.mjs.",
         "Put back, in the Settings menu, in the old order after Owner and AI / Plan & alerts: 'Missions' (opens ./mission-setup.html with the SHOWN mission id so it edits that mission, not a new one), "
         "'New mission' (./mission-setup.html?new=1), 'Archive this mission', 'Clean up old missions...', 'Delete this mission...', 'Delete all archived...', with their confirm dialogs and the "
         "same calls they made before (take them from 2fa05cfe~1; reuse today's page-kit helpers, no second copy of anything that exists now). Keep the R198 rules: one clear mission selector, "
         "no extra buttons outside the gear menu. Disabled with a one-line reason when there is no mission or it is already archived.",
         "Tests first, each failing before the change (operate-menu-missions.test.mjs run through the bridge ui/operate_menu_missions.static.test.ts, the page-kit fake DOM the operate tests use): the menu has the six items; Missions links to the setup page with the "
         "shown mission id; Archive asks then archives the shown mission; Delete asks then deletes it; Clean up and Delete all archived ask then call their routes; none shows without a mission. " + TR("trail grep 'menu-archive-mission-btn' aux/packages/mission", "trail callers archiveMission"),
         TESTS1ST],
  test="operate-menu-missions.test.mjs: six menu items, each with its confirm, red before / green after",
  out="the gear menu lists Missions, New mission, Archive, Clean up, Delete, Delete all archived."),
 TNC(key="k4", who="t3-agy", pts=3, wave=14, after=["k3"],
  title="v1.2.0 K4 a stopped mission can be started again; Stop shows whenever a mission runs (owner report)",
  owns=[ST + "operate-startbar.mjs", ST + "operate-startbar.test.mjs", ST + "operate.mjs", ST + "operate-*.mjs", ST + "stop.mjs", ST + "stop.test.mjs", ST + "operate*.test.mjs", MI + "mission/**", MI + "ui/operate_startbar.static.test.ts", LEARN],
  accept=ACC("mission"),
  steps=["Why: item K4 (owner report, Cheng 14 Dec): the Stop button is missing, and after stopping a mission it cannot be started again. Known cause of the second: operate-startbar.mjs "
         "startAvailability() answers a failed mission with 'Failed - it cannot be restarted. Say new mission' (D15), and a stopped mission ends as failed, so Start and Continue are gone for good. "
         "The first is not yet explained: find it by REPRODUCING it (step 2), do not guess.",
         "Reproduce first (the static test runs through the bridge ui/operate_startbar.static.test.ts) with the page-kit fake DOM and the mission API fakes the operate tests use: (a) a running mission shows the Stop button (#estop in #stop-slot, stop.mjs) and the bar's Stop; "
         "find every state in which it is missing (blocked question/approval, judging, just after start, a minion page) and write one failing test per missing case. (b) stop a running mission, then try Start/Continue.",
         "Fix: a mission the owner stopped (not one that really failed) can be started again from the step it stopped at: Continue on the start bar with a one-line hint, same as a blocked mission's Continue "
         "(use the existing /continue route; only if the mission core refuses a stopped mission, change mission/** minimally and test it). A really failed mission keeps today's New mission rule. "
         "Stop is shown whenever the selected mission is running or blocked, on the overlord and on a minion page.",
         TESTS1ST],
  test="operate-startbar.test.mjs + stop.test.mjs: stopped mission offers Continue; Stop visible in every running/blocked state",
  out="after Stop the owner can Continue; the Stop button is always there while a mission runs."),
 TNC(key="k5", who="t3-agy", pts=3, wave=15, after=["k3"],
  title="v1.2.0 K5 minion page: Take over keeps Take over / Pause / Hand back on screen so the owner can hand back",
  owns=[ST + "minion-operate.mjs", ST + "minion-operate.css", ST + "minion-operate.html", ST + "minion-operate.test.mjs", "aux/packages/canvas/static/app.mjs",
        "aux/packages/canvas/static/app.css", "aux/packages/canvas/static/app.test.mjs", MI + "ui/minion_takeover.static.test.ts", LEARN],
  accept=ACC("mission"),
  steps=["Why: item K5 (owner report, Cheng 14 Dec): on a minion's page, after pressing Take over the whole line (Take over, Pause, Hand back) disappears, so the owner cannot hand back. "
         "Code facts so far: the controls are in the canvas page's #lease-controls (canvas/static/index.html, app.mjs updateLeaseUi sets only .disabled, never hides); when the canvas is embedded "
         "(body.embed) app.mjs moves #lease-controls to sit above the stage, and the minion page (minion-operate.mjs) posts its height and may scroll or resize the iframe. "
         "The cause is NOT proven: it could be the embed moving the bar out of view on focus/scroll, the iframe height collapsing, or the minion page re-rendering the embed on the lease change.",
         "Reproduce first: in the node fake-DOM test, mount the minion page with an embedded canvas, set the lease to human (take over) and assert #lease-controls is still in the DOM, not hidden and "
         "inside the iframe's visible area, with Hand back enabled; also with the canvas stage focused (take over focuses the overlay canvas). One failing test per way it goes missing you find. "
         "The overlord's Operation page has the same bar: pin it there too if it shares the code.",
         "Fix the cause you proved, smallest change. Hand back must stay reachable the whole time the owner holds the lease, even if the frame is tall or scrolled.",
         TESTS1ST],
  test="minion_takeover.static.test.ts: after take over, the lease bar is still shown and Hand back works",
  out="on the minion page the owner can take over and always hand back."),
 TNC(key="k6", who="t3-claude", pts=2, wave=14, after=["m8b"],
  title="v1.2.0 K6 chat: 'close it' / 'close' closes the shown app; a short list of what the owner can type",
  owns=[MI + "assist/chat_actions.ts", MI + "assist/chat_actions.test.ts", MI + "assist/chat_hints.ts", MI + "assist/chat_hints.test.ts", LEARN],
  accept=ACC("mission"),
  steps=["Why: item K6 (owner report, Cheng 14 Dec). On effibit01 the owner typed 'close it' about an app open in the canvas and the agent answered that the browser panel cannot be hard terminated "
         "(model free text, not our code: no such words in the source). chat_actions.ts parseChatAction only matches the exact words 'close app' / 'close the app', so 'close it' fell through to the model. "
         "The R198 minimal page removed the Open app / Close buttons, so these words are now the only way. Apps open in Kheira's canvas, not as tabs of the owner's browser: that is by design.",
         "Widen the close words in chat_actions.ts (same return: close_app, closing the app in the canvas): close it, close this, close that, close app, close the app, close the app in the canvas, close <app name> when "
         "exactly one open pane matches. Never match a bare 'close' mid-sentence ('close the gap'), a mission ('close mission X' is not ours) or a file. Add chat_hints.ts: one function returning a 6-line plain list "
         "('open <app or address> [on <machine>]', 'close the app', 'stop', 'new mission', 'archive mission <name>', 'delete mission <name>') for the chat to show when the owner types 'help' or 'what can I type'.",
         "Tests first, failing before: each close phrase maps to close_app; the do-not-match cases stay undefined (reach the model); 'help' returns the list and every command in it is accepted by parseChatAction (no dead hint). "
         + TR("trail grep 'close_app' aux/packages/mission/src", "trail callers parseChatAction"),
         TESTS1ST],
  test="chat_actions.test.ts + chat_hints.test.ts: close phrases, no false match, hint list matches the parser",
  out="typing 'close it' closes the app in the canvas; 'help' lists what can be typed."),
 TNC(key="k7", who="t3-agy", pts=3, wave=16, after=["k6", "k5"],
  title="v1.2.0 K7 apps open in the owner's real browser by default; 'in the canvas' / 'in Kheira' opens the canvas one",
  owns=[MI + "openapp/auto.ts", MI + "openapp/auto.test.ts", MI + "openapp/service.ts", MI + "openapp/service.test.ts", MI + "openapp/minion.ts", MI + "openapp/minion.test.ts",
        AN + "minion_pages.ts", AN + "wire_open_app*.test.ts", MI + "assist/chat_actions.ts", MI + "assist/chat_actions.test.ts", MI + "assist/prompts.ts", MI + "assist/prompts.test.ts", ST + "open-app.mjs", ST + "open-app.test.mjs", ST + "operate-panes.mjs", ST + "operate-panes.test.mjs", ST + "minion-operate.mjs", ST + "minion-operate.html", ST + "minion-operate.test.mjs", MI + "ui/open_app_dialog.static.test.ts", LEARN],
  accept=ACC("mission", "aux-node"),
  steps=["Why: item K7 (owner decision, Cheng 14 Dec): with the R198 page there is no panel to choose where an app opens, so the default must be the owner's real browser (the Edge add-on), "
         "not Kheira's own browser in the canvas. Today two defaults disagree: the agent's pane_open already opens in the real browser when the add-on is paired and the call says nothing "
         "(aux-node/src/browser_ext.ts implicitReal), but Open app (mission/src/openapp/auto.ts browserMode: only real_browser === true is real; aux-node/src/minion_pages.ts 'false or absent -> own') "
         "defaults to Kheira's own browser. A mission that opens an app on effibit01 therefore showed no tab in the owner's browser.",
         "Change the Open app default to match pane_open: real browser when the request does not say otherwise AND the add-on is paired and answers on that machine; otherwise Kheira's own browser with the "
         "existing note (notSetUpNote / noAnswerNote). real_browser: false (and the explicit own-browser open, trellisOnly) still opens the own browser. Desktop programs (.exe) and non-web urls are unchanged. "
         "The canvas still lists the opened tab by selection (owner rule: nothing hidden); only the place it opens changes.",
         "Tests first, each failing before: no flag + paired -> real_browser; no flag + not paired -> own with notSetUpNote; no flag + paired but silent -> own with noAnswerNote; real_browser:false -> own even when paired; "
         "a desktop exe unchanged; 'open example.com in the canvas' -> own pane even when paired. Flip the auto.test.ts case that pins 'absent -> own'. " + TR("trail grep 'browserMode' aux/packages", "trail callers browserMode"),
         TESTS1ST],
  test="auto.test.ts + service/minion tests: paired -> real browser by default, fallbacks keep their notes",
  out="a mission or Open app on effibit01 opens in the owner's own browser tab when the add-on is paired."),
 TNC(key="k9", who="t3-claude", pts=2, wave=17, after=["k7"],
  title="v1.2.0 K9 'open <app> in canvas / in the Kheira canvas' (natural wording) opens the canvas, not a browser tab",
  owns=[MI + "assist/chat_actions.ts", MI + "assist/chat_actions.test.ts", MI + "assist/prompts.ts", MI + "assist/prompts.test.ts", ST + "open-app.mjs", ST + "open-app.test.mjs", MI + "ui/*.static.test.ts", LEARN],
  accept=ACC("mission"),
  steps=["Why: item K9 (owner report, Cheng 14 Dec, on effibit01, after K7 shipped in 1.2.2): 'I still cant open in the kheira, it always open a browser tab'. Cause (run, not guessed): the words that pick Kheira's own browser are matched by one pattern, "
         "IN_CANVAS in mission/src/assist/chat_actions.ts (same words read by static/open-app.mjs), which accepts only the phrase at the very END: 'in the canvas' or 'in kheira'. Run against real wording it misses "
         "'in canvas', 'in the kheira canvas', 'in kheira canvas', 'inside/within kheira', 'in kheira please', 'in the canvas, not a browser'. A miss falls to the model, and since K7 the default is the real browser, so a tab opens there.",
         "Make the one pattern take natural wording: in / inside / within / on, an optional 'the', then canvas or kheira or 'kheira canvas' or 'kheira's canvas', anywhere in the sentence (before or after the address, before ' on <machine>'), "
         "trailing words like please / not a browser ignored. Keep it ONE shared rule for chat_actions.ts and open-app.mjs (no second copy), and tell the model in prompts.ts the same words. Words that merely contain the letters (e.g. 'canvases.com') must not trigger.",
         "Tests first, each failing before: every phrase in the Why list -> own canvas pane; with a machine ('... in the kheira canvas on effibit01'); plain 'open example.com' still -> real browser; a url containing the word canvas still -> real browser. " + TR("trail grep 'IN_CANVAS' aux/packages", "trail callers IN_CANVAS"),
         TESTS1ST],
  test="chat_actions.test.ts: all natural 'in canvas / in Kheira' wordings open the own canvas; plain open stays real browser",
  out="the owner can say 'open <app> in the kheira canvas' (or similar) and it opens in Kheira's canvas, not a browser tab."),
 TNC(key="k10", who="t3-claude", pts=2, wave=17, after=["k7"],
  title="v1.2.0 K10 a mission that names a machine which is offline must say so, not run on Ryzen (owner report)",
  owns=[MI + "plan/turn.ts", MI + "plan/plan_pinned.test.ts", MI + "plan/r144_machines.test.ts", LEARN],
  accept=ACC("mission"),
  steps=["Why: item K10 (owner report, Cheng 14 Dec): 'in one mission from overlord I asked that effibit be used but the overlord did not and used only its own'. Cause (RUN, not guessed; plan/turn.ts): a machine named only in the mission TEXT is found by namedOnlineMinions, which looks at ONLINE machines only. "
         "effibit01 was offline (overlord fleet.status: 991 missed heartbeats, last seen 18:45; tailscale offline). Real run of applyNamedMachine with a step planned on the overlord: effibit01 online -> step moves to minion:n_eff; effibit01 offline -> step stays minion:n-local and gaps is EMPTY: no word to the owner. "
         "A machine PICKED in the mission setup already fails loudly (plan/turn.ts ~line 1014 'pinned_offline'); a machine named in the text does not.",
         "Make the text-named case behave like the picked case: when the objective or sub-objectives name a machine that the fleet knows but that is offline (registry name, short name, host name; same name rules as namedOnlineMinions / machineNames), the plan must stop with the same plain message (the machine is offline; nothing was planned onto another machine) and the owner is told in the mission chat, never silently planned onto Ryzen. A name that matches no known machine, or a word that only contains it, still pins nothing. If the machine is named AND another named machine is online, keep today's one-named rule.",
         "Tests first, each failing before: effibit01 named in text + offline -> plan stops with the offline message and no step is assigned to the overlord; same + online -> step moves to effibit01 (unchanged); unknown name -> plan as today; 'xeffibit01x' -> as today; picked-in-setup offline -> unchanged. " + TR("trail grep 'namedOnlineMinions' aux/packages", "trail callers pinnedOffline"),
         TESTS1ST],
  test="plan tests: a machine named in the text that is offline stops the plan with a plain offline message; online still moves the steps",
  out="when the owner names a machine in a mission and it is offline, Kheira says so and does not quietly run the work on the overlord."),
 TNC(key="k11", who="t3-claude", pts=2, wave=18, after=["k10"],
  title="v1.2.0 K11 the minion page lists the pane a mission opened on this machine (owner report)",
  owns=[AN + "minion_pages.ts", AN + "minion_pages.test.ts", AN + "panes.ts", AN + "panes.test.ts", ST + "minion-operate.mjs", ST + "minion-operate.test.mjs", MI + "ui/*.static.test.ts", LEARN],
  accept=ACC("mission", "aux-node"),
  steps=["Why: item K11 (owner report, Cheng 14 Dec, mission test1 running on effibit01): 'in the Kheira minion page I cannot see the pane, the pull-down only has Terminal and Assigned task', while the overlord canvas shows it. Cause (RUN against the live machine, not guessed): effibit01 /mission/api/minion/panes lists the pane the mission opened (p-01M9TCGS..., opened_by 'mission', agent holds the lease) but the row has NO mission_id and no session_id (MinionPaneRow in aux-node/src/minion_pages.ts has neither field). "
         "static/minion-operate.mjs visiblePanes() filters by paneMissionId(p): with a mission selected on the page it keeps only panes whose mission id equals the selected mission, and a row with no id never matches, so the pane never appears under its own mission; only the machine view (panes with no mission id) could show it.",
         "Give the pane row the mission it belongs to: when a mission task opens or uses the pane, minion_pages list() returns mission_id (from the session id 'mission:<id>' the pane already carries, panes.ts) so the page's existing paneMissionId() matches. Keep the machine view showing panes with no mission, and a mission view showing that mission's panes (the agent's pane first). Do not change who may touch the pane.",
         "Tests first, each failing before: a pane opened by a mission task is listed with that mission_id; minion-operate with that mission selected lists it in the pull-down; with the machine selected it is not listed twice; an owner-opened pane still lists under the machine. " + TR("trail grep 'paneMissionId' aux/packages", "trail callers MinionPaneRow"),
         TESTS1ST],
  test="minion page: a pane a mission opened shows in the pull-down when that mission is selected",
  out="on the minion page, the pane a mission opened on that machine appears in the pull-down under that mission."),
 TNC(key="k12", who="t3-claude", pts=2, wave=19, after=["k11"],
  title="v1.2.0 K12 a page a mission opens goes to the owner's real browser too when it is paired (owner report)",
  owns=[AN + "browser_ext.ts", AN + "browser_ext.test.ts", AN + "panes.ts", AN + "panes.test.ts", LEARN],
  accept=ACC("aux-node"),
  steps=["Why: item K12 (owner report, Cheng 14 Dec, mission test1 on effibit01): 'why no browser tab for this test 1?'. FAULT REPRODUCED LIVE on Ryzen (v1.2.2, 14 Dec 23:00): with the add-on paired (GET /mission/api/browser/status connected:true) a test mission's pane was p-01M9TGGAMDEY... source 'mission_task' (Kheira's own pane), while the owner's own opens of the same address that day were x-... source browser_ext. The CAUSE is a hypothesis from reading the code, not yet proven (step 3 must prove it with a failing test first): in aux-node/src/browser_ext.ts the own.open rule opens a plain page in the owner's Edge tab (implicitReal) only when the open is plain: `plain` is false for any open that carries a stamp field other than in_canvas, and a mission task's pane_open carries its mission stamp (the pane row says opened_by 'mission'). So a mission's open skips the real browser and opens Kheira's own pane (live: effibit01 /mission/api/minion/panes lists p-01M9TCGS... opened_by mission; browser/status says connected:true, tabs:[]).",
         "Make a page a mission opens follow the same rule as the agent's plain open: while the add-on is paired and answers, open a NEW tab in the owner's real browser (a mission never takes over a tab another session holds: one session per tab); otherwise, or when the owner says in the mission 'in the canvas' / 'in Kheira', or the add-on does not answer, open Kheira's own pane exactly as today, and say which in the step line. Keep the mission stamp on the pane so the minion page still files it under the mission.",
         "Tests first, each failing before: a mission-stamped pane_open with the add-on paired opens a real-browser tab (not an own pane) and keeps its mission tag; same with the add-on not paired -> own pane as today; with real_browser:false -> own pane; an attached owner tab is never reused. " + TR("trail grep 'implicitReal' aux/packages", "trail callers plainStamp"),
         TESTS1ST],
  test="browser_ext tests: a mission's page open goes to a new real-browser tab when the add-on is paired; own pane otherwise",
  out="a page a mission opens appears as a tab in the owner's real browser when the add-on is paired, as the owner expects."),
 TNC(key="k13", who="t3-claude", pts=2, wave=18, after=["k10"],
  title="v1.2.0 K13 /stop typed in a mission's chat stops the mission, not only the chat's turn (owner report)",
  owns=[MI + "assist/commands.ts", MI + "assist/commands.test.ts", MI + "assist/api.ts", MI + "assist/api.test.ts", MI + "assist/assist.ts", MI + "assist/assist.test.ts", LEARN],
  accept=ACC("mission"),
  steps=["Why: item K13 (owner report, Cheng 14 Dec, mission test1): 'when I asked to /stop it stopped but somehow the mission continued for a long while before it stopped'. Found in code and the Ryzen log (aux log 14 Dec): the chat's /stop (assist/commands.ts runChatCommand, POST /mission/api/assist/command) 'ends the running turn and closes its open approvals' and answers 'Stopped.' - it never stops the mission's RUN. The run ended only when the Stop button was pressed ('mission run ended ... stopped by owner ... the mission was stopped while it was running' 21:53:36; effibit01 acknowledged 5 s later). So the chat said Stopped while the mission kept working. "
         "(Not yet reproduced by a failing test: step 3 reproduces it first.)",
         "Make /stop in a MISSION's chat (the command carries mission_id) also stop that mission's run, the same as the Stop button and the words 'stop' typed to the task do (runner halt: the in-flight step, a watch, the agent's turn; no later step runs), and say so plainly in the reply: 'Stopped. The mission test1 is stopped; nothing more will run.' In the Overlord chat or a machine's chat /stop keeps today's meaning (the chat's own turn) and the reply says it did not stop any mission, naming that the Stop button does. Never stop another mission's run.",
         "Tests first, each failing before: /stop with a mission_id stops that mission's run (and a step in flight ends, none after); the reply names the mission; /stop in the Overlord chat leaves running missions alone and says so; a different mission is untouched. " + TR("trail grep 'runChatCommand' aux/packages", "trail callers cancelForChat"),
         TESTS1ST],
  test="assist tests: /stop typed in a mission's chat stops that mission's run; elsewhere it stops only the chat's turn and says so",
  out="/stop in a mission's chat really stops the mission, and the reply says what was stopped."),
 TNC(key="k14", who="t3-claude", pts=3, wave=19, after=["k11", "k13"],
  title="v1.2.0 K14 after Stop the owner can cancel the mission and lift the stop; archive clears the banner (owner report)",
  owns=[ST + "stop.mjs", ST + "stop.test.mjs", ST + "floating.mjs", ST + "minion-operate.mjs", ST + "minion-operate.test.mjs", MI + "ui/*.static.test.ts", LEARN],
  accept=ACC("mission"),
  steps=["Why: item K14 (owner report, Cheng 14 Dec): 'when you stop, I am not able to cancel the mission and must only resume. By archiving the mission the resume is still there and it ends in a state of uncertainty. To recover the only option is to restart Kheira.' Seen in the Ryzen log (14 Dec): right after the Stop, the mission restart failed with 'planner_unavailable: emergency stop is active' (21:54:08), then the mission was archived (21:54:20). (Checked later the same evening: both machines answer GET /ops/stop stopped:false, so the stop had been lifted by then; the 'local:true' in the minion's answer only means 'this is the machine's own answer'.) "
         "In static/stop.mjs the stopped banner offers one action, Resume: confirmResume() lifts the stop (DELETE /ops/stop) and, when state.stoppedMissionId is set, POSTs /missions/<id>/rerun. Nothing in the banner cancels the mission or only lifts the stop, and archiving the mission leaves state.stoppedMissionId pointing at it, so Resume then reruns a mission that is gone.",
         "Give the stopped banner three honest choices: Resume (lift the stop and run the mission again, as today); Cancel mission (lift the stop and cancel/archive the stopped mission, nothing runs); Lift stop only (nothing re-runs). Archiving or deleting a mission from anywhere clears it from the banner (stoppedMissionId) and, when no other mission is stopped, lets Resume only lift the stop. A stopped state must always be recoverable from the page: never needs a Kheira restart. Applies on the overlord page and the minion page (floating.mjs / minion-operate.mjs banners). Do not change what Stop stops.",
         "Tests first, each failing before: banner shows the three choices; Cancel mission lifts the stop and calls archive, no rerun; archiving the stopped mission clears stoppedMissionId and Resume then does not call rerun; Lift stop only calls DELETE /ops/stop and nothing else; a failed rerun leaves a clear message and the stop banner, never a silent half state. " + TR("trail grep 'stoppedMissionId' aux/packages", "trail callers confirmResume"),
         TESTS1ST],
  test="stop banner: Resume, Cancel mission and Lift stop only all work; archiving the mission clears the banner's mission",
  out="after Stop the owner can cancel the mission or only lift the stop, and archiving never leaves a dead Resume."),
 TNC(key="k15", who="t3-claude", pts=3, wave=20, after=["k14"],
  title="v1.2.0 K15 the owner can open the learned skills list to review it, without starting a recording (owner report)",
  owns=[MI + "assist/chat_actions.ts", MI + "assist/chat_actions.test.ts", MI + "assist/prompts.ts", MI + "assist/chat_hints.ts", MI + "assist/chat_hints.test.ts", ST + "learn.mjs", ST + "learn.test.mjs", ST + "chat-cards.mjs", ST + "chat-cards.test.mjs", ST + "operate.mjs", ST + "operate.html", ST + "operate.test.mjs", ST + "minion-operate.mjs", ST + "minion-operate.html", ST + "minion-operate.test.mjs", MI + "ui/*.static.test.ts", LEARN],
  accept=ACC("mission"),
  steps=["Why: item K15 (owner report, Cheng 14 Dec): 'Where is my learned skills page for me to review?' Checked live (14 Dec): Ryzen and effibit01 each hold 53 learned skills (GET /mission/api/learn/skills, all God's Eye View), and static/learn.mjs has the 'Learned skills' list (listHead h3 at line 187). But since R198 the Watch/Learn button is hidden (operate.html 'their buttons are hidden, their panels open here when the chat asks') and the only chat words that open it are 'start learning' / 'start watching', which START A RECORDING. There is no way to open the list just to review.",
         "Add a way to open the learned skills list for review, in the chat words the page already uses: 'show my skills', 'show learned skills', 'open skills', 'list skills' (natural wording, like K9's pattern: in/of, optional 'my'/'learned', also 'review skills') open the Watch/Learn panel on the skills list WITHOUT starting a watch, on the overlord page and on the minion page; say in the reply how many skills and which apps. Add the same words to the chat help hints (K6's CHAT_HINTS) so it can be found. Each skill row keeps what learn.mjs already shows and does (open, review, delete as today); do not add new skill actions.",
         "Tests first, each failing before: each wording -> a page action that opens the list and does not call learn_start; the panel shows the skill rows from the API; 'start learning' still starts a watch; the hints list the new words and every hint is accepted by the parsers (the existing no-dead-hint test). " + TR("trail grep 'learn_start' aux/packages", "trail callers mountLearn"),
         TESTS1ST],
  test="chat: 'show my skills' opens the learned skills list on both pages without starting a recording",
  out="the owner can say 'show my skills' and sees the list of learned skills to review."),
 TNC(key="k18", who="t3-claude", pts=3, wave=23, after=["k21"],
  title="v1.2.0 K18 the skills list shows working skills first and the not-working ones collapsed below (owner request)",
  owns=[ST + "learn.mjs", ST + "learn.test.mjs", ST + "operate.mjs", ST + "operate.html", ST + "operate.test.mjs", ST + "minion-operate.mjs", ST + "minion-operate.html", ST + "minion-operate.test.mjs", MI + "ui/*.static.test.ts", LEARN],
  accept=ACC("mission"),
  steps=["Why: item K18 (owner request, Cheng 14-15 Dec, answered by button 15 Dec): 'For the not working skill do all three': (1) working skills first with the not-working ones collapsed below, (2) one 'Delete all not working' button with a confirm (card K19), (3) one 'Try again' button for the not-working group (card K20). NOT WORKING means exactly two health states in static/learn.mjs HEALTH_STATE_LABELS: 'broken_after_working' and 'never_worked' (owner answer, 15 Dec). 'untested' and 'retired' are NOT not-working. Checked live (14 Dec): Ryzen and effibit01 each hold 53 learned skills; the list is the 'Learned skills' list in learn.mjs (listHead h3 near line 187).",
         "In learn.mjs split the skills the list renders into two groups: first every skill whose health state is not one of the two not-working states (as today, same order, same rows), then a collapsed section titled 'Not working (N)' with the not-working rows inside, closed by default, opened by a click on its title (keyboard operable, aria-expanded). When N is 0 the section does not show. Rows keep every action they have today. Do the grouping in one pure function that K19 and K20 reuse (export it, e.g. splitSkillsByHealth(skills)). The panel is shared by the overlord page and the minion page, so both get it from learn.mjs; touch operate/minion-operate only if the wiring needs it.",
         "Tests first, each failing before: a list of mixed states renders working/untested/retired first and broken_after_working/never_worked inside the collapsed section with the right count; the section is closed by default and opens on click; N=0 shows no section; order inside each group is unchanged. " + TR("trail grep 'HEALTH_STATE_LABELS' aux/packages/mission", "trail callers healthBadges"),
         TESTS1ST],
  test="learn.test.mjs: mixed-state skills list shows working first and the not-working group collapsed below with its count",
  out="the owner opens the skills list and sees the working skills first; the broken and never-worked ones sit in a collapsed section below."),
 TNC(key="k19", who="t3-claude", pts=2, wave=24, after=["k18"],
  title="v1.2.0 K19 one 'Delete all not working' button on the skills list, with a confirm (owner request)",
  owns=[ST + "learn.mjs", ST + "learn.test.mjs", ST + "operate.mjs", ST + "operate.test.mjs", ST + "minion-operate.mjs", ST + "minion-operate.test.mjs", MI + "ui/*.static.test.ts", LEARN],
  accept=ACC("mission"),
  steps=["Why: item K19 (owner request, Cheng 15 Dec): one 'Delete all not working' button with a confirm, for the 'Not working' group built by K18. NOT WORKING = broken_after_working and never_worked only; untested, retired and working skills are never touched.",
         "Inside the K18 'Not working (N)' section add one button 'Delete all not working (N)'. A click opens a confirm that says in plain words how many skills and which apps will be deleted and that this cannot be undone; only the confirm deletes. Delete through the same call a single row already uses (DELETE learn/skills/<id>, learn.mjs near line 1385, with its scope handling), one skill at a time; if one delete fails keep going, then say 'Deleted X of N; Y could not be deleted' with the failed names, and refresh the list. Re-read the list's health states right before deleting (a skill that turned working meanwhile is skipped). Use the splitSkillsByHealth function from K18, do not copy its rule.",
         "Tests first, each failing before: the button shows only when N>0 and carries the count; cancel deletes nothing; confirm deletes exactly the not-working ones and no working/untested/retired one; a failed delete does not stop the rest and is reported; a skill that became working before the confirm is skipped. " + TR("trail grep 'method: \"DELETE\"' aux/packages/mission/static", "trail callers mountLearn"),
         TESTS1ST],
  test="learn.test.mjs: confirm deletes only the broken_after_working and never_worked skills; cancel deletes none",
  out="the owner clears all broken and never-worked skills with one button and one confirm."),
 TNC(key="k20", who="t3-claude", pts=4, wave=25, after=["k19"],
  title="v1.2.0 K20 one 'Try again' button re-learns every not-working skill from scratch (owner request)",
  owns=[ST + "learn.mjs", ST + "learn.test.mjs", ST + "operate.mjs", ST + "operate.test.mjs", ST + "minion-operate.mjs", ST + "minion-operate.test.mjs", MI + "learn/*.ts", MI + "assist/chat_actions.ts", MI + "assist/chat_actions.test.ts", MI + "ui/*.static.test.ts", LEARN],
  accept=ACC("mission"),
  steps=["Why: item K20 (owner request, Cheng 15 Dec, answered by button): a 'Try again' button for the 'Not working' group, and what it does is 'Re-learn the skill from scratch' (his chosen answer, over 're-run the skill check once'). NOT WORKING = broken_after_working and never_worked only.",
         "FIRST find out what already exists and say it in your result: health_http.ts chatWordsFor() suggests the words 'tell Kheira: relearn <skill>' but we have NOT verified that an executable relearn path exists behind them (trail grep 'relearn' aux/packages/mission, trail callers updateObjective, look at learn/service.ts updateObjective and the explore path). Reuse an existing path if there is one. If there is none, build the smallest one: learn again from the skill's saved start URL and objective in its own pane, by the same learning path a normal watch/explore uses, and write the result through updateObjective. K1's overwrite rule stays: a skill that worked is never replaced by a worse result; for a not-working skill the new result replaces the old only if the new one passes its own check, otherwise the old one stays and is reported as 'still not working: <reason>'.",
         "In the K18 'Not working (N)' section add 'Try again (N)'. A click confirms in plain words (how many skills, that each is learned again from scratch and it may take several minutes), then runs the skills one at a time (never in parallel). Owner rule (Cheng 15 Dec, confirmed by button): before EVERY relearn, and before every check of the new result, reset the pane to the skill's saved start address (reload that URL; do not continue from wherever the pane was left) and start from there; the retest of the new result is part of this button, not a separate button. Shows progress 'k of N: <skill>', lets the owner stop it, and ends with 'Now working: X, still not working: Y' with reasons. Use splitSkillsByHealth from K18. Do not touch any working skill.",
         "Tests first, each failing before: the button shows only when N>0; a click asks for confirm and cancel runs nothing; confirm re-learns each not-working skill once in sequence and no working skill; a skill whose new result fails its check keeps the old one; stop ends the run after the current skill. " + TR("trail grep 'relearn' aux/packages/mission", "trail callers updateObjective"),
         TESTS1ST],
  test="learn.test.mjs + service test: Try again re-learns only not-working skills one at a time; a failing result keeps the old skill",
  out="the owner re-learns all broken and never-worked skills with one button."),
 TNC(key="k21", who="t3-claude", pts=5, wave=22, after=["k15"],
  title="v1.2.0 K21 the Keep/Drop/Save review card shows in the chat on the overlord page, minion page and add-on side panel",
  owns=[ST + "chat-cards.mjs", ST + "chat-cards.test.mjs", ST + "learn.mjs", ST + "learn.test.mjs", ST + "operate.mjs", ST + "operate.html", ST + "operate.test.mjs", ST + "minion-operate.mjs", ST + "minion-operate.html", ST + "minion-operate.test.mjs", MI + "assist/learn_review.ts", MI + "assist/learn_review.test.ts", MI + "ui/*.static.test.ts", "aux/packages/browser-ext/src/sidepanel*.ts", "aux/packages/browser-ext/static/sidepanel.*", "aux/packages/browser-ext/static/manifest.json", "aux/packages/aux-node/src/wire_*.ts", "aux/packages/browser-ext/scripts/build.mjs", LEARN],
  accept=ACC("mission", "browser-ext", "aux-node"),
  steps=["Why: item K21 (owner report, Cheng 15 Dec): on effibit01 he used 'use source code' in the add-on side panel; the chat said 'The list is on the card below: Keep or Drop each one... press Save' but there was no card. CHECKED (15 Dec): the card is built (source_chat.ts reviews.begin; routes GET /mission/api/assist/learn-reviews, POST .../learn-review in wire_source_chat.ts + assist/learn_review.ts), but only static/learn.mjs draws its buttons, mounted by operate.mjs into 'learn-slot-main', hidden in operate.html (R198); minion-operate.html/.mjs have no Learn panel; sidepanel.ts has no review rendering. Live: effibit01's minion page answers 404 for GET /mission/api/assist/learn-reviews. Owner decision: show it in the chat under that message on all three.",
         "Draw each review (GET learn-reviews, one chat entry per review) as a chat card under the agent message: app name, one row per op with its title and result ('worked' / 'did not work: <why>' / 'not tried'), Keep, Drop, Rename (a failed one cannot be Kept), Save and Close. A saved or closed review shows its result line, no buttons. Build the card ONCE as a shared module in static/, used by operate.mjs, minion-operate.mjs and sidepanel.ts. Keep the learn.mjs panel working.",
         "Make the two routes reachable from the minion page and the side panel (reuse handleLearnReviewHttp), proven against a real test server. If the add-on changes, bump its version as the ext-update rule requires and say the owner must reload it.",
         "Tests first, each failing before: a fixture review (worked, failed, not-tried op) renders the right rows and buttons on all three surfaces; Keep/Drop/Rename/Save send the right POST and the card updates; Keep on a failed op is refused with the sentence; a saved review has no buttons; minion page and side panel reach a running route. " + TR("trail grep 'learn-review' aux/packages"),
         TESTS1ST],
  test="the source-code review card appears under the chat message with working Keep/Drop/Rename/Save on the overlord page, minion page and add-on side panel",
  out="after 'use source code' the owner sees the Keep/Drop/Save card in the chat and can save the skills."),
 TNC(key="k22", who="t3-claude", pts=3, wave=23, after=["k21"],
  title="v1.2.0 K22 the add-on side panel shows the live status line of what the agent waits on (K17 did not reach it)",
  owns=["aux/packages/browser-ext/src/sidepanel.ts", "aux/packages/browser-ext/src/sidepanel_api.ts", "aux/packages/browser-ext/src/sidepanel_status.test.ts", "aux/packages/browser-ext/scripts/build.mjs", "aux/packages/browser-ext/src/sidepanel_review.test.ts", "aux/packages/browser-ext/static/sidepanel.html", "aux/packages/browser-ext/static/sidepanel.css", "aux/packages/browser-ext/static/manifest.json", LEARN],
  accept=ACC("browser-ext"),
  steps=["Why: item K22 (owner request, Cheng 15 Dec, answered by button): K17 added a live status line ('Waiting for the model reply, 1 min 40 s' / 'Running: ...' / 'Tried X 3 times, refused each time') in static/assist-panel.mjs via static/assist-status.mjs formatAssistStatus. K17's card said the add-on side panel uses the same assist-panel; that was wrong: browser-ext/src/sidepanel.ts has its own chat ('Thinking...' via the waiting flag, R109) and sidepanel_api.ts has its own steps/verbose code, and the installed add-on files on effibit01 (1.2.2, checked 15 Dec) contain no status line (0 matches for formatAssistStatus / 'Waiting for the model'). The owner sees 'Thinking' for minutes with no information.",
         "Give the side panel the same ONE live status line under its chat, built from the data the panel already polls (working flag, steps with timestamps, pending approvals), with the same words and rules as formatAssistStatus. Reuse that one function: import static/assist-status.mjs by package path if the add-on build can bundle it (check how sidepanel.ts is built); if it cannot, move the function into a small shared module both import, and keep assist-panel.mjs working. Never invent a wait; clear when the turn ends; updates every second from the clock; visible whether steps are on or off (/verbose). Bump the add-on version as the ext-update rule requires and say the owner must reload the add-on.",
         "Tests first, each failing before, using the real step shapes: working with no steps for 100 s -> 'Waiting for the model reply, 1 min 40 s'; an action without result -> 'Running: ...'; 3 identical failed results -> the retry line with the count; idle -> empty; the side panel mounts the line and 'Thinking' still works; the side panel and assist-panel give the same text for the same input. " + TR("trail grep 'formatAssistStatus' aux/packages", "trail skeleton aux/packages/browser-ext/src/sidepanel.ts"),
         TESTS1ST],
  test="sidepanel_status: the add-on side panel shows what the agent waits on, for how long, and a repeated failure with its count",
  out="the add-on side panel shows the same live line as the minion page."),
 TNC(key="k23", who="t3-claude", pts=4, wave=24, after=["k22"],
  title="v1.2.0 K23 exploring keeps a button's on/off state (aria-pressed) so a pressed toggle counts as working",
  owns=["aux/packages/browser-ext/src/debugger_driver.ts", "aux/packages/browser-ext/src/snapshot.ts", "aux/packages/browser-ext/src/snapshot_pressed.test.ts", "aux/packages/browser-ext/static/manifest.json", "aux/packages/pane/src/driver/snapshot.ts", "aux/packages/pane/src/driver/snapshot.test.ts", MI + "learn/explore.ts", MI + "learn/explore.test.ts", MI + "learn/objective_nav.ts", LEARN],
  accept=ACC("mission", "browser-ext", "pane"),
  steps=["Why: item K23 (owner report, Cheng 15 Dec; cause PROVEN live 15 Dec on the real OSIRIS app): an exploring run on effibit01: 52 of 57 tries failed, 45 as 'pressing it changed nothing I could confirm' for toggles like 2D Map and Satellite View. The page flips aria-pressed (2D Map false->true) but the view Kheira reads after a press drops it in three places: (1) browser-ext/src/debugger_driver.ts ~L793-795 reads checked, expanded, selected but not pressed; (2) elementFlags in browser-ext/src/snapshot.ts L277 and pane/src/driver/snapshot.ts L431 write no 'pressed' flag; (3) exploreViewFromText (mission/src/learn/explore.ts ~L72-80) discards the whole '(...)' flags group, so refs carry no checked/pressed/expanded/selected. So deriveCheck (objective_nav.ts ~L181) never sees a flip and returns null; fed pressed false->true it returns {kind:'switch', name:'2D Map', state:'on'}. stateOf (learn/appwide.ts L23) and ExploreRef already support pressed; add no new concept.",
         "Carry the state end to end: read aria-pressed in debugger_driver.ts (true/false/mixed handled like checked), write 'pressed' (and keep checked/expanded/selected) in BOTH elementFlags, and make exploreViewFromText parse that flags group back into the ref's checked/pressed/expanded/selected fields. Output for elements without state stays unchanged. Do not touch app-wide handling (appwide.ts), page text/headings or deriveCheck's rules. Bump the add-on version as the ext-update rule requires (one version for the whole 1.2.4 add-on; do not bump again if an earlier 1.2.4 card did) and say the owner must reload the add-on.",
         "Tests first, each failing before, with the REAL line shapes: a button with aria-pressed=true gets a (pressed) flag in both snapshot.ts files; exploreViewFromText of that line returns pressed:true (and keeps (checked, expanded, selected)); a before/after flip false->true makes deriveCheck return the switch check, and a press that flips nothing still returns null. GATE (a repeat-prone area): one test feeds the real captured snapshot text of the OSIRIS toggle pair (use the shape in ~/.hermes/cache/scratch/osiris_probe/probe_out.json, copied as a fixture) through snapshot -> exploreViewFromText -> deriveCheck and expects the switch check. " + TR("trail callers exploreViewFromText"),
         TESTS1ST],
  test="explore: a toggle whose aria-pressed flips is carried from the snapshot into the view and deriveCheck returns the switch check",
  out="exploring counts a pressed on/off toggle as a working skill instead of 'changed nothing'."),
 TNC(key="k26", who="t3-claude", pts=3, wave=26, after=["k20", "k23"],
  title="v1.2.0 K26 the repeat guards count a repeated page tool call as a repeat (they never matched before)",
  owns=["aux/packages/tools/src/guard.ts", "aux/packages/tools/src/guard.test.ts", "aux/packages/tools/src/registry.ts", AR + "turn_stop.ts", AR + "turn_stop.test.ts", LEARN],
  accept=ACC("tools", "agent-runtime"),
  steps=["Why: item K26 (owner request, Cheng 15 Dec: 'Fix the guard blindness first'). PROVEN on Ryzen (K24 report docs/e2e-effibit01/2026-12-15/k24-hang-and-loop.md, real guard code): pane_act failing the same way and pane_snapshot 'page changes' repeated 150 times, nothing stopped it before the 150-call cap, even when the page never changed. Cause: tools/src/guard.ts after() hashes the WHOLE result text (sha256 of ok/err + text), and turn_stop.ts afterTool keys a failure on normalizeToolError(raw) (turn_stop.ts ~L482-488). A pane result always carries text that is new each call: 'step N' (tools/src/pane.ts stepLine), a clock 'at HH:MM:SS' / '(HH:MM:SS)' and '[view <tag>-N after <tag>-N-1]' (tools/src/page_view.ts L172-179). So two identical results never compare equal and neither guard ever counted a repeat. Hermes drops identifiers before comparing; Kheira ported that only for JSON results (guard.ts replayResultHash).",
         "Add ONE exported function in tools/src/guard.ts (sameResultText: replaces step numbers, clock times and view ids with fixed tokens, nothing else) and use it in exactly two places: the hash in LoopGuard.after() (the text the model sees stays untouched; only the comparison uses it) and normalizeToolError()'s key in turn_stop.ts (import it from @trellis/tools by package name, never a relative path into the package). Keep thresholds, tool classes and the 120 s stall limit as they are. Add one rule on top, small and in turn_stop.ts where the repeat stop already is: when the guard has already steered a page tool (guard_notice kind loop) and the SAME normalised result comes 3 more times in a row, end the turn with the existing plain 'repeat' closing message (plain words, what could not be done six times). Never in an exploring turn. This only covers repeats whose page content is really the same; a dropdown whose lines change every look is NOT covered here (K25 is finding why the agent repeats).",
         "Tests first, each failing before, with the REAL result shapes copied from pane.ts/page_view.ts: pane_act failing 'E_UPSTREAM Could not compute box model' with step 4..9 and different clocks and view ids is counted as ONE repeated failure and ends the turn at the 3rd (turn_stop.test.ts); pane_snapshot 'page changes' with the same body but different step/clock/view ids is steered at the 3rd (guard.test.ts); the same body with ONE changed option line is NOT counted (positive control); the model sees the original text; an exploring turn is not cut. Ryzen only. " + TESTS1ST],
  test="tools+agent-runtime tests: a repeated pane failure or page read with changing step/clock/view ids counts as a repeat; a changed page does not",
  out="the agent stops repeating the same page action with the same outcome, with a plain message, instead of running to 150 calls."),
 # K27-K31 (Cheng 15 Dec 'Create all five'): causes PROVEN on effibit01 with the real model in the K25 report
 # (harness docs/e2e-effibit01/2026-12-15/k25-repeat-cause.md, card t_9c8aa0ed) and the K24 report (k24-hang-and-loop.md).
 TNC(key="k27", who="t3-claude", pts=3, wave=27, after=["k26"],
  title="v1.2.0 K27 an add-on pane_act result says what changed on the page, like every other pane (K25 cause 1)",
  owns=[AN + "browser_ext.ts", AN + "browser_ext.test.ts", LEARN],
  accept=ACC("aux-node"),
  steps=["Why: item K27 (Cheng 15 Dec 'Create all five'; cause PROVEN on effibit01 with the real model, K25 report docs/e2e-effibit01/2026-12-15/k25-repeat-cause.md in the harness, section 2). Proof lines, the add-on pane_act results the model got (nothing after them): `step 1 click: click e222 (result ok)` / `step 2 type: type e344 \"Japan\" (result ok)` / `step 3 key: key Enter (result ok)`. Cause: the add-on's act() (browser-ext/src/debugger_driver.ts ~L960-1003) answers {ok, kind, ref, point} or typed_chars, never a snapshot; mission/src/browserext/service.ts ~L1170-1175 passes a snapshot on only when one came back; tools/src/pane.ts ~L347-359 adds the page change only `if (r.snapshot && views)`. The pane_act description says 'The result of an action already says what changed ... do not call pane_snapshot after each action', which is false on an add-on tab: every act needs a second look and an act with no effect looks like a success (run1: click e222 eight times).",
         "Fix in the add-on branch of the agent's pane host act() (aux-node/src/browser_ext.ts createBrowserExt ~L716-730, the only way the agent's pane_act reaches an add-on tab): when the add-on's answer carries no snapshot and the kind can change the page (click, type, key, scroll, select, navigate; a batch once at its end; never wait or screenshot), take ONE read with the same service.snapshot this host's snapshot() uses (fenced with fenceUntrustedPageText, extSnapshotTaps called as in snapshot()) and return it as r.snapshot. pane.ts's existing path then does the rest unchanged: settle, PageViews.read (the diff against the last read, already size-capped), 'nothing happened' for an unchanged page. Also after a failed act while the tab is still attached (the model sees the page as it is). A read that fails leaves the act's own result as today (never turn an ok act into an error). Learned-skill runs and recording (learn_tool_access.ts, wire_learn.ts call service.act directly) get no extra read.",
         "Tests first, each failing before, in aux-node/src/browser_ext.test.ts with the REAL shapes: a fake add-on whose act answers {ok:true, kind:'click', ref:'e222', point:{x,y}} (debugger_driver.ts's shape) and whose snapshot answers real element lines (`[e222] button \"Search\" (collapsed)`, then `(expanded)`): the host act returns a snapshot; through paneTools' pane_act with a PageViews the tool text is `step 1 click: click e222 (result ok)` followed by the change line `~ [e222] button \"Search\" (expanded) (was: [e222] button \"Search\" (collapsed))`; an unchanged page gives 'nothing happened'; wait and screenshot make no read; a failing read keeps the ok result. " + TR("trail callers createBrowserExt", "trail grep 'extSnapshotTaps' aux/packages/aux-node"),
         TESTS1ST],
  test="browser_ext.test: an add-on click result carries the page change line, as a non-add-on pane result does",
  out="the add-on itself, service.ts, the pane tool text, learned-skill runs."),
 TNC(key="k28", who="t3-claude", pts=3, wave=27, after=["k26"],
  title="v1.2.0 K28 'Could not compute box model' on an add-on tab heals like a stale ref, then gives a plain next step",
  owns=["aux/packages/browser-ext/src/debugger_driver.ts", "aux/packages/browser-ext/src/box_model_heal.test.ts", "aux/packages/browser-ext/static/manifest.json", LEARN],
  accept=ACC("browser-ext"),
  steps=["Why: item K28 (Cheng 15 Dec 'Create all five'; PROVEN on effibit01, K25 report docs/e2e-effibit01/2026-12-15/k25-repeat-cause.md in the harness, sections 2-3). Proof lines (session event #57655, 08:34:18, verbatim): `error E_INTERNAL: {\"code\":-32000,\"message\":\"Could not compute box model.\"}` and `step 4 type: type e166 \"Japan\" (result failed)`; the same raw error 11 times since 5 Dec. Cause: getElementCenter (debugger_driver.ts ~L948-958) calls DOM.getBoxModel; send() (~L727-741) turns only STALE_NODE_RE messages (~L36-37) into stale_ref, so this one is rethrown, acquire skips the heal (~L884-886) and session_client.ts ~L295 labels it E_INTERNAL. LIKELY, not proven: the node exists but has no layout box (hidden or redrawn).",
         "Fix, only for DOM.getBoxModel inside getElementCenter (do not widen STALE_NODE_RE; other CDP errors stay as they are): treat 'Could not compute box model' as a node with no box. (1) acquire runs the SAME heal it runs for stale_ref (fresh snapshot, re-find by role and name), at most ONE heal per act. (2) When the heal finds no unique element, or the re-found one has no box either, throw ExtError('stale_ref', ...) with this plain text: `Element e166 has no place on the page right now (hidden or being redrawn), so nothing was clicked or typed. Read the page again with pane_snapshot and use the ref it gives, or focus the field with the keyboard (key Tab) and type, or use another element.` No raw JSON, no 'retry the click'. Bump the add-on version per the ext-update rule (once per release) and say the owner must reload it.",
         "Shipped advice: on 15 Dec `git grep -i -E 're-snapshot|box model|retry the click'` outside tests/docs found only an unrelated .trail learning; the 8 Dec saved skill text ('re-snapshot ..., then retry the click') is not on disk. Confirm with Trail; if the repo ships that advice, stop and name the file (not owned here); else change nothing and say so.",
         "Tests first, each failing before, in the new browser-ext/src/box_model_heal.test.ts, with a fake chrome.debugger.sendCommand rejecting with the REAL error (Error message `{\"code\":-32000,\"message\":\"Could not compute box model.\"}`): box fails on the old node, the heal finds the same role+name with a box -> the act runs on it, ok; box fails on the old and the re-found node -> code stale_ref with the plain text, no E_INTERNAL, no JSON; one fresh snapshot per act at most; another CDP error is unchanged; 'Could not find node' keeps today's stale path (positive control). " + TR("trail callers getElementCenter", "trail grep 'STALE_NODE_RE' aux/packages/browser-ext"),
         TESTS1ST],
  test="box_model_heal: 'Could not compute box model' heals once, and when it cannot it returns stale_ref with the plain next step",
  out="the non-add-on pane driver (pane/src/driver/actions.ts, not on this path); why OSIRIS's node had no box (needs a CDP probe with the owner's OK)."),
 TNC(key="k29", who="t3-claude", pts=4, wave=28, after=["k28"],
  title="v1.2.0 K29 the page view shows the text in a field (clipped, one line), never for password or sensitive fields",
  owns=["aux/packages/browser-ext/src/snapshot.ts", "aux/packages/browser-ext/src/debugger_driver.ts", "aux/packages/browser-ext/src/snapshot_value.test.ts", "aux/packages/browser-ext/static/manifest.json", f"{P}/pane/src/driver/snapshot.ts", f"{P}/pane/src/driver/snapshot.test.ts", f"{P}/tools/src/pane.ts", f"{P}/tools/src/pane.test.ts", MI + "learn/explore.ts", MI + "learn/explore.test.ts", LEARN],
  accept=ACC("browser-ext", "pane", "tools", "mission"),
  steps=["Why: item K29 (Cheng 15 Dec 'Create all five'; PROVEN on effibit01, K25 report docs/e2e-effibit01/2026-12-15/k25-repeat-cause.md in the harness, section 4). The act result echoes what was sent (`type e344 \"Japan\" (result ok)`), and the view shows only a flag: elementFlags writes 'has value' (browser-ext/src/snapshot.ts ~L281-293; pane/src/driver/snapshot.ts ~L450), never the text. Proof: after the failed type of 08:34 the next look was `[e166] combobox \"Search places\" (expanded, focused)` and the model could not tell.",
         "Show the field's text in the flags group in place of 'has value': `(focused, value \"Japan\")`. The text: one line, clipped to VALUE_SHOW_MAX = 60 chars with '…', through redactSensitiveText, quotes escaped as the name is. NEVER for a sensitive field (node.sensitive: password, payment, one-time code): that line stays as today. Empty value: nothing (as today). Carry the text from where hasValue is set (debugger_driver.ts ~L815; pane/src/driver/snapshot.ts ~L1160 axVal) into the bound ref; same output in both snapshot.ts files. Every parser of the line keeps working: exploreViewFromText (explore.ts ~L75-92 stops at ')' and splits on ', ') parses a quoted value inside the group and keeps the other flags; check service.ts sensitiveRefs and page_view.ts refOf with Trail (if one needs a change, stop and say so). Remove '(what is typed in a field does not show here)' from pane.ts. The view's character budget (renderSnapshot) still holds. Bump the add-on version per the ext-update rule (once per release); the owner must reload it.",
         "Tests first, each failing before, with REAL line shapes: a combobox holding 'Japan' renders `[e166] combobox \"Search places\" (expanded, focused, value \"Japan\")` in both snapshot.ts files; a 200-char value is clipped to 60 + '…' on one line; a password field and a sensitive field show no value and the same line as before; exploreViewFromText of a line whose value holds ', ' and ')' gives the same ref with its flags; a type that changes the value gives a `~` change line in PageViews (tools); a page with 40 filled fields stays within the view budget. " + TR("trail callers elementFlags", "trail callers exploreViewFromText", "trail grep 'has value' aux/packages"),
         TESTS1ST],
  test="snapshot_value: a filled field shows its text clipped to one line in the page view; sensitive fields never do",
  out="the act result's own text; app-wide handling; anything beyond the value flag (K23 owns the pressed flag)."),
 TNC(key="k31", who="t3-claude", pts=4, wave=28, after=["k27"],
  title="v1.2.0 K31 page chat: a model error posts a closing line and frees the tab; add-on acts count as actions",
  owns=[AN + "wire_ui_minion.ts", AN + "wire_ui_minion.test.ts", AN + "browser_ext.ts", AN + "browser_ext.test.ts", AN + "panes.ts", LEARN, AN + "agent_control.test.ts"],
  accept=ACC("aux-node"),
  steps=["Why: item K31 (PROVEN on effibit01, real model; K25 report docs/e2e-effibit01/2026-12-15/k25-repeat-cause.md, 'Side findings'). (a) run1 10:32:07: the turn ended `E_PROVIDER \"terminated: read EPIPE\"`; POST /mission/api/assist returned 500, the owner saw no answer. (b) run2 10:36: `type e469` refused: `Pane x-1837486672-72a04b is in use by another session (chat with missioner)`; run1's session kept the hold for HOLD_STALE_MS (10 min, mission/src/browserext/holds.ts L25) after an error turn. (c) runs 1b, 2b, 3-6: every add-on turn ended 'Note: no action was run on the screen in this turn.' after typing and clicking: wire_ui_minion.ts ~L742 takes the evidence steps from ownerTurns reports, filled only by the pane controller (pane/src/controller/act.ts ~L757-769); the add-on act (aux-node/src/browser_ext.ts ~L716-730) never reports and createBrowserExt (panes.ts ~L1190) gets no ownerTurns.",
         "(a) wire_ui_minion.ts askInner: when the owner turn throws, or returns stop_reason 'error', push ONE plain closing line (only when asked === generation) and return it instead of failing the request: `The model connection broke (terminated: read EPIPE), so your message was not finished. Send it again.` (message clipped to 160 chars, no JSON). 'No agent is running' and an owner stop stay as today. (b) A chat turn that ended in error frees its tab holds at once: nodeHolds()?.releaseSession({kind:'chat', id: chatSessionKey(agent, sid)}) (mission/src/browserext/index.ts); New chat (reset()) frees the left session's holds too; a turn that ended normally keeps today's rule. (c) Pass the node's ownerTurns to createBrowserExt (panes.ts, from ctx.agentControl as LivePaneController gets it); the add-on act() reports to it while active, with pane_id, step, kind, ok, summary, error (a batch: one per step, as act.ts). evidenceNote and NO_ACTION_NOTE stay.",
         "Tests first, each failing before, REAL shapes: (a) turns.turn rejecting {code:'E_PROVIDER', message:'terminated: read EPIPE'} -> ask resolves with the plain line, history holds it, nothing throws; stop_reason 'error' the same. (b) real TabHolds: a turn whose act claimed x-1837486672-72a04b ends E_PROVIDER -> a New chat session claims that pane at once; an ok turn keeps its hold. (c) an add-on act ok for `type e344 \"Japan\"` in an owner turn -> turn.reports holds it, no NO_ACTION_NOTE; a turn with no act still gets it (positive control). " + TR("trail callers evidenceNote", "trail callers releaseSession", "trail callers createBrowserExt"),
         TESTS1ST],
  test="wire_ui_minion + browser_ext tests: EPIPE ends with a chat line, the tab is free at once, add-on acts count as actions",
  out="the overlord page chat (assist.ts: say in the handoff if it has the same holes); K24's 120 s cuts; HOLD_STALE_MS."),
 TNC(key="k35", who="t3-claude", pts=3, wave=29, after=["k31"],
  title="v1.2.0 K35 a model reply cut at 120 s gets its own retries, and the chat says the model stopped answering (K34)",
  owns=[AR + "model_call.ts", AR + "model_call.test.ts", AN + "wire_ui_minion.ts", AN + "wire_ui_minion.test.ts", LEARN, AN + "agent_control.test.ts"],
  accept=ACC("agent-runtime", "aux-node"),
  steps=["Why: item K35 (PROVEN on effibit01, from K34, docs/e2e-effibit01/2026-12-15/k34-model-wait.md in the harness repo, sections 1 and 4). About 1 in 4 model calls streams a reply that never ends and the core cuts it at 120 s (egress timeout_s = 120); Kheira retries after 1/2/4 s and the retry answers in 3-8 s. Two defects: (a) model_call.ts executeWithRetryAndFallback keeps ONE retryCount for the whole turn (L112; reset only on a fallback move, L208), but session.agent.prompt() runs many model calls in a turn. Turn 01a27a1b: call cut, cut, answered (click e32), then the next call cut again = retry 3, then a different failure had no retry left, so the turn ended 'error' 200 s after the last tool result. (b) wire_ui_minion.ts ~L744-750 tells the owner 'The model connection broke (terminated: read EPIPE), so your message was not finished. Send it again.' for a reply the model was still streaming and Kheira cut (200 headers, undici EPIPE): the wrong cause, and 'not finished' after actions were done.",
         "(a) A retry budget per model request, not per turn: when the transcript has gained a non-error assistant message since the previous failure (the model answered in between), reset retryCount to 0 before counting this failure. Three failures in a row with no answer between still end the turn as today (MAX_PROVIDER_RETRIES, backoff 1/2/4 s). No new option or flag. (b) The closing line for an error turn names what happened in plain words, clipped as today: `The model stopped answering (<why>), so the answer was not finished. What was already done on the page stays done; send it again if it did not work.` Keep the 'No agent is running' and owner-stop paths and the tab release exactly as they are.",
         "Tests first, each failing before, REAL shapes: (a) a fake agent whose prompt() ends in an error AssistantMessage twice then answers, then continue() errors twice then answers then errors once more: the turn survives (today it ends error); three errors with no answer between still end error (positive control). (b) ask() with a turn that rejects {code:'E_PROVIDER', message:'terminated: read EPIPE'} -> the chat line says 'The model stopped answering (terminated: read EPIPE)' and no longer says 'connection broke'. " + TR("trail callers executeWithRetryAndFallback", "trail callers applyNamePrefix"),
         TESTS1ST],
  test="model_call + wire_ui_minion tests: the retry budget resets after an answer; the chat line names the cut, not the connection",
  out="the K16 silence guard (K34: it cannot see a streaming reply, a separate decision); the cause of the runaway stream (K36 capture)."),
 TNC(key="k37", who="t3-claude", pts=4, wave=30, after=["k35"],
  title="v1.2.0 K37 a reply that writes on after its tool call is cut and retried; every reply has an output limit (K36)",
  owns=[AR + "model_call.ts", AR + "model_call.test.ts", LEARN],
  accept=ACC("agent-runtime"),
  steps=["Why: item K37 (PROVEN by replay, docs/e2e-effibit01/2026-12-15/k36-cut-stream.md in the harness repo, 'Short answer' and 'Recommended product change'). deepseek-v4-flash sometimes does not stop after its own tool call: it writes a glued separator word (`cryptocurrency`, `turns`, `nope`, or a literal `tool_result`), then a MADE-UP tool result and the next step and tool call, again and again, one fake turn about every 0.9 s, until the core egress cuts it at 120 s (40% of 30 replays). The stream never goes quiet, so K16 never fires. Kheira sends no max_tokens. A fused reply that ends before 120 s is stored and ALL its tool calls run with refs the model guessed, which then teaches the model to do it again (40% down to 3% without one).",
         "In model_call.ts modelStream (it already wraps every model stream), three small changes, no new option or flag: (a) while streaming, once a tool call has been completed in this reply and more text or thinking-then-content arrives after it that starts with a non-space glued word followed by prose, or the literal `tool_result`, or repeats an earlier block of the same reply at least 3 times, abort that model call at once and let the K35 per-request retry run it again as a fresh request (1-4 s, not 120 s); write ONE plain ledger line saying why. (b) A finished reply with the same signature is never stored or run as it came: keep only the text before the first separator and its FIRST tool call, drop the rest, and continue the turn from the result of that one call. (c) Send a max output limit on every model request: the profile's own value when set, otherwise 8192 tokens for agent turns (the catalog maximum 65,536 stays only for an explicit summary or compaction call), so a runaway the detector misses ends in about 30-40 s with finish reason length, which the existing error path already handles.",
         "Tests first, each failing before, REAL shapes taken from the replay excerpts in the K36 report: (a) a fake stream: text, one tool call, then `cryptocurrencyThe Search panel is open...` -> the call is aborted after the separator and the turn retries and answers; a normal reply with 3 tool calls in a row and ordinary prose between them passes untouched (positive control);; also `nope` and `tool_result`. (b) a finished fused reply is stored cut to its first tool call; a normal reply is stored whole. (c) the options passed to the stream carry the output limit (8192 default, profile value when set, summary call keeps its own). Run on Ryzen only. " + TR("trail callers modelStream", "trail callers executeWithRetryAndFallback"),
         TESTS1ST],
  test="model_call tests: a reply writing on after its tool call is aborted and retried; a fused reply is stored cut; every request carries an output limit",
  out="the K16 silence guard (a decision for later); prompting the model not to do it; the core egress 120 s timeout."),
 TNC(key="k39", who="t3-claude", pts=3, wave=31, after=["k37"],
  title="v1.2.0 K39 a runaway reply cut by the guard keeps its first tool call instead of a same-request retry (K38)",
  owns=[AR + "model_call.ts", AR + "model_call.test.ts", LEARN],
  accept=ACC("agent-runtime"),
  steps=["Why: item K39 (PROVEN live, docs/e2e-effibit01/2026-12-16/k38-verify-127.md in the harness repo, findings 3 and 5, design note section 3). On 1.2.7 the K37 guard cuts every runaway reply within 1.6-6.8 s (0 cuts at 120 s), but it then ends the stream with an error and the retry sends the SAME request; after one cut the retry ran away again in 19 of 26 cases (73%), so 6 of 12 turns hit 4 cuts in a row and ended with the closing line and the route not found (3 of 8 route turns found the route, K33 had 6 of 13). The cut stream already holds a usable reply: its text before the separator and its first COMPLETE tool call, which is exactly what sanitizeFusedMessage keeps for a reply that finishes.",
         "In model_call.ts modelStream (the loop around the guard, abortedByGuard, L222-263): when the guard fires AND at least one tool call of this reply has completed (its toolcall_end was seen, with its arguments parsed), do not push an error. Build the final assistant message from the partial message the stream already carries (content seen so far), run it through sanitizeFusedMessage's rule (text before the separator, thinking before it, ONLY the first tool call), set stopReason toolUse, push `done` with it and end the outer stream, so the turn continues from that one call's result. Still write the ONE guard_notice ledger line (it now says the reply was kept up to its first call). When the guard fires BEFORE any tool call completed (nothing usable), keep today's behaviour: error plus the K35 per-request retry. A caller abort still wins. No new option or flag; the K35 retry budget and the 8192 output limit stay as they are.",
         "Tests first, each failing before, REAL shapes from the K36/K38 excerpts: (a) a fake stream: text, one complete tool call, then `cryptocurrencyThe Search panel is open...` -> the turn gets a done message with the text, that ONE tool call, stopReason toolUse, and no error; also `turns` and `tool_result`; (b) a stream with TWO complete calls before the separator keeps only the first; (c) a stream whose tool call is still incomplete (toolcall_start, arguments cut) when the guard fires still ends as error plus retry (positive control, nothing half-parsed is run); (d) a normal reply with 3 calls in a row is untouched. Run on Ryzen only. " + TR("trail callers modelStream", "trail callers sanitizeFusedMessage"),
         TESTS1ST],
  test="model_call tests: a guard cut with a complete first tool call finishes the reply at that call; an incomplete call still errors and retries",
  out="the K16 silence guard; prompting the model; why the model runs away (38% of requests, unchanged)."),
 TNC(key="k41", who="t3-claude", pts=3, wave=32, after=["k39"],
  title="v1.2.0 K41 a pane_act click whose real step is in actions[] runs as a batch, not a click with no ref (K40)",
  owns=["aux/packages/tools/src/pane.ts", "aux/packages/tools/src/pane.test.ts", LEARN],
  accept=ACC("tools"),
  steps=["Why: item K41 (PROVEN live, docs/e2e-effibit01/2026-12-16/k40-verify-128.md in the harness repo, finding 3, on the real model). In 39 of 99 click/type calls on effibit01 (9 of 12 turns) the model sent `pane_act {\"kind\":\"click\",\"label\":\"Focus Search places box\",\"op\":\"osiris-type-and-enter\",\"args\":{},\"actions\":[{\"kind\":\"click\",\"ref\":\"e2061\"}]}`: a skill name in op, the real step inside actions, NO top-level ref. The schema (pane.ts paneAct, ~L321-330) accepts it, the add-on then fails the click as `stale_ref: Missing or invalid ref: ` (empty, debugger_driver.ts L896), and the turns using it had 3-16 failed steps each (a1 took 26 replies; k1 hit the 3-failed-acts stop). The 3 turns that never used the shape had 0 failed steps.",
         "In paneAct.run / actIn (pane.ts): when kind is a step kind (click, type, key, scroll, select, navigate, wait) and the top level has NO step target of its own (no ref, no text, no key, no value, no url) while `actions` is a non-empty array, run it as kind batch over `actions` (ignore op and args; they were not a read). Everything else is unchanged: a click with a ref still clicks; kind read with op still runs the learned op; kind batch with actions is already a batch. A click with neither a ref/text nor actions fails with a clear message BEFORE it reaches the add-on: `click needs a ref (from the last page read) or text`, so a model that sends it gets the cause, not an empty `Missing or invalid ref:`. No new option or flag.",
         "Tests first, each failing before, REAL shape: (a) the exact call above through paneTools pane_act against the fake pane host: the host receives ONE batch with the single click on e2061, result ok (today: a click with no ref); same for a type step carrying text inside actions; (b) positive controls: click with ref, kind read with op, kind batch with actions, all unchanged; (c) click with no ref, no text, no actions -> E_BAD_REQUEST with the message above, nothing sent to the host. Run on Ryzen only. " + TR("trail callers paneAct", "trail callers actIn"),
         TESTS1ST],
  test="pane tests: an actions-only click runs as a batch; a click with nothing to click fails with a plain message before the add-on",
  out="the add-on driver, the schema shape in the model's tool list, skills, the closing-line wording."),
 TNC(key="k44", who="t3-claude", pts=4, wave=33, after=["k41"],
  title="v1.2.0 K44 any text after a finished tool call is cut at once; no separator word lists (K43)",
  owns=[AR + "model_call.ts", AR + "model_call.test.ts", LEARN],
  accept=ACC("agent-runtime"),
  steps=["Why: item K44 (PROVEN live, docs/e2e-effibit01/2026-12-16/k43-verify-129.md in the harness repo, findings 2 and 3, on 1.2.9). K39's keep path works (22 live cuts, each continued with exactly one complete call). But K37's detector recognises only listed junk: GLUED_SEPARATOR_RE, BARE_SEPARATOR_RE (`cryptocurrency|nope|turns`) and repeatedUnits (lines of 16+ chars). The model now writes other junk: a bare `criatura` line (8 chars) and one 16 KB line of `tick` x4030. Result: 12 of 22 kept replies still store the separator text; 3 runaways finished with no cut: b2 one reply of 74 identical type calls (refused by the output limit, 29 s), m2 four replies of 16 KB `tick...` (26-42 s each, all stored, about 64 KB of junk), a2 two identical `type e604 \"Woodland Road\"` calls that BOTH ran (the field read `Woodland RoadWoodland Road`). Every list will be out of date the next time the model changes its junk word.",
         "Replace the word lists with one structural rule in modelStream and sanitizeFusedMessage: a reply is over at its first complete tool call. Once a tool call of this reply has completed (toolcall_end seen), any later text delta that contains a non-space character, and any later toolcall_start, aborts the model call at that point (the K39 keep path: keep the thinking and text before the call and that first call, stopReason toolUse, one plain guard_notice line saying what was cut). Whitespace-only deltas after the call are ignored. Delete GLUED_SEPARATOR_RE, BARE_SEPARATOR_RE, repeatedUnits, findSeparatorOffset and detectStreamRunaway if nothing else uses them (same behaviour for the replies they caught, fewer lines). sanitizeFusedMessage for a finished reply uses the same rule: keep text before the first call and only that call; drop everything after it, including a second call. Keep the 8192 output limit and the K35 retry budget as they are. No new option or flag.",
         "Tests first, each failing before, REAL shapes from the K43 excerpts: (a) text + one complete call + `\\n\\n\\ncriatura\\ncriatura\\ncriatura response` -> kept as text + that call, stored text has no `criatura`; (b) text + call + one line of `tick` x4030 -> cut within the first delta, stored text clean; (c) text + call + a second identical call -> only the first kept (the a2 case: it runs once); (d) the old shapes still cut: `cryptocurrencyThe Search panel...`, `turns`, `nope`, literal `tool_result`; (e) a call whose arguments are still incomplete when text arrives is NOT kept (error + K35 retry); (f) controls: text then ONE call then end; thinking then call; whitespace after the call. Run on Ryzen only. " + TR("trail callers modelStream", "trail callers sanitizeFusedMessage"),
         TESTS1ST],
  test="model_call tests: anything after the first finished call is cut, kept replies store no junk, no word lists remain",
  out="the K16 silence guard; prompting the model; why the model runs away; the add-on."),
 TNC(key="k45", who="t3-claude", pts=3, wave=34, after=["k41"],
  title="v1.2.0 K45 the minion page chat keeps its session and shows its last messages after a restart (backlog t_f8b47f85)",
  owns=[AN + "wire_ui_minion.ts", AN + "wire_ui_minion.test.ts", LEARN],
  accept=ACC("aux-node"),
  steps=["Why: item K45, owner Cheng 16 Dec ('add in the two backlog of reset and enter and click'; owner rule: one session per mission, the chat he sees stays the same). PROVEN live: createMinionChat (wire_ui_minion.ts ~L564-610) holds `sessionId = \"minion-page\"` and its `log` only in memory. After the 1.2.5 install restart the page showed session `minion-page` with 0 messages, while his open chat had been `minion-page-3-mxokkr66` (New chat makes a new id and nothing stores it); after every later install restart (1.2.7, 1.2.8, 1.2.9) GET /mission/api/assist again returned `minion-page` and 0 messages although the session on disk had 5,000+ events (K38, K40, K43 reports in docs/e2e-effibit01/2026-12-16/ of the harness repo, section 0). So a restart drops the id of the current chat and the chat text on screen. The cause is exactly those two in-memory values.",
         "In createMinionChat (it already gets deps.stateDir): keep the current session id and its generation in one small file in the aux state dir, written whenever New chat changes them and read once at start, so after a restart the page keeps talking to the same session (default stays `minion-page` when there is no file). On start, fill `log` with the last few messages of that session (the owner/agent text lines the chat shows, at most `max`), read from the session store the agent already uses (find the reader with trail; no new storage, no new endpoint). A missing or unreadable file or session is the old behaviour (fresh `minion-page`, empty log), never an error. New chat keeps working: new id, written to the file. The chat must not read or print any approval or secret text from history.",
         "Tests first, each failing before: (a) a chat with stateDir: New chat, then a new createMinionChat on the same stateDir reports the same session id (today: minion-page); (b) with an existing session of three owner/agent messages the new chat's GET shows them; (c) no file / corrupt file / missing session -> minion-page and an empty log, no throw; (d) New chat after a restart writes the new id. Run on Ryzen only. " + TR("trail callers createMinionChat", "trail ask 'where is the page chat session history stored'"),
         TESTS1ST],
  test="wire_ui_minion tests: a restart keeps the page chat session id and shows its last messages; bad state falls back to a fresh chat",
  out="the overlord page chat, the add-on side panel chat, session compaction, the agent's memory."),
 TNC(key="k46", who="t3-claude", pts=2, wave=34, after=["k41"],
  title="v1.2.0 K46 the model is told: type a place, press Enter, then click the list item (backlog t_d290a90d)",
  owns=["aux/packages/tools/src/pane.ts", "aux/packages/tools/src/pane.test.ts", LEARN],
  accept=ACC("tools"),
  steps=["Why: item K46, owner Cheng 15 Dec verbatim: 'You need to press enter whenever you typed in. Else will fail' and 'The directions panel required an enter plus another mouse selection in the list'. Evidence (docs/e2e-effibit01/2026-12-15/k33-verify-125.md section 4, 36 type acts on the real model): `submit` (pane.ts L87 `submit: opt(bool())`) has no description, so the model never learns it exists and was used 0 times; when it pressed Enter it used a separate `key Enter` act, and in 3 turns it skipped Enter (type, then the list click) and in a2 it skipped the list click and asked the owner a question. Enter alone never set a point; Enter then a click on the list item did. The model should always follow the owner's order.",
         "In pane.ts, in the pane_act tool description (the text the model reads, ~L322) add two short plain sentences, nothing else: (1) after typing into a field that opens a list of suggestions (a place or address search box), send `submit: true` with the type or a key Enter, then click the item in the list; the typed text alone does not set it; (2) type has a `submit` flag that presses Enter after the text. Add the description to the `submit` field itself (`press Enter after typing`). No new option, no default behaviour change, no add-on change.",
         "Tests first, each failing before: the pane_act description contains both sentences and the submit field carries its description (assert on the tool spec the model gets); the existing pane tests stay unchanged and green. Run on Ryzen only. " + TR("trail callers paneAct", "trail skeleton aux/packages/tools/src/pane.ts"),
         TESTS1ST],
  test="pane tests: the tool text tells the model to press Enter and then click the list item; submit has a description",
  out="the add-on, skills, default Enter behaviour, the chat session (K45)."),
 TNC(key="k50", who="t3-claude", pts=3, wave=35, after=["k46"],
  title="v1.2.0 K50 'open <app> in the canvas' on the minion page chat opens Kheira's own pane, not the owner's Edge (K49)",
  owns=[AN + "wire_ui_minion.ts", AN + "wire_ui_minion.test.ts", "aux/packages/tools/src/pane.ts", "aux/packages/tools/src/pane.test.ts", LEARN],
  accept=ACC("aux-node", "tools"),
  steps=["Why: item K50, owner Cheng 16 Dec verbatim 'it still open in the browser when i followed your instruction' (said `open <app> in the canvas`). PROVEN live on effibit01 (docs/e2e-effibit01/2026-12-16/k49-open-in-canvas.md, section 1, owner's own two turns + 5 canvas/Kheira requests): the page chat goes straight to the minion agent (createMinionChat askInner ~L790-829 -> ownerTurn), which has NO canvas rule: it sent real_browser:false 0 of 5 times (true 3 times, left out 3 times, always canvas:\"main\"). With the add-on paired, aux-node/src/browser_ext.ts ~L700 `implicitReal` sends a pane_open with no real_browser to the owner's real Edge, so the page opened in his browser. The overlord chat does this in code before any model (chat_actions.ts L207-210 pageActionOf `open_app ... in the canvas`) and a real page then asks Kheira's own browser (real_browser:false).",
         "Two small changes, no new option or flag. (1) In wire_ui_minion.ts askInner, before ownerTurn: run pageActionOf from the assist chat_actions on the owner's words; when it returns open_app with the in-the-canvas grammar, open the address directly through this machine's own open-app handler (handleMinionOpenApp behind POST /mission/api/minion/open-app) with real_browser:false and canvas main, push the plain reply (`Opened <address> in the Kheira canvas.`, or the handler's plain error) and do NOT start a model turn. Plain `open example.com` with no canvas words is unchanged (real Edge, as the owner has it today). (2) In tools/src/pane.ts pane_open description (~L276) add: `canvas only picks where the page shows; while the owner's add-on is paired the page is still a tab in the owner's Edge. When the owner says in the canvas, in Kheira or not in my browser, pass real_browser false.` so model-driven opens (mission steps, add-on side panel, reworded asks) get the rule too.",
         "Tests first, each failing before, REAL words from the K49 table: (a) createMinionChat with a fake open-app handler: `open https://example.com in the canvas`, `open example.com in the Kheira canvas` and `open http://127.0.0.1:3000 in canvas` call the handler once with real_browser false and canvas main, no model turn, plain reply; (b) `open example.com` and `open example.com in my browser` start the model turn as before and call no handler; (c) a handler error becomes a plain reply, never a thrown error; (d) the pane_open description contains the new sentences. Run on Ryzen only. " + TR("trail callers pageActionOf", "trail callers handleMinionOpenApp"),
         TESTS1ST],
  test="wire_ui_minion + pane tests: canvas words open Kheira's own pane without a model turn; plain open is unchanged",
  out="the overlord chat, the add-on itself, closing Edge tabs (Kheira cannot close one), mission-run opens beyond the tool text."),
 TNC(key="v13a", who="t3-claude", pts=2, wave=40, after=["k50"],
  title="v1.3.0 add-on 1: version notice from the release version, only when older, out of the model prompt",
  owns=[MI + "browserext/**", f"{P}/mission/static/ext-update*", AN + "wire_ui_minion.ts", AN + "wire_ui_minion.test.ts", LEARN],
  accept=ACC("mission", "aux-node"),
  steps=["Why: item V13A, owner Cheng 16 Dec ('build' on the v1.3.0 batch; scope in " + "docs/v1.3.0/k52-addon-scope.md in the harness repo (~/fleet-workspaces/trellis-harness/docs/v1.3.0/k52-addon-scope.md), section 5 item 1). PROVEN in 4 live reports (K33, K40, K43, K47): the chat and the model prompt say `Your Chrome add-on is 1.2.5, Kheira is 1.2.0` and `ext_current` is `1.2.0` on every release, because CURRENT_EXT_VERSION in mission/src/browserext/service.ts L28 is a hand-kept constant that nobody bumps; the notice is also put into the model prompt (wire_ui_minion.ts withTaskContext note + add-on notice), where it costs tokens and the model quotes it.",
         "Take the current add-on version from the release version (the same source as GET /mission/api/version, find it with trail; no new constant, delete CURRENT_EXT_VERSION and its readers' copies). Warn only when the paired add-on is OLDER than that version (versionOlder already exists), never when it is equal or newer. Take the notice out of the model prompt: it shows once as a banner on the page chat and in the side panel (the places that already show ext_update), not in task context text. No new option or flag.",
         "Tests first, each failing before, REAL shapes: add-on 1.2.5 with release 1.2.10 -> older (warn); add-on equal -> no notice; ext_current equals the release version; the prompt text built by withTaskContext never contains `add-on is` or `press Reload on the Kheira add-on`; ext-update banner tests stay green. Run on Ryzen only. " + TR("trail callers extUpdateMessage", "trail callers versionOlder"),
         TESTS1ST],
  test="mission + aux-node tests: ext_current is the release version; notice only when older; never in the model prompt",
  out="Talk, looks, tab attach, the renderer."),
 TNC(key="v13d", who="t3-agy", pts=4, wave=40, after=["k50"],
  title="v1.3.0 add-on 4: one safe markdown chat renderer with streaming and grouped steps, panel and page",
  owns=[f"{P}/browser-ext/src/sidepanel*.ts", f"{P}/browser-ext/static/sidepanel*", f"{P}/browser-ext/src/render*", f"{P}/mission/static/chat-render*", f"{P}/mission/static/minion-operate*", LEARN],
  accept=ACC("browser-ext", "mission"),
  steps=["Why: item V13D, owner Cheng 16 Dec: 'the UX and the chat outputs are so much more professional' (Hermes extension); scope " + "docs/v1.3.0/k52-addon-scope.md in the harness repo (~/fleet-workspaces/trellis-harness/docs/v1.3.0/k52-addon-scope.md), section 5 item 4, evidence docs/v1.3.0/k51-hermes-browser-extension.md section 0 point 2 and section 3. PROVEN in code: the side panel draws every reply with textContent and white-space: pre-wrap (browser-ext/src/sidepanel.ts L157-162, L364; static/sidepanel.css L287-290): no markdown, no code blocks, no streaming; the model's answers often contain lists, bold and tables (K47 stored replies).",
         "OWNER 16 Dec: COPY OVER the Hermes renderer (MIT, Jon Komet: lib/sanitizer.mjs, renderMarkdown in lib/common.mjs, highlight, vendored DOMPurify; scout's clone in ~/.hermes/profiles/scout/cache/scratch/k51-hbe/repo/extension), do not reinvent; notices in THIRD_PARTY_NOTICES.md; applies to ALL agent chat areas (overlord chat, minion page chat, mission chats, side panel). ONE renderer module: a safe markdown subset (paragraphs, lists, bold/italic, links with rel noopener, inline code, code blocks, tables, headings h1 20 / h2 17 / h3 15 / h4-h6 13 px as the scope doc says) built from a parsed tree and set through DOM nodes, never innerHTML with model text; a sanitizer that drops everything else (script, style, event attributes, javascript: and data: urls). Use it for the side panel AND the page chat. Side panel: show streaming partial text from the same partial route the page uses; one grouped step card per turn with the error first. The type scale, spacing, bubble shapes of the scope doc section 3 are item 5, NOT this card: keep Kheira's current colours and fonts here.",
         "Tests first, each failing before: the renderer on the 80 K47 stored replies as fixtures (copy 10 real ones into the test as strings): no raw `**`, backtick or table pipes left visible; `<script>`, `<img onerror>`, `[x](javascript:...)` produce no element with a script or handler; a code block keeps its text exactly; streaming partial text re-renders without losing earlier text; a step card puts the failed step first. Run on Ryzen only. " + TR("trail callers renderReply", "trail skeleton aux/packages/browser-ext/src/sidepanel.ts"),
         TESTS1ST],
  test="browser-ext + mission tests: the shared renderer shows markdown safely; the side panel streams and groups steps",
  out="fonts, sizes, colours and layout (item 5, owner picks from a mock), tab attach, Talk."),
 TNC(key="v13e", who="t3-claude", pts=2, wave=41, after=["v13a", "v13d"],
  title="v1.3.0 add-on 8: every add-on path accepts only Kheira's own extension origin",
  owns=[AN + "minion_pages.ts", AN + "minion_pages.test.ts", MI + "browserext/**", LEARN],
  accept=ACC("aux-node", "mission"),
  steps=["Why: item V13E, owner Cheng 16 Dec ('build'); scope " + "docs/v1.3.0/k52-addon-scope.md in the harness repo (~/fleet-workspaces/trellis-harness/docs/v1.3.0/k52-addon-scope.md), section 5 item 8 (security, doc 94 Security 1). CODE-PROVEN: the add-on paths accept any chrome-extension:// origin (originOk in aux-node/src/minion_pages.ts L612-613 region and the browserext service): any other installed Chromium extension could talk to the owner's node.",
         "Pin the allowed extension origin to Kheira's own extension id on every add-on path (page API, WebSocket upgrade, the add-on routes): find the id from the add-on's pairing record (the one already stored when the add-on pairs) and refuse other chrome-extension origins with 403; a page on the node's own host is unchanged. No new option or flag, no change to the pairing flow. If the id cannot be known before pairing, the first pairing must still work.",
         "Tests first, each failing before: a request with Origin chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa to /mission/api/assist is refused 403 after pairing; the paired add-on's own origin works; the node's own page origin works; first pairing works. Run on Ryzen only. " + TR("trail callers originOk", "trail callers hostOk"),
         TESTS1ST],
  test="aux-node + mission tests: a foreign extension origin is refused, the paired add-on and the node's own page work",
  out="pairing flow, attach, looks."),
 TNC(key="v13b", who="t3-claude", pts=2, wave=42, after=["v13e"],
  title="v1.3.0 add-on 2: while reconnecting the chat waits and says so; 'Edge is not running' only after 60 s away",
  owns=[AN + "browser_ext.ts", AN + "browser_ext.test.ts", LEARN],
  accept=ACC("aux-node"),
  steps=["Why: item V13B, owner Cheng 16 Dec ('build'); scope " + "docs/v1.3.0/k52-addon-scope.md in the harness repo (~/fleet-workspaces/trellis-harness/docs/v1.3.0/k52-addon-scope.md), section 5 item 2, evidence K49 section 1 (live, 16 Dec 02:29-02:31Z): during the install reload the add-on was reconnecting for 1-3 minutes; `pane_open` took the real-Edge path, failed after 30 s with `The Kheira browser add-on could not open ...` and once `Edge is not running on EffiBit01` while the pane list showed `x-addon-reconnecting`; the model then told the owner the wrong thing (browser_ext.ts ~L112-114 wording, L700 implicitReal).",
         "In browser_ext.ts: while the add-on is in its reconnect window (the pane `x-addon-reconnecting`, or a disconnect less than 60 s ago), a pane_open that needs the add-on waits up to 45 s (the existing OPEN_TAB_WAIT_MS, reuse it) for it to come back, then, if still away, fails with exactly: `The Kheira add-on is reconnecting (it was just updated). Try again in a minute.` The words `Edge is not running` are only used when no add-on has connected for more than 60 s. A successful reconnect inside the wait continues the open as normal. No new option or flag.",
         "Tests first, each failing before, with the real states: add-on reconnecting, comes back after 5 s -> the open succeeds; stays away 50 s -> the reconnecting sentence, never `Edge is not running`; no add-on for 70 s -> `Edge is not running`; add-on present -> unchanged. Fake timers; run on Ryzen only. " + TR("trail callers OPEN_TAB_WAIT_MS", "trail skeleton aux/packages/aux-node/src/browser_ext.ts"),
         TESTS1ST],
  test="browser_ext tests: reconnecting waits then says reconnecting; Edge-not-running only after 60 s away",
  out="tab attach across a reload (item 3, spike first), the 30 s pane_act timeout wording."),
 TNC(key="v13c", who="t3-agy", pts=3, wave=43, after=["v13b", "v13d"],
  title="v1.3.0 add-on 7: Kheira closes a tab it opened itself, never one the owner attached",
  owns=[AN + "browser_ext.ts", AN + "browser_ext.test.ts", f"{P}/browser-ext/src/**", f"{P}/browser-ext/static/manifest.json", LEARN],
  accept=ACC("browser-ext", "aux-node"),
  steps=["Why: item V13C, owner Cheng 16 Dec ('build'); scope " + "docs/v1.3.0/k52-addon-scope.md in the harness repo (~/fleet-workspaces/trellis-harness/docs/v1.3.0/k52-addon-scope.md), section 5 item 7, evidence K49 section 1: Kheira cannot close an Edge tab (the add-on has no chrome.tabs.remove; close-app only detaches, browser_ext.ts L766-770), so every test or `open` leaves a tab in the owner's Edge (the Example Domain tab he had to close by hand).",
         "Add the close: the add-on records which tabs IT opened (pane_open through the add-on) and, on `close app` or a close request for that pane, calls chrome.tabs.remove for those tabs only; a tab the owner attached himself is only detached, as today; a tab already gone is a plain no-op. Keep the manifest permission change minimal (tabs is only needed if not already there; say in the learning if one was added: it shows once as an Edge permission prompt on update). No new option or flag.",
         "Tests first, each failing before: open through the add-on then close -> remove called for that tab; owner-attached tab then close -> detach only, remove NOT called; unknown or already-closed tab -> no throw. Run on Ryzen only. " + TR("trail callers closeApp", "trail skeleton aux/packages/browser-ext/src/service_worker.ts"),
         TESTS1ST],
  test="browser-ext + aux-node tests: a tab Kheira opened is closed; an owner-attached tab is only detached",
  out="owner-attached tabs, the attach model, looks."),
 TNC(key="c1", who="t3-claude", pts=5, wave=44, after=["k50"],
  title="v1.3.0 Claude subscription 1: core bridge, one claude -p process per model request, replay and admission (K54)",
  owns=[CI + "claudebridge/**", LEARN],
  accept=ACC(go=True),
  steps=["Why: item C1, " + "OWNER 16 Dec (verbatim): \"I just want it to use like what i doing for hermes with claude plan under my name. You decide\". Orchestrator decisions on K54 gates: G1 method A approved (Cheng: Yes, approve and make the cards); G3 local CLI login of the owner's own Claude plan, Kheira stores no credential; G7 Kheira uses its own honest caller name (never another product's), about 1.7x more work per 5-hour window than the default sdk-cli; G6 no cost caps (cost 0), the page says subscription; G8 pin one qualified Claude Code version per release. No 1.2.x release; ships in v1.3.0; tests on Ryzen only. Design: docs/v1.3.0/k54-claude-subscription-provider.md in the harness repo (~/fleet-workspaces/trellis-harness/docs/v1.3.0/k54-claude-subscription-provider.md), sections 1.3, 1.4, 3.2 and 4 card 1. The method is: run the unmodified `claude` CLI as the transport (never hold or use the subscription token; Anthropic's rules forbid that and allow the signed-in CLI).",
         "New Go package core/internal/claudebridge: spawn `claude -p --input-format stream-json --output-format stream-json` with the fixed argv and a scrubbed environment (no inherited ANTHROPIC_* keys or backend switches; set CLAUDE_CODE_ENTRYPOINT to `kheira` and CLAUDE_CODE_DISABLE_ARTIFACT=1 as the plugin's directsdk_setup.py CALLER_IDENTITY does with its own name), build the stdin frames from an Anthropic Messages request body (port of directsdk.py L294-348 from ~/.hermes/plugins/claude-subscription-directsdk-experimental/), `shouldQuery:false` plus the zero-turn ack replay (directsdk.py L1305-1320), one-request admission, process-group kill on cancel, concurrency cap 4. Exposes a Go API: Run(ctx, requestBody) returning the event stream and the exit/usage result. NO HTTP, no egress wiring (card 3), no SSE re-emit (card 2). The plugin is Python: read it, port the behaviour, never import or run it.",
         "Tests first, each failing before: a fake `claude` executable (a test script printing recorded stream-json lines) drives Run: frames built correctly for text, tool_use and tool_result histories; zero-turn acks replayed; a second request while one is admitted waits; cancel kills the whole process group (no child left); env is scrubbed (ANTHROPIC_API_KEY in the parent is absent in the child); missing binary gives a typed error. Go tests on Ryzen only. " + TR("trail skeleton core/internal/egress/egress.go", "trail ask 'process group kill exec Cmd Setpgid'"),
         TESTS1ST],
  test="go test ./core/internal/claudebridge: fake claude drives frames, replay, admission, cancel, scrubbed env",
  out="the SSE stream (card 2), egress (card 3), catalogue (card 4), error mapping (card 5)."),
 TNC(key="c2", who="t3-claude", pts=3, wave=45, after=["c1"],
  title="v1.3.0 Claude subscription 2: bridge stream, claude stream-json events become an Anthropic SSE stream (K54)",
  owns=[CI + "claudebridge/**", LEARN],
  accept=ACC(go=True),
  steps=["Why: item C2, " + "OWNER 16 Dec (verbatim): \"I just want it to use like what i doing for hermes with claude plan under my name. You decide\". Orchestrator decisions on K54 gates: G1 method A approved (Cheng: Yes, approve and make the cards); G3 local CLI login of the owner's own Claude plan, Kheira stores no credential; G7 Kheira uses its own honest caller name (never another product's), about 1.7x more work per 5-hour window than the default sdk-cli; G6 no cost caps (cost 0), the page says subscription; G8 pin one qualified Claude Code version per release. No 1.2.x release; ships in v1.3.0; tests on Ryzen only. Design: docs/v1.3.0/k54-claude-subscription-provider.md in the harness repo (~/fleet-workspaces/trellis-harness/docs/v1.3.0/k54-claude-subscription-provider.md), section 3.2 and 4 card 2. pi-ai already parses a normal Anthropic Messages SSE stream, so the bridge must emit exactly that and nothing in aux/ changes (the K35-K44 guards stay where they are).",
         "In core/internal/claudebridge add the translator: stream_event re-emit (message_start, content_block_start/delta/stop for text, thinking, input_json_delta and the tool_use header, message_delta, message_stop), `ping` for events with no output, usage from the `result` event and the admission capture, a final message_stop; error events become the typed errors card 5 maps. Pure function over the event stream from card 1: no network, no HTTP server here.",
         "Tests first, each failing before: recorded real stream-json captures (copy 4 into testdata: plain text, text + one tool_use, thinking + text, an error result) produce byte-valid Anthropic SSE that a reference parser reads back to the same content blocks; usage totals match the result event; a truncated stream ends with a typed error, not a hang. Go tests on Ryzen only. " + TR("trail callers Run claudebridge"),
         TESTS1ST],
  test="go test claudebridge: stream-json captures translate to valid Anthropic SSE with correct usage",
  out="egress wiring (card 3), the catalogue, error messages."),
 TNC(key="c3", who="t3-claude", pts=4, wave=46, after=["c2"],
  title="v1.3.0 Claude subscription 3: egress bridge profile in process, per-profile timeout (K54)",
  owns=[CI + "egress/**", CT + "serve_egress.go", CT + "serve_egress_test.go", LEARN],
  accept=ACC(go=True),
  steps=["Why: item C3, " + "OWNER 16 Dec (verbatim): \"I just want it to use like what i doing for hermes with claude plan under my name. You decide\". Orchestrator decisions on K54 gates: G1 method A approved (Cheng: Yes, approve and make the cards); G3 local CLI login of the owner's own Claude plan, Kheira stores no credential; G7 Kheira uses its own honest caller name (never another product's), about 1.7x more work per 5-hour window than the default sdk-cli; G6 no cost caps (cost 0), the page says subscription; G8 pin one qualified Claude Code version per release. No 1.2.x release; ships in v1.3.0; tests on Ryzen only. Design: docs/v1.3.0/k54-claude-subscription-provider.md in the harness repo (~/fleet-workspaces/trellis-harness/docs/v1.3.0/k54-claude-subscription-provider.md), sections 3.1 items 3-5, 3.2 and 4 card 3. Egress today dials a host (loopback is refused, egress.go L447-450) and provider.setup overwrites every model profile with TimeoutS 120 (serve_egress.go L73), a cap over the WHOLE streamed body (egress.go L248): normal Claude turns would be cut.",
         "In egress: a bridge profile kind (`kind = \"claude-bridge\"` in egress.toml) whose request is handed to claudebridge in process instead of dialled; policy, the budget gate, the credential-free path and the response redactor stay in front of it as for any model profile. Per-profile `timeout_s` is honoured and `provider.setup` stops overwriting an existing timeout; the claude profile defaults to 900 s. No credential, no vault lookup for this kind.",
         "Tests first, each failing before: a request to /egress/claude/v1/messages reaches a fake bridge and streams its SSE back through the redactor (a vault value echoed in the stream is cut); the profile timeout 900 is kept after provider.setup for another profile; the old 120 s profiles are unchanged; a bridge error becomes the typed status. Go tests on Ryzen only. " + TR("trail skeleton core/internal/egress/egress.go", "trail callers SetupProvider"),
         TESTS1ST],
  test="go test egress + trellisd: the claude bridge profile streams through policy and redaction with its own timeout",
  out="catalogue and welcome (card 4), error messages (card 5)."),
 TNC(key="c4", who="t3-claude", pts=3, wave=47, after=["c3"],
  title="v1.3.0 Claude subscription 4: catalogue entry, welcome path with no key, plan status (K54)",
  owns=[MI + "welcome/providers.ts", MI + "welcome/welcome.ts", MI + "welcome/welcome.test.ts", MI + "welcome/providers.test.ts", AN + "models_catalog.ts", LEARN],
  accept=ACC("mission", "aux-node"),
  steps=["Why: item C4, " + "OWNER 16 Dec (verbatim): \"I just want it to use like what i doing for hermes with claude plan under my name. You decide\". Orchestrator decisions on K54 gates: G1 method A approved (Cheng: Yes, approve and make the cards); G3 local CLI login of the owner's own Claude plan, Kheira stores no credential; G7 Kheira uses its own honest caller name (never another product's), about 1.7x more work per 5-hour window than the default sdk-cli; G6 no cost caps (cost 0), the page says subscription; G8 pin one qualified Claude Code version per release. No 1.2.x release; ships in v1.3.0; tests on Ryzen only. Design: docs/v1.3.0/k54-claude-subscription-provider.md in the harness repo (~/fleet-workspaces/trellis-harness/docs/v1.3.0/k54-claude-subscription-provider.md), section 4 card 4 and 3.1 items 1-2, 6. The owner picks Claude in Welcome and the machine's own signed-in Claude is used: no key, no provider.setup key step.",
         "Add a `claude` preset (api anthropic-messages, egress_profile claude, no key, the pinned [1m] models of K54 section 3, cost zero) that skips provider.setup; welcome writes the model and the bridge profile. A status route reports `claude --version`, `claude auth status` and the install/login hints from the plugin README (L15-24, L232-238) in plain words; no login is performed by Kheira and nothing is stored. The model list is the preset list, `source: builtin`. The page shows `Claude subscription (no cost tracking)`.",
         "Tests first, each failing before: the claude preset appears, needs no key, writes [model.claude-*] with egress_profile claude; status reports not installed / not signed in / ready from a fake CLI; other presets unchanged. Run on Ryzen only. " + TR("trail callers welcomeSetup", "trail skeleton aux/packages/mission/src/welcome/providers.ts"),
         TESTS1ST],
  test="mission + aux-node tests: claude preset needs no key; status reports install and sign-in in plain words",
  out="login flows, account picker, multi-login (not in v1.3.0)."),
 TNC(key="c5", who="t3-claude", pts=3, wave=48, after=["c4"],
  title="v1.3.0 Claude subscription 5: plan-limit, sign-in and billing errors in plain words, no silent paid fallback (K54)",
  owns=[AR + "errors.ts", AR + "errors.test.ts", AR + "model_call.ts", AR + "model_call.test.ts", LEARN, f"{P}/agent-runtime/src/errors_e1.test.ts", f"{P}/agent-runtime/src/t046.test.ts"],
  accept=ACC("agent-runtime"),
  steps=["Why: item C5, " + "OWNER 16 Dec (verbatim): \"I just want it to use like what i doing for hermes with claude plan under my name. You decide\". Orchestrator decisions on K54 gates: G1 method A approved (Cheng: Yes, approve and make the cards); G3 local CLI login of the owner's own Claude plan, Kheira stores no credential; G7 Kheira uses its own honest caller name (never another product's), about 1.7x more work per 5-hour window than the default sdk-cli; G6 no cost caps (cost 0), the page says subscription; G8 pin one qualified Claude Code version per release. No 1.2.x release; ships in v1.3.0; tests on Ryzen only. Design: docs/v1.3.0/k54-claude-subscription-provider.md in the harness repo (~/fleet-workspaces/trellis-harness/docs/v1.3.0/k54-claude-subscription-provider.md), section 4 card 5. Today a 429 is a plain transient retry (errors.ts L513-523); on a subscription a 429 means the 5-hour or weekly window is used up.",
         "Map: 429 with `anthropic-ratelimit-unified-reset` -> a plan-window stop that says when it resets (no retry storm); 401 -> `sign in again on that machine`; 402 or `extra usage` -> a billing stop with NO fallback to another provider; missing CLI (the bridge's 503) -> the install hint. Never fall back silently to a paid provider. The K35 retry budget and K44 guard stay as they are.",
         "Tests first, each failing before: each of the five responses gives the exact plain sentence and the right retry or stop behaviour; a normal 429 on another provider is unchanged. Run on Ryzen only. " + TR("trail callers classifyProviderError", "trail callers executeWithRetryAndFallback"),
         TESTS1ST],
  test="agent-runtime tests: subscription errors say plan window, sign in, billing, install in plain words and never fall back to paid",
  out="the bridge itself, live qualification (K-card after build)."),
 TNC(key="v13f", who="t3-claude", pts=3, wave=49, after=["c5"],
  title="v1.3.0 a reply that ends on the length limit with no text and no call is not 'done': one nudge, else an honest line",
  owns=[AR + "model_call.ts", AR + "model_call.test.ts", AR + "turn_stop.ts", AR + "turn_stop.test.ts", LEARN],
  accept=ACC("agent-runtime"),
  steps=["Why: item V13F, owner Cheng 16 Dec (the OSIRIS ask that Kheira answered with nothing). PROVEN live on effibit01 (docs/v1.3.0/k53-osiris-answer-gap.md in the harness repo (~/fleet-workspaces/trellis-harness/docs/v1.3.0/k53-osiris-answer-gap.md), section 1, ledger seq 73701-73730): the page chat's 4th model request used the whole 8192-token output cap on 36,269 chars of thinking (the same two sentences 74 times) with no text and no tool call; the turn ended as turn_outcome `done` with no guard notice, so the owner saw an empty reply. Also the profile has no output cap of its own and models.toml max_output (65536) is never read (model_call.ts maxTokensFor, L54-66).",
         "(1) In the turn loop: when a reply ends with stopReason length and has NO text and NO complete tool call, do not finish the turn as done. Make ONE more model request with the thinking dropped and one user line: `Your last reply ran out of room while thinking. Answer the owner now in plain text, briefly, from what you already read.` If that reply is empty too, end the turn with the plain line `No answer: the model ran out of output room. Ask again, or try a shorter question.` (the same chat-closing path K31/K35 use), never an empty done. (2) maxTokensFor falls back to the model's models.toml max_output before 8192 (the profile value still wins; summary calls keep their own). No new option or flag.",
         "Tests first, each failing before, with the real shape (a reply that is thinking only with stopReason length): the nudge request is sent once and its text becomes the answer; a second empty reply ends with the plain line; a normal length stop WITH text or a call is unchanged; maxTokensFor uses max_output when the profile has none. Run on Ryzen only. " + TR("trail callers maxTokensFor", "trail ask 'turn_outcome done stopReason length'"),
         TESTS1ST],
  test="agent-runtime tests: an empty length stop gets one nudge, then an honest line, never a silent done",
  out="why the model loops, the page-chat framing (next card), the model choice."),
 TNC(key="v13g", who="t3-agy", pts=2, wave=50, after=["v13f", "v13a"],
  title="v1.3.0 page chat turn names the attached page and says 'read the page and open its collapsed panels'",
  owns=[AN + "wire_ui_minion.ts", AN + "wire_ui_minion.test.ts", AN + "task_context.ts", AN + "task_context.test.ts", LEARN],
  accept=ACC("aux-node"),
  steps=["Why: item V13G, owner Cheng 16 Dec (Hermes answered the OSIRIS incident ask with 146 alert headlines, Kheira did not). PROVEN (docs/v1.3.0/k53-osiris-answer-gap.md in the harness repo (~/fleet-workspaces/trellis-harness/docs/v1.3.0/k53-osiris-answer-gap.md), section 3 rows 2-3): Hermes' turn envelope says 'this pinned OSIRIS tab, you hold its lease' and its model clicked Live Alerts and read the panel; Kheira's page-chat turn carried only the words (under a mission persona with history tools), and in 3 tries the model read 'incidents' as its own mission history and never opened the panel.",
         "In the page-chat turn context (wire_ui_minion.ts withTaskContext / task_context), add a short block when a page is attached: the pane id and its title and url, and one sentence: `A question about what is happening or what to watch means: read this page, and open its collapsed panels, before you use history.` Keep it under 300 characters, put it before the add-on notice, and only when a pane is attached. No new option or flag; the add-on notice stays out of the prompt (card v13a).",
         "Tests first, each failing before: with an attached pane `x-1 OSIRIS http://127.0.0.1:3000` the built context contains the pane id, title, url and the sentence; without an attached pane it does not; length under 300 characters. Run on Ryzen only. " + TR("trail callers withTaskContext", "trail skeleton aux/packages/aux-node/src/task_context.ts"),
         TESTS1ST],
  test="aux-node tests: the page chat turn names the attached page and tells the agent to read it and open its panels",
  out="the model choice, history tools, the empty-reply guard (previous card)."),
 TNC(key="v13h", who="t3-agy", pts=3, wave=51, after=["v13d"],
  title="v1.3.0 Talk 1: honest states (Starting voice, Hearing you) and an error when the speech engine never answers",
  owns=[f"{P}/mission/static/assist-panel.mjs", f"{P}/mission/static/assist-panel.test.mjs", f"{P}/mission/static/voice.mjs", f"{P}/mission/static/voice-work.test.mjs", f"{P}/mission/static/voice-barge.test.mjs", MI + "voice/server.ts", MI + "voice/server.test.ts", MI + "ui/voice_states.static.test.ts", LEARN],
  accept=ACC("mission"),
  steps=["Why: item V13H, Owner Cheng 16 Dec, after P2: \"It show listening but nothing show next to talk.  the setting show the input move when i talked\" (Talk says Listening, no text appears, the Windows input level moves). PROVEN (docs/v1.3.0/voice-talk-diagnosis.md in the harness repo (~/fleet-workspaces/trellis-harness/docs/v1.3.0/voice-talk-diagnosis.md), section 1 item 4, section 2): the panel shows `Listening` for five different situations (assets still loading, VAD not started, the engine never answering ready, a silent mic, the panel hearing you); on Ryzen `Listening` showed 22.6 s before the socket was ready and speech in that window is dropped. effibit01's engine itself works (P1 probe: ready 2.1 s, correct transcript), so the owner cannot tell what is wrong.",
         "Slices VT1 + VT2 of the design (section 4): (VT1) clicking Talk shows `Starting voice...` (a new state `starting`) until voice.mjs reports ready; only then `Listening`; `hearing you` becomes `Hearing you`; the Talk button is shown pressed but the status is not `Listening` while starting. (VT2) no `ready` 20 s after the socket opens -> teardown(\"error\", \"Voice did not start on this machine. Try again.\") shown in red next to Talk; server side: the engine start is capped at 30 s and answers E_ENGINE with a log line naming the step. Plain words only; no new option or flag.",
         "Tests first, each failing before: a fake createVoice that never calls onState keeps the status `Starting voice...`, never `Listening`; onState hearing you shows `Hearing you`; a fake WebSocket that opens but never sends ready gives the error text at 20 s (fake timers); a makeEngine that never resolves gives E_ENGINE at 30 s. The page tests are *.test.mjs: run them through a bridge MI ui/voice_states.static.test.ts (new, the way other ui/*.static.test.ts run the mission/static tests) so the mission test glob covers them. Existing voice tests stay green. Run on Ryzen only. " + TR("trail callers createVoice", "trail skeleton aux/packages/mission/static/voice.mjs"),
         TESTS1ST],
  test="mission tests: Talk says Starting voice until ready; an engine that never answers ends in a plain error",
  out="the mic hint, prefetch and docs (next card), the side panel Talk (later), the speech engine choice (K56)."),
 TNC(key="v13i", who="t3-agy", pts=2, wave=52, after=["v13h"],
  title="v1.3.0 Talk 2: 'No sound from the microphone' hint, background prefetch of the voice files, troubleshooting docs",
  owns=[f"{P}/mission/static/assist-panel.mjs", f"{P}/mission/static/assist-panel.test.mjs", f"{P}/mission/static/voice.mjs", f"{P}/mission/static/voice-work.test.mjs", "docs/voice.md", MI + "ui/voice_states.static.test.ts", LEARN],
  accept=ACC("mission"),
  steps=["Why: item V13I, Owner Cheng 16 Dec, after P2: \"It show listening but nothing show next to talk.  the setting show the input move when i talked\" (Talk says Listening, no text appears, the Windows input level moves). (docs/v1.3.0/voice-talk-diagnosis.md in the harness repo (~/fleet-workspaces/trellis-harness/docs/v1.3.0/voice-talk-diagnosis.md), section 4, slices VT3, VT4, VT5). The input level moves in Windows but nothing reaches Talk: the panel cannot tell a silent stream from a stream it does not hear.",
         "(VT3) after ready, if the mic stream's level (AnalyserNode on the same stream, text only, Talk stays on) stays under a floor for 8 s, show `No sound from the microphone. Check the input device.`; (VT4) once voice/status says available, start fetching the voice assets in the background (no mic, no socket) so the first click does not wait on downloads; (VT5) docs/voice.md gets a `Talk does nothing` section: the four states, the lock icon (Microphone Allow), the Windows input level, what each message means.",
         "Tests first, each failing before: a fake stream of zeros shows the hint at 8 s, a stream with signal shows none; status available issues the prefetches and calls getUserMedia zero times. Run on Ryzen only. " + TR("trail callers startVoice", "trail skeleton aux/packages/mission/static/voice.mjs"),
         TESTS1ST],
  test="mission tests: a silent mic stream shows the hint; prefetch needs no mic; docs have the troubleshooting section",
  out="the effibit01 root cause (needs the owner's browser evidence), the engine swap (K56)."),
 TNC(key="v13j", who="t3-claude", pts=4, wave=53, after=["v13f", "c4", "v13i"],
  title="v1.3.0 setup: choose the reasoning effort (low, medium, high) per model; the agent passes it to the model",
  owns=[MI + "welcome/welcome.ts", MI + "welcome/welcome.test.ts", MI + "welcome/api.ts", MI + "welcome/api.test.ts", MI + "welcome/providers.ts", f"{P}/mission/static/welcome.mjs", f"{P}/mission/static/welcome.html", f"{P}/mission/static/welcome.test.mjs", MI + "ui/welcome_effort.static.test.ts", AR + "types.ts", AR + "types.test.ts", AR + "model_call.ts", AR + "model_call.test.ts", LEARN],
  accept=ACC("mission", "agent-runtime"),
  steps=["Why: item V13J, owner Cheng 16 Dec verbatim: \"I want the setup to include the ability to set reasoning effort to different level\" (after: \"How do i change the effort values to high for example\"). CHECKED in code 16 Dec: Kheira has no such setting. A model can be flagged as reasoning (agent-runtime/src/types.ts L176-190) but nothing passes a level to the provider call, and Welcome/models.toml have no field. The model library pi-ai already takes `options.reasoning` and clamps it per model (clampThinkingLevel), as the Hermes agent does with `agent.reasoning_effort`. This is a new feature, not a fault fix.",
         "(1) Welcome (setup): a `Reasoning effort` choice for the model: Default (nothing sent), Low, Medium, High, shown only for a model whose capabilities include reasoning/thinking; written as `reasoning_effort = \"high\"` in that model's [model.<id>] section of models.toml, and returned by the model list so the page shows it. A model without the capability ignores it. Changing it later is the same Welcome step (keep every other line, like upsertModelSection). (2) Runtime: types.ts maps `reasoning_effort` onto the model entry; model_call.ts passes it as `reasoning` in the stream options for models that support it, and sends nothing when unset (today's behaviour). Plain words in the page; no new flag.",
         "Tests first, each failing before: Welcome writes and rewrites `reasoning_effort` and keeps other lines; the field is absent for a model with no reasoning capability; the model list shows the value; model_call passes reasoning high for a flagged model, nothing when unset or the model does not support it (assert on the options the stream receives); invalid value is refused with a plain message. The page tests are *.test.mjs: run them through the bridge MI ui/welcome_effort.static.test.ts (new). Run on Ryzen only. " + TR("trail callers upsertModelSection", "trail callers clampThinkingLevel", "trail skeleton aux/packages/mission/static/welcome.mjs"),
         TESTS1ST],
  test="mission + agent-runtime tests: setup stores a reasoning effort per model and the agent passes it to the model",
  out="a default per model (owner picks later), the per-turn effort switch in chat, Hermes' own effort setting."),
 TNC(key="v13k", who="t3-claude", pts=3, wave=54, after=["v13j"],
  title="v1.3.0 reply style 1: one shared REPLY_STYLE rule in every agent's system prompt, replacing 'report only the result'",
  owns=[AR + "reply_style.ts", AR + "reply_style.test.ts", AR + "default_rules.ts", AR + "default_rules.test.ts", AR + "session_store.ts", MI + "chat/plain_reply.ts", MI + "chat/plain_reply.test.ts", LEARN],
  accept=ACC("agent-runtime", "mission"),
  steps=["Why: item V13K, OWNER 16 Dec (verbatim): \"What about the way kheira output the conversation versa hemes agent which is more structure and human reply\"; decisions \"Go with 1\" = the recommended choice on each: (1) a simple ask stays short (1-2 sentences), structure only when the answer has parts; (2) the agent name goes in the bubble header, not in the text; (3) the step list sits behind a closed Steps (N) fold, failed step first, in plain words; (4) the closing line Nothing needed from you. is dropped. Also: Talk speaks only the first paragraph; Hermes-style cards come later. Design and evidence: docs/v1.3.0/k57-reply-style.md in the harness repo (~/fleet-workspaces/trellis-harness/docs/v1.3.0/k57-reply-style.md) sections 3-4 (verified: default rules.md says `report only the result`, `End with ... Nothing needed from you.`, `Start every reply with your name`; the page chat does NOT get PLAIN_REPLY).",
         "New agent-runtime/src/reply_style.ts exporting REPLY_STYLE (about 1,000 chars, the draft in section 4, with the owner's four decisions: outcome in one plain first-person sentence; for a simple ask at most one more sentence and stop; when the answer has parts, a short account of what you did and how you checked, then bold labels or short ### headings, bullets, a Markdown table when comparing three or more things, numbered steps for procedures; the chat shows Markdown; no ids or paths unless asked; no name prefix; end on the result or one real question, never `Nothing needed from you.`). withBuiltInRules appends it like NEVER_FABRICATE_RULE unless the text already holds its mark, so it reaches every owner-facing agent. The default rules.md drops rule 3's closing clause and rule 4 (old text to OLDER_FOUR_RULES_TEXTS; unedited files upgrade, owner-edited ones never touched). PLAIN_REPLY keeps its name for JSON/owner-string uses; its text becomes `Follow the reply style in your rules.` or withPlainRule is a no-op where the system prompt already holds REPLY_STYLE. `work:` sessions, watch checks and the planner stay unchanged (JSON).",
         "Tests first, each failing before: REPLY_STYLE is in the system prompt of a page-chat, an Agent Chat and a mission agent and absent from a `work:` turn; an unedited old rules.md is upgraded and an edited one is not. Run on Ryzen only. " + TR("trail callers withBuiltInRules", "trail callers withPlainRule"),
         TESTS1ST],
  test="agent-runtime + mission tests: the reply-style rule is in every owner-facing system prompt and the old default rules upgrade",
  out="the frame (name header, steps fold: next card), the renderer (v13d), Hermes-style cards, Talk (next card)."),
 TNC(key="v13l", who="t3-agy", pts=3, wave=55, after=["v13k", "v13g", "v13d"],
  title="v1.3.0 reply style 2: name in the bubble header, closed Steps fold, no 'What I did' text, Talk speaks the outcome",
  owns=[AN + "wire_ui_minion.ts", AN + "wire_ui_minion.test.ts", AN + "wire_ui_overlord.ts", AN + "wire_ui_overlord.test.ts", f"{P}/mission/static/chat-cards.mjs", f"{P}/mission/static/assist-panel.css", f"{P}/mission/static/voice.mjs", MI + "ui/reply_frame.static.test.ts", LEARN],
  accept=ACC("aux-node", "mission"),
  steps=["Why: item V13L, OWNER 16 Dec (verbatim): \"What about the way kheira output the conversation versa hemes agent which is more structure and human reply\"; decisions \"Go with 1\" = the recommended choice on each: (1) a simple ask stays short (1-2 sentences), structure only when the answer has parts; (2) the agent name goes in the bubble header, not in the text; (3) the step list sits behind a closed Steps (N) fold, failed step first, in plain words; (4) the closing line Nothing needed from you. is dropped. Also (orchestrator, recommended): Talk speaks only the first paragraph and skips tables; Hermes-style cards come later, after this proves itself. Design: docs/v1.3.0/k57-reply-style.md in the harness repo (~/fleet-workspaces/trellis-harness/docs/v1.3.0/k57-reply-style.md) section 4 `Chat frame changes` (verified: code adds the `Effibit01Minion:` prefix and a `What I did: 1. click e32 ...` text list from pane-action summaries to the page's reply text).",
         "(1) The page bubble shows the agent name in its header and the prefix is stripped from the shown text; applyNamePrefix stays only for plain-text channels (Telegram relays, tells); fix the mid-text duplicate (drop a `\n\n<Name>:` that follows a pre-tool sentence). (2) The page stops adding the `What I did:` text when the renderer can draw the turn's steps: the steps already ride on the message; show them as a closed `Steps (N)` fold, failed step first, in plain words with no element refs (v13d's grouped step card); voice and plain channels keep the text list. (3) Talk: strip Markdown before speaking and speak only the first paragraph, a table as its first line only (voice.mjs splitSentences). Overlord and minion pages both.",
         "Tests first, each failing before, REAL strings from the K57 report: a reply `Effibit01Minion: Route found...` renders with the name in the header and none in the body; a turn with 3 steps renders a closed fold `Steps (3)` and no `What I did:`; a failed step is first; the duplicate `\n\nEffibit01Minion:` mid-text is removed; Talk gets `Route found: 39 min` without asterisks or pipes. The page tests are *.test.mjs: run them through the bridge MI ui/reply_frame.static.test.ts (new). Run on Ryzen only. " + TR("trail callers applyNamePrefix", "trail ask 'What I did step list pane action summaries'"),
         TESTS1ST],
  test="aux-node + mission tests: name in the header, closed Steps fold, no What I did text, Talk speaks the outcome",
  out="Hermes-style cards (later), the reply wording (previous card), the renderer itself (v13d)."),
 TNC(key="v13m", who="t3-claude", pts=2, wave=56, after=["v13d"],
  title="v1.3.0 'open <app> on effibit01' in the Overlord chat: match the real machine names; allow a trailing 'machine'",
  owns=[f"{P}/mission/static/chat-cards.mjs", f"{P}/mission/static/chat_cards_r198.test.mjs", MI + "assist/chat_actions.ts", MI + "assist/chat_actions.test.ts", MI + "ui/open_app_machine.static.test.ts", LEARN],
  accept=ACC("mission"),
  steps=["Why: item V13M, owner Cheng 16 Dec verbatim: \"The earlier change to be able to open apps from overlord on another machine by typing open app on effibit01 does not work anymore after removing the open apps panel.\" PROVEN on the real Ryzen page (docs/v1.3.0/k59-open-app-on-machine.md in the harness repo, sections 1, 3, 4): the page matches the typed machine exactly against `trellis-m-effibit01` / `This main machine (NGOM-RYZEN5800X)`, so `effibit01` and `ryzen` match nothing (chat-cards.mjs L194-199 optionFor, failure L256); the unit test invents the names. A line the chat pattern does not match goes to the MODEL; a bare host with a machine becomes a desktop app.",
         "OWNER 16 Dec (verbatim): \"Why the effibit01 name has all the trellis-m- attached to it. It should take the machine name\" and \"you should not ask to add in code for accept a trailing machine. If not found open up the app panel\". The `trellis-m-` / `trellis-overlord-` text is only the fleet DEVICE name (fleetd.go L155-166). (1) One helper (open-app.mjs already has machineName) gives the DISPLAY name = host without that prefix (overlord row: its host name plus `this main machine`), used wherever pages show a machine (Open app list, Talk to, canvas tab labels, mission machine pick); the device name stays the internal id. (2) optionFor matches a typed name against the display name, the internal name and the id, case ignored; exact, else one unique match, else ask. (3) NO trailing-word pattern in chat_actions.ts. When the page cannot find the machine or app typed, it opens the Open app panel (shown although its button is hidden), prefilled with the address and the machine list, says so in plain words, and the model is not asked. A BARE_HOST becomes `https://...` as the canvas branch does. No new option or flag.",
         "Tests first, each failing before, with REAL option texts from the K59 run logs: the list shows `effibit01` (not `trellis-m-effibit01`) and `open example.com on effibit01` selects it; `on ryzen` selects the This main machine row; `on effibit` with two matches asks; `open http://127.0.0.1:3000 on effibit01 machine` (name not found) opens the Open app panel prefilled with that address and the machine list, and the model is not asked; a bare host sends `https://example.com`. The page tests are *.test.mjs: run them through the bridge MI ui/open_app_machine.static.test.ts (new). Run on Ryzen only. " + TR("trail callers optionFor", "trail callers pageActionOf"),
         TESTS1ST],
  test="mission tests: open <app> on <machine> matches real fleet names and a trailing 'machine', with real option texts",
  out="the live effibit01 open (needs the owner's yes after this lands), the Open app form's visibility."),
 TNC(key="v13n", who="t3-agy", pts=4, wave=57, after=["v13d"],
  title="v1.3.0 add-on panel layout: 42 px header with Chat | Learn switch, one 28 px status row, Learn as its own view",
  owns=[f"{P}/browser-ext/src/sidepanel*.ts", f"{P}/browser-ext/static/sidepanel.html", f"{P}/browser-ext/static/sidepanel.css", f"{P}/browser-ext/src/learn_view*.ts", LEARN],
  accept=ACC("browser-ext"),
  steps=["Why: item V13N, OWNER 16 Dec: \"accept all the recommendation for the UI\" (the 11 decisions of the K58 index: collapsed 28 px status row, Chat | Learn header switch, 13 px text with a text-size setting, Hermes bubble shapes, bundled Space Grotesk and JetBrains Mono, name in the header, Steps fold closed with N failed in red, Steps chip in the composer strip, Talk states, reasoning effort, same renderer on the page chat). Kheira keeps its ember colours. Pictures: docs/v1.3.0/mockups/ in the harness repo (~/fleet-workspaces/trellis-harness/docs/v1.3.0/mockups/, open 00-index.html; the picture files named below) 01b-panel-connected.png, 01c, 01d, 01e (status row states), 02b/02c/02e (Learn page, recording, switch), 02a and 01a are Now. Owner words: \"the connection and attached tab take up a lot of space. Not needed after the connection is done. Also learn on this tab can be a separate page\".",
         "Build the pictures, in the add-on's own panel code: (1) one sticky 42 px header: Kheira mark, agent name, a Chat | Learn two-item switch (red dot on Learn while recording), New chat, menu. (2) The Node connection card and the Attached tabs card become ONE 28 px row under the header: green dot, `Connected, <machine>, N tab: <title>`, a chevron that opens the full Node connection (Disconnect) and Attached tabs (Detach, Attach this tab) when clicked; the row opens by itself when not connected (reason in plain words, address and ticket fields, Connect) or reconnecting (`The Kheira add-on is reconnecting`, reason, Reconnect now), and folds when connected. Tab attaching itself is NOT changed (Kheira's own model stays). (3) Learn becomes its own view with Back to chat: teach a new skill, the Keep/Drop review card, skills learned (Run, Try again when the last run stopped), what Learn can do; the chat page no longer carries the Learn card. Same behaviour and messages as today, only the layout and the view split change.",
         "Tests first, each failing before: connected -> the row is collapsed and the full cards are hidden; disconnected/reconnecting -> the row is open with the reason text; chevron toggles; the Learn switch swaps views and a recording shows the red dot; no Learn card in the chat view; attach/detach/connect buttons still call the same handlers (existing sidepanel tests stay green). Run on Ryzen only. " + TR("trail skeleton aux/packages/browser-ext/src/sidepanel.ts", "trail callers renderLearn"),
         TESTS1ST],
  test="browser-ext tests: collapsed status row when connected, open with the reason otherwise, Learn as its own view",
  out="fonts, sizes and bubble shapes (next card), tab attach logic, Talk in the panel."),
 TNC(key="v13o", who="t3-agy", pts=4, wave=58, after=["v13n", "v13l"],
  title="v1.3.0 look: 13 px text with size setting, Hermes bubble shapes, composer strip with Steps chip, bundled open fonts",
  owns=[f"{P}/browser-ext/static/sidepanel.css", f"{P}/browser-ext/static/ember.css", f"{P}/browser-ext/static/fonts/**", f"{P}/browser-ext/src/sidepanel*.ts", f"{P}/mission/static/assist-panel.css", f"{P}/mission/static/fonts/**", "THIRD_PARTY_NOTICES.md", LEARN],
  accept=ACC("browser-ext", "mission"),
  steps=["Why: item V13O, OWNER 16 Dec: \"accept all the recommendation for the UI\" (the 11 decisions of the K58 index: collapsed 28 px status row, Chat | Learn header switch, 13 px text with a text-size setting, Hermes bubble shapes, bundled Space Grotesk and JetBrains Mono, name in the header, Steps fold closed with N failed in red, Steps chip in the composer strip, Talk states, reasoning effort, same renderer on the page chat). Kheira keeps its ember colours. Pictures: docs/v1.3.0/mockups/ in the harness repo (~/fleet-workspaces/trellis-harness/docs/v1.3.0/mockups/, open 00-index.html; the picture files named below) 03b-chat-reply.png, 03d, 06b-page-proposed.png (page at 1200 px) and the panel pictures. Values: docs/v1.3.0/k52-addon-scope.md section 3 (type scale, spacing, bubbles, composer).",
         "(1) Body text 13 px, message line 1.46, 10 px gap; a text size setting in the menu (12, 13, 14). (2) Bubble shapes of the pictures: the owner's bubble right at 85 percent, Kheira's reply full width with a small corner, role label 10 px uppercase; tables, code and the Steps fold styled as pictured. (3) Composer: textarea above a 44 px strip with the Steps on/off chip, the hint and Send (Stop while it works). (4) Fonts: bundle Space Grotesk (400, 600) and JetBrains Mono as local files, fetched from the upstream OFL releases (Google Fonts) into an isolated empty dir, SHA-256 recorded; licence texts into THIRD_PARTY_NOTICES.md; NEVER Hermes' Rules, Sigurd or Collapse files; fallbacks Segoe UI / system-ui and Consolas. Kheira's ember colours stay. Same for the overlord and minion page chat (assist-panel.css). No change to behaviour.",
         "Tests first, each failing before: the css tokens (body 13 px, bubble radius, gap) are asserted by a small test that reads the built css; the text size setting writes and applies 12/13/14; the fonts exist with the recorded hashes and no file named Rules, Sigurd or Collapse is in the tree; the zip build copies the fonts. Run on Ryzen only. " + TR("trail skeleton aux/packages/browser-ext/static/sidepanel.css", "trail callers buildZip"),
         TESTS1ST],
  test="browser-ext + mission tests: 13 px scale with a size setting, bubble and composer shapes, bundled open fonts only",
  out="behaviour, tab attach, the Hermes licensed fonts, the Learn view (previous card)."),
 TNC(key="v13p", who="t3-claude", pts=4, wave=59, after=["v13i"],
  title="v1.3.0 Talk: the agent's spoken reply is not sent back as the owner's message (Hermes echo guard and hold, ported)",
  owns=[f"{P}/mission/static/voice.mjs", f"{P}/mission/static/voice-echo.mjs", f"{P}/mission/static/voice-echo.test.mjs", f"{P}/mission/static/voice-barge.test.mjs", f"{P}/mission/static/voice.test.mjs", MI + "ui/talk_echo.static.test.ts", "THIRD_PARTY_NOTICES.md", LEARN],
  accept=ACC("mission"),
  steps=["Why: item V13P, owner Cheng 16 Dec verbatim: \"But there is still a problem, the agent reply get feedback into the mic which is wrong\" and \"That why i ask to look at the implementation in hermes newer version on voice dialogues\". REPRODUCED on Ryzen (docs/v1.3.0/k60-talk-echo.md in the harness repo (~/fleet-workspaces/trellis-harness/docs/v1.3.0/k60-talk-echo.md; harness and logs in docs/v1.3.0/k60/), sections 1, 2): at echo levels -50, -38, -26, -14 dBFS (70-855 ms delay) the reply's own voice passes the guard (Silero p 0.9-1.0, Chrome auto gain lifts even -50 dBFS to -17), barge-in cuts the reply and the whole echo is POSTED to the chat as the owner's message (7/7 runs); an echo after the reply ended is posted too. The no-echo control is clean.",
         "Port two Hermes mechanisms (MIT hermes-agent v1.0.2, hermes-talk v0.25.0; read-only, notes in docs/v1.3.0/k60/hermes-echo-findings.md): (i) the transcript self-echo guard of hermes-agent: `isTtsEcho` (apps/desktop/src/lib/voice-tts-echo.ts, difflib-style ratio >= 0.6, sliding window, min 10 chars) plus the audible-span ledger (voice-audible-speech.ts L20-50): remember the text actually spoken, and drop a transcript that matches it, for captures that start while speaking or within 3 s after playback; (ii) hermes-talk's echo-gate hold after playback (ECHO_GATE_HOLD_MS, 300-700 ms; talk_audio.py L64-71, 418, 455-456) so a short tail fragment is not sent. New voice-echo.mjs holds the ported helpers; voice.mjs uses them where a transcript is about to be posted (L907-924). Licence lines in THIRD_PARTY_NOTICES.md. No new setting. In-page playback for the browser echo canceller is NOT in this card.",
         "Tests first, each failing before: feed isTtsEcho the 7 real echo transcripts from the K60 logs (copy them as strings) -> dropped; a real interruption sentence that shares only a few words with the reply -> kept; a tail fragment within the hold -> dropped; after the hold -> kept. Pass criteria from the report section 6: rerun the Ryzen harness (docs/v1.3.0/k60/README.md, echo_e2e.mjs) before and after and report: 0 chat POSTs in the -50/-38/-26/-14, realistic-stop and tail runs, 1 POST with the real interruption, control unchanged (today 7/7 echo POSTs). The page tests are *.test.mjs: run them through the bridge MI ui/talk_echo.static.test.ts (new). Run on Ryzen only. " + TR("trail callers bargeIn", "trail skeleton aux/packages/mission/static/voice.mjs"),
         TESTS1ST],
  test="mission tests + the Ryzen echo run, so the spoken reply is never posted as the owner's message; a real interruption still is",
  out="in-page playback for the browser echo canceller, half-duplex, the owner's Windows setting, the speech engine swap."),
 TNC(key="v13q", who="t3-agy", pts=3, wave=60, after=["v13p", "v13o"],
  title="v1.3.0 panel Talk 1: one shared Talk controller (talk-control.mjs) for the page and the add-on; page unchanged",
  owns=[f"{P}/mission/static/assist-panel.mjs", f"{P}/mission/static/assist-panel.test.mjs", f"{P}/mission/static/talk-control.mjs", f"{P}/mission/static/talk-control.test.mjs", MI + "ui/talk_control.static.test.ts", LEARN],
  accept=ACC("mission"),
  steps=["Why: item V13Q, owner Cheng 16 Dec: \"Talk in v1.3.0\" (Talk in the add-on side panel). Design: " + SPT + " sections 1, 3, 5. The page's Talk logic (state words, speaking the reply, voice/status, start/stop/mute) sits inline in assist-panel.mjs (setVoiceUi, speakReply, startTalking, stopTalking, loadVoiceStatus; about L631-822 before v13h/v13i) and is tied to its DOM, so the add-on panel (card v13s) cannot reuse it without a second copy. This card moves it, behaviour unchanged.",
         "New aux/packages/mission/static/talk-control.mjs, no DOM: `createTalk({ createVoice, voiceOpts: { wsUrl, assetsBase, doc, win }, fetchStatus, submit, onUi, beforeStart, synth, Utterance })` returning `{ start, stop, toggle, mute, speakReply, loadStatus, close, talking }`. onUi gets `{ state, text, error, talking, muted }`. It holds the ONE label table (the words v13h/v13i put in, e.g. Starting voice..., Listening, Hearing you, Thinking, Speaking, Muted, red errors) and adds one: an error frame with code E_BUSY shows `Voice is busy: Talk is on in another Kheira window. Stop it there, then try again.` It passes `speechSynthesis: synth` to createVoice and speaks replies with that SAME synth object, so v13p's echo guard (it watches that object) sees what was spoken. `beforeStart` (optional, async, false = do not start) is for the panel's mic check. assist-panel.mjs keeps its buttons and DOM and calls createTalk; delete the moved code from it (no wrapper left behind).",
         "Tests first: pin today's page behaviour with the existing assist-panel and voice tests (all stay green, unchanged titles). New talk-control.test.mjs: each state maps to its word; E_BUSY shows the busy sentence in red; beforeStart false never calls createVoice; createVoice receives the same synth that speakReply uses (identity); with the real createVoice and the fake VAD/socket rig the voice tests already use (import it, do not copy): an echo transcript equal to the reply just spoken is NOT submitted, a real interruption sentence is (the K60 strings v13p's tests use). Run the static tests through the bridge MI ui/talk_control.static.test.ts (new). Quote `wc -l` of assist-panel.mjs before/after. Run on Ryzen only. " + TR("trail callers setVoiceUi", "trail callers createVoice", "trail skeleton aux/packages/mission/static/assist-panel.mjs"),
         TESTS1ST],
  test="mission tests: talk-control maps every state, shows E_BUSY, speaks with the synth it gave createVoice; page Talk unchanged",
  out="the add-on panel (v13r, v13s), voice.mjs itself, the echo guard logic (v13p), new states."),
 TNC(key="v13r", who="t3-claude", pts=3, wave=60, after=["v13e", "v13o", "v13p"],
  title="v1.3.0 panel Talk 2: voice socket allowed for the pinned add-on; add-on build bundles the browser voice files",
  owns=[AN + "minion_pages.ts", AN + "minion_pages.test.ts", f"{P}/browser-ext/scripts/build.mjs", f"{P}/browser-ext/src/build_voice.test.ts", f"{P}/browser-ext/static/manifest.json", "scripts/fetch-voice.sh", "scripts/fetch-voice.test.sh", "scripts/release.sh", "THIRD_PARTY_NOTICES.md", LEARN],
  accept=ACC("aux-node", "browser-ext").replace(" && echo accept-ok", " && bash scripts/fetch-voice.test.sh && echo accept-ok"),
  steps=["Why: item V13R, owner Cheng 16 Dec: \"Talk in v1.3.0\". Design: " + SPT + " sections 1, 6. PROVEN in code: the add-on origin is refused on /mission/api/voice (isBrowserExtAllowedPath admits only browser/* and assist), so the socket dies silently; voice.mjs loads the VAD bundle, worklet and ONNX runtime as scripts from assetsBase, which an MV3 add-on may only load from its own files.",
         "(1) minion_pages.ts: add exactly `/mission/api/voice` and `/mission/api/voice/status` to the add-on paths, behind v13e's pinned extension id (a foreign chrome-extension id stays refused); NOT /mission/api/voice/assets/* (the add-on bundles them). (2) fetch-voice.sh: optional TRELLIS_VOICE_GROUPS (comma list, first manifest column) so a build can fetch only group web; default unchanged. (3) build.mjs: share step also copies voice.mjs, voice-player.mjs, voice-echo.mjs, talk-control.mjs; copies the web voice files (bundle.min.js, its LICENSE.txt, vad.worklet.bundle.min.js, silero_vad_v5.onnx, ort-wasm-simd-threaded.mjs and .wasm; file list from the voice pins, not retyped) from TRELLIS_VOICE_DIR into voice/; when they are absent it still builds and writes no voice/ folder; an optional --out dir for the test. (4) manifest.json: content_security_policy extension_pages `script-src 'self' 'wasm-unsafe-eval'; object-src 'self'`; no new permission. (5) release.sh: fetch group web into a cache dir before the add-on build; die if the zip lacks voice/. (6) THIRD_PARTY_NOTICES.md: vad-web, Silero, onnxruntime-web also ship in the add-on zip.",
         "Tests first, each failing before: the paired add-on origin gets 101 on /mission/api/voice and 200 on voice/status; a foreign extension id is refused; the add-on origin on /mission/api/voice/assets/x is refused 403; own page origin unchanged. build_voice.test.ts: with a temp TRELLIS_VOICE_DIR of fixture files the built folder has voice/<each file> and the voice*.mjs copies with imports rewritten, the manifest has wasm-unsafe-eval; without the dir there is no voice/ folder. fetch-voice.test.sh: TRELLIS_VOICE_GROUPS=web fetches only the web fixture. " + TR("trail callers isBrowserExtAllowedPath", "trail callers voiceManifest", "trail skeleton aux/packages/browser-ext/scripts/build.mjs"),
         TESTS1ST],
  test="aux-node + browser-ext tests + fetch-voice.test.sh: pinned add-on may open the voice socket; the build bundles the voice files",
  out="the panel UI and mic permission (v13s), the overlord's own voice route (wire_voice.ts), the voice connection cap."),
 TNC(key="v13s", who="t3-claude", pts=4, wave=61, after=["v13q", "v13r", "v13n", "v13o"],
  title="v1.3.0 panel Talk 3: Talk in the add-on composer strip, honest states, Hermes mic-permission page, docs",
  owns=[f"{P}/browser-ext/src/sidepanel*.ts", f"{P}/browser-ext/static/sidepanel.html", f"{P}/browser-ext/static/sidepanel.css", f"{P}/browser-ext/static/mic-permission.html", f"{P}/browser-ext/src/mic_permission.ts", f"{P}/browser-ext/src/mic_permission.test.ts", "docs/voice.md", "THIRD_PARTY_NOTICES.md", LEARN],
  accept=ACC("browser-ext"),
  steps=["Why: item V13S, owner Cheng 16 Dec: \"Talk in v1.3.0\". The panel never had Talk (deferred in docs/v0112b-plan.md L93). Design: " + SPT + " sections 2, 4, 5; picture: harness docs/v1.3.0/mockups/04b-talk-states.png.",
         "(1) Talk pill in the v13o composer strip `[Steps chip] [state word | hint] ... [Mute while talking] [Talk] [Send]`, NOT in the 42 px header; state word in the hint slot, red errors wrap under it. (2) Use createTalk (import ../../mission/static/talk-control.mjs), never createVoice: wsUrl = nodeOrigin https->wss + /mission/api/voice, assetsBase = chrome.runtime.getURL(\"voice\"), fetchStatus = GET nodeOrigin/mission/api/voice/status, submit = sendAssistMessage, synth = the panel's speechSynthesis; a reply to a spoken prompt goes to talk.speakReply. Hide Talk (reason in tooltip) if status unavailable, no voice/ folder (`This add-on build has no voice files.`) or not connected. Stop on: Talk again, Learn view, New chat, pagehide or hidden, disconnect. (3) Mic permission, port of Hermes Browser Extension 0.4.2 (MIT, Jon Komet; sidepanel.js L8276-8399, request-permissions.js, clone path in the design; Reuse trailer, MIT lines in THIRD_PARTY_NOTICES.md): beforeStart reads navigator.permissions microphone; granted or unknown -> start; else open mic-permission.html (chrome.tabs.create, window.open fallback; button: getUserMedia once, stop; Open microphone settings), show amber `Allow the microphone in the tab that just opened.`, poll 500 ms up to 60 s, then start or red `The microphone is not allowed for the Kheira add-on. Click Talk to try again.` (4) docs/voice.md: a `Talk in the add-on side panel` section.",
         "Tests first, each failing before: Talk hidden when status unavailable or no voice files; click starts createTalk with the wss URL and bundled assetsBase and the panel's own synth; no createVoice import; Learn or hidden panel calls stop; permission prompt opens the page and the poll starts Talk on granted, time-out shows the red sentence (fake timers). Old sidepanel tests stay green. LAST, live: unpacked on Ryzen Edge, ask the orchestrator for Cheng's one Talk click; no mic stream after the grant -> stop and say so (no fallback build). " + TR("trail skeleton aux/packages/browser-ext/src/sidepanel.ts", "trail callers sendAssistMessage", "trail callers createTalk"),
         TESTS1ST],
  test="browser-ext tests: Talk in the composer strip uses the shared controller, the bundled voice files and the mic-permission page",
  out="the Hermes dictation-tab fallback, wake word, read-aloud button, the voice connection cap, the overlord page."),
 TNC(key="v13t", who="t3-agy", pts=2, wave=62, after=["v13o", "v13s"],
  title="v1.3.0 add-on panel: the Kheira pyramid picture as the background, centred on the pyramid",
  owns=[f"{P}/browser-ext/static/sidepanel.css", f"{P}/browser-ext/static/sidepanel.html", f"{P}/browser-ext/static/img/**", f"{P}/browser-ext/scripts/build.mjs", f"{P}/browser-ext/src/sidepanel_theme.test.ts", LEARN],
  accept=ACC("browser-ext"),
  steps=["Why: item V13T, owner Cheng 16 Dec verbatim: \"One more tweet for the UX on the browser extension. Use the background of Kheira centered on the pyramid\". Today the page backdrop is the pyramid picture aux/packages/mission/static/img/startup.jpg (1948 x 931, landscape) under a dark scrim (background.css: center/cover, scrim 0.40-0.56); the add-on side panel has only flat ember colours (sidepanel.css), no picture.",
         "Copy startup.jpg into the add-on (static/img/startup.jpg, via the existing build copy step, never a remote URL: MV3) and use it as the panel background like background.css does: `background: linear-gradient(scrim 0.45-0.56), url(img/startup.jpg) no-repeat fixed`, cover, but centred on the PYRAMID, not the picture middle. The pyramid sits at about x 65 percent, y 52 percent of the picture (apex about 59 percent, 21 percent), so use `background-position: 65% 52%` and `background-size: cover`, check in a 400 x 900 px panel that the apex and the body are in view (render it with the headless Chromium + add-on build used by K59/K48 and look at the picture; attach the screenshot path in the handoff). Keep every text and bubble readable: the scrim and the translucent surfaces of the accepted look (v13o) stay; contrast of body text against the background at least 4.5:1 (state the measured ratio). The picture must not shift while the chat scrolls (fixed). No change to behaviour.",
         "Tests first, each failing before: sidepanel.css names img/startup.jpg with position 65% 52% and a scrim; the file is in the built zip with its hash equal to the mission copy; no http url in the css. Run on Ryzen only. " + TR("trail skeleton aux/packages/browser-ext/static/sidepanel.css", "trail callers buildZip"),
         TESTS1ST],
  test="browser-ext tests: panel background is the bundled pyramid picture, positioned on the pyramid, text stays readable",
  out="the overlord and minion pages (they already have it), the picture itself, layout and fonts."),
 TNC(key="k16", who="t3-claude", pts=3, wave=18, after=["k10"],
  title="v1.2.0 K16 a chat turn that keeps failing or goes quiet must end with a plain message, not hang (owner report)",
  owns=[AR + "loop.ts", AR + "turn_stop.ts", AR + "turn_stop.test.ts", AR + "model_call.ts", AR + "loop.test.ts", AR + "model_call.test.ts", LEARN],
  accept=ACC("agent-runtime"),
  steps=["Why: item K16 (owner report, Cheng 14 Dec 22:28, effibit01 minion chat): 'the Kheira agent goes into a loop and gets stuck when it fails; waiting for the agent to come back'. Live evidence (read-only, 22:31): GET /mission/api/assist?screen=operate on effibit01 says working:true; the owner's last message 'Let try again. Go to Singapore and keep Singapore in view' (14:26:22Z) has NO answer; the step lines show the last activity at 14:27:09Z: a repeat of 'opened 127.0.0.1:42003' then 'looked at the open apps' answered 'failed: Not run: the same pane_list call with the same arguments is already in this reply' three times (agent-runtime/src/turn_stop.ts sameCallEarlier / duplicateCallReason), and then nothing for 4+ minutes while the page keeps saying the agent is working. "
         "Two holes: (a) a tool call the guard refuses (or that fails the same way) can be asked again and again with no limit that ends the turn and tells the owner; (b) when no step and no model output arrives for a long while, nothing ends the turn: working stays true until the owner presses Stop. (Not yet reproduced by a failing test: step 3 must reproduce both first.)",
         "Add two plain guards, small and in the places the runtime already stops turns (turn_stop.ts stopTurn / loop.ts / model_call.ts): (1) the same look-only call refused as a duplicate, or any tool call failing with the same error, 3 times in a row in one turn ends the turn with a plain closing message that says what was refused/failed and what the owner can do ('I could not read the open apps three times; nothing changed on the page. Tell me what to do next.'); (2) a turn with no step and no model output for the stall limit (120 s, one named constant) is cut: the model call is aborted, working clears, and the chat says plainly 'The agent stopped answering and was ended; your last message was not done. Send it again.' Neither guard may cut an exploring turn (those run by time) or a turn that is really waiting on the owner's approval or on a watch.",
         "Tests first, each failing before: three duplicate-refused calls in one turn end it with the plain line; three identical failures end it; a model call that never answers is ended at the stall limit (use a fake clock, no real waiting), working is false afterwards and the line is in the chat; an exploring turn and a turn waiting for approval are NOT cut. " + TR("trail grep 'sameCallEarlier' aux/packages", "trail callers stopTurn"),
         TESTS1ST],
  test="agent-runtime tests: repeated refused/failed calls and a silent model call each end the turn with a plain message; exploring and approval waits are not cut",
  out="when the chat agent fails over and over or goes quiet, it ends with a plain message instead of hanging."),
 TNC(key="k17", who="t3-claude", pts=2, wave=21, after=["k10"],
  title="v1.2.0 K17 the chat shows a live line of what the agent waits on and what keeps failing (owner request)",
  owns=[ST + "assist-panel.mjs", ST + "assist-status.mjs", ST + "assist-status.test.mjs", ST + "assist-panel.test.mjs", MI + "ui/assist_status.static.test.ts", LEARN],
  accept=ACC("mission"),
  steps=["Why: item K17 (owner request, Cheng 14 Dec, after the effibit01 chat hung with no sign of why): 'I do not have visibility on what happened; is there any way to show what the agent is waiting on, or that it keeps trying some tool calls and failing?' A VISIBILITY feature, not a fault fix. What exists today (checked live on effibit01, GET /mission/api/assist?screen=operate): the chat shows 'Thinking' while working, and with steps on a list of {at, kind: action|result, text, ok} lines, failures read like 'failed: Not run: the same pane_list call with the same arguments is already in this reply'. What is missing: what the agent waits on right now, for how long, and that the same thing keeps failing.",
         "Add ONE live status line under the chat (overlord page, minion page and the add-on side panel use the same assist-panel), visible whether steps are on or off, built ONLY from data the page already polls (working flag, the steps list with timestamps, the pending approvals, the watch state): 'Waiting for the model's reply, 1 min 40 s' (working, last step is a finished result or nothing recent); 'Running: read the open apps, 20 s' (an action without its result); 'Waiting for your approval' / 'Watching the page' when those are what is open; 'Tried to read the open apps 3 times, refused each time' when the last 3 results are the same failure (same tool words, ok false). It updates every second from the clock, clears when the turn ends, never invents a wait (idle chat shows nothing). Put the logic in one small module static/assist-status.mjs (pure function: steps, working, approvals, now -> line or empty) so it is tested without a browser. Do NOT change the agent runtime, its caps or the step events.",
         "Tests first, each failing before, using the REAL step shapes captured live (use these exact lines: {at, kind:'action', text:'looked at the open apps'}, {kind:'result', text:'failed: Not run: the same pane_list call with the same arguments is already i\u2026', ok:false}): working with no steps for 100 s -> 'Waiting for the model reply, 1 min 40 s'; an action with no result -> 'Running: ...'; 3 identical failed results -> the retry line with the count; pending approval -> approval line; idle -> empty; the panel mounts the line and the existing 'Thinking' keeps working. " + TR("trail grep 'liveSteps' aux/packages", "trail skeleton aux/packages/mission/static/assist-panel.mjs"),
         TESTS1ST],
  test="assist-status: the live line says what the agent waits on, for how long, and a repeated failure with its count; empty when idle",
  out="the chat shows a live line of what the agent is waiting on and when the same thing keeps failing."),
 TNC(key="k8", who="t3-claude", pts=2, wave=13, after=["m8b"],
  title="v1.2.0 K8 Take over on a tab of the owner's own browser: pause the agent and say so, not E_NOT_FOUND",
  owns=[AN + "browser_ext.ts", AN + "browser_ext.test.ts", MI + "browserext/service.ts", MI + "browserext/service.test.ts", MI + "browserext/holds.ts", MI + "browserext/holds.test.ts",
        "aux/packages/canvas/static/app.mjs", "aux/packages/canvas/static/app.test.mjs", MI + "ui/browserext_takeover.static.test.ts", LEARN],
  accept=ACC("mission", "aux-node"),
  steps=["Why: item K8 (owner report, Cheng 14 Dec). On the overlord he opened an app in a browser; Take over answered 'Lease take_over rejected: E_NOT_FOUND'. Cause (read in code, not yet reproduced): Take over / Hand back are "
         "pane leases and only Kheira's own panes have one: pane/src/controller/pane.ts applyLease answers E_NOT_FOUND for any pane id it does not own, and a tab attached through the add-on (ext- id, "
         "aux-node/src/browser_ext.ts, row lease fixed at state agent) is not one of them. With K7 (apps open in the real browser by default) this would hit almost every app, so it must work.",
         "Reproduce first with the fake add-on service: take_over on an ext- pane returns E_NOT_FOUND today (red test). Fix: for an add-on tab, take_over means the agent stops acting on that tab at once and waits "
         "(use holds.ts: the owner's hold, not a session; the owner keeps using his own browser tab as normal), the row shows lease human, hand_back (with the note) lets the agent continue and delivers the note. "
         "Pause/Resume likewise. If a canvas action cannot apply to a real tab, answer in plain words ('This is a tab of your own browser: use it directly; the agent is paused'), never an error code.",
         "Tests first, red before: take_over on an add-on tab -> ok, agent action on it is refused while held, hand_back with note -> agent continues and sees the note; unknown pane id still E_NOT_FOUND. "
         + TR("trail grep 'applyLease' aux/packages", "trail callers yieldLease"),
         TESTS1ST],
  test="browserext_takeover.static.test.ts + browser_ext tests: take over / hand back work on an add-on tab",
  out="Take over on an app open in the owner's own browser pauses the agent; Hand back resumes it."),
 TNC(key="n30", who="t3-agy", pts=3, wave=7, after=["t4", "n15"],
  title="v1.2.0 N30 mission pages: one page-kit (DOM builder, CSS loader, navigate) instead of ~37 private copies",
  owns=[MS + "page-kit.mjs", MS + "page-kit.test.mjs", MI + "ui/page_kit.static.test.ts", MS + "audit-tab.mjs", MS + "chat-cards.mjs",
        MS + "chat.mjs", MS + "floating.mjs", MS + "kanban.mjs", MS + "learn.mjs", MS + "memory.mjs", MS + "minion-operate.mjs",
        MS + "mission-setup.mjs", MS + "mode.mjs", MS + "open-app.mjs", MS + "rules-tab.mjs", MS + "setup.mjs", MS + "stage-bar.mjs",
        MS + "stop.mjs", MS + "tabs-*.mjs", MS + "team.mjs", MS + "terminal.mjs", MS + "assist-panel.mjs", MS + "loading.mjs",
        MS + "startup.mjs", MS + "join.mjs", MS + "welcome.mjs", AN + "minion_pages.ts", LEARN],
  accept=ACC("mission", "aux-node"),
  steps=["Why: item N30. A DOM builder el/node/makeEl(doc, tag, cls, text) is defined in 19 page modules, ensureCss/"
         "ensureStylesheet in 11, defaultNavigate in 7 (chat-cards.mjs already exports node; assist-panel.mjs:17 already has the "
         "parameterised ensureCss(doc, file, attr)).",
         "static/page-kit.mjs exports node, ensureCss(doc, file, attr?) and navigate; every copy goes. Do NOT merge the fetch/error "
         "helpers (they throw different error shapes the pages show; v1.3). Add page-kit.mjs to the minion page file list in "
         "aux-node minion_pages.ts (a file missing there is a 404 on the minion page).", TESTS1ST],
  test="page-kit.test.mjs (bridged): node and ensureCss behave as the old copies (same element, one link per file); all mission "
       "static tests green; the minion_pages import-walk test (n14) green",
  out="apiJson/readJsonSafe error shapes; page events contract (v1.3)."),
 # ------------------------------------------------------------------ wave 8
 TNC(key="n21", who="t3-agy", pts=2, wave=8, after=["n20", "n23"], auto=True,
  title="v1.2.0 N21 mission: one coerce/text util (str, norm, clip, num, words, originOf) named by what it returns",
  owns=[MI + "util/coerce.ts", MI + "util/text.ts", MI + "util/util.test.ts", MI + "assist/*.ts", MI + "browserext/*.ts",
        MI + "canvasstate/state.ts", MI + "chat/task_context.ts", MI + "fast/router.ts", MI + "learn/*.ts", MI + "ops/machines.ts",
        MI + "plan/*.ts", MI + "rules/api.ts", MI + "runner/*.ts", MI + "store/projection.ts", MI + "team/team.ts",
        MI + "terminal/toolfeed.ts", MI + "traces/*.ts", MI + "trust/*.ts", MI + "web/context_meter.ts", LEARN],
  accept=ACC("mission"),
  steps=["Why: item N21. 47 mission files define their own str (20 copies, at least 6 meanings: '' vs undefined, trim or not, "
         "clip or not), norm (15; 8 identical), clip (7), num (7), words (7), originOf (5, returning string, null or undefined). " +
         TR("trail grep 'const str =' aux/packages/mission/src"),
         "util/coerce.ts (optStr, strOr, optNum, strList, asRecord) and util/text.ts (clip, normSpace, words, originOf): one name "
         "per meaning. Replace each copy with the helper of the SAME meaning (read each body); a copy with a meaning no helper has "
         "stays and is listed.", TESTS1ST],
  test="util.test.ts: each helper on '', spaces, numbers, null, undefined, objects; mission suite green",
  out="aux-node and other packages' copies."),
 TNC(key="n31", who="t3-claude", pts=4, wave=8, after=["n30"],
  title="v1.2.0 N31 the two Operation pages share parts: browser connect, update banner, mission list, canvas sources, CSS",
  owns=[MS + "operate.mjs", MS + "minion-operate.mjs", MS + "browser-connect.mjs", MS + "mission-list.mjs",
        MS + "canvas-source-list.mjs", MS + "operate.css", MS + "minion-operate.css", MS + "operate-shell.css", MS + "operate.html",
        MS + "minion-operate.html", MS + "operate-parts.test.mjs", MI + "ui/operate_parts.static.test.ts", AN + "minion_pages.ts", LEARN],
  accept=ACC("mission", "aux-node"),
  steps=["Why: item N31. minion-operate.mjs says it reuses operate.mjs but re-types it: the browser-connect dialog (operate "
         "~1309-1398 vs minion ~1567-1700, error handling already drifted), renderExtUpdateBanner (minion ~1580 re-implements "
         "ext-update.mjs:60), the mission list keyboard nav (~2150-2260 vs ~797-830), the needs-you chip, the canvas source list "
         "DOM (~1845-1920 vs ~1158-1200); 96 of 196 selectors in operate.css appear verbatim in minion-operate.css.",
         "browser-connect.mjs, mission-list.mjs, canvas-source-list.mjs and operate-shell.css, imported by both pages; minion uses "
         "ext-update.mjs renderExtUpdateBanner. Where the copies behave differently today (e.g. browser error text), keep each "
         "page's behaviour via a parameter and list it. New files go into the minion page list in minion_pages.ts.", TESTS1ST],
  test="operate-parts.test.mjs (bridged): each part on both pages' DOM gives today's output; operate and minion-operate tests "
       "green; the minion_pages import-walk test green; wc -l of both pages and both CSS files before/after",
  out="mountOperate controllers (n32)."),
 TNC(key="n34", who="t3-agy", pts=2, wave=8, after=["n30"],
  title="v1.2.0 N34 chat panel: voice picking lives in voice.mjs only; one listbox key handler; recipient parse as a function",
  owns=[MS + "assist-panel.mjs", MS + "voice.mjs", MS + "assist-panel-parts.test.mjs", MI + "ui/assist_panel_parts.static.test.ts",
        LEARN],
  accept=ACC("mission"),
  steps=["Why: item N34. pickBrowserVoice is duplicated in assist-panel.mjs:47 and voice.mjs:60 (detectReplyLang ~ detectLang); "
         "the ArrowUp/Down/Enter/Tab/Escape block is pasted twice in assist-panel.mjs (~1661-1703, slash list and mention list); "
         "submitPrompt's routing (command, @agent, @machine regex, picker target, task fallback; machineByHandle with 4 match rules "
         "~1481) is inline; the failure cleanup is pasted twice (~1581-1586, ~1644-1649).",
         "assist-panel imports voice picking from voice.mjs; one listboxKeys(list, {onPick, onClose}); resolveRecipient(text, "
         "talk) -> {kind, to, text} as an exported pure function; one fail() for the cleanup.", TESTS1ST],
  test="assist-panel-parts.test.mjs (bridged): resolveRecipient table (command, @agent, @machine by each of the 4 rules, picker, "
       "fallback) equals today's routing; listbox keys; assist-panel tests green",
  out="the chat turn queue object (v1.3)."),
 TNC(key="n40", who="t3-agy", pts=3, wave=8, after=["t2", "t3", "n15"], auto=True,
  title="v1.2.0 N40 aux-node tests: one copy of each fake (core socket, core, ext) in testutil.ts; source-text asserts go",
  owns=[AN + "testutil.ts", AN + "spend.test.ts", AN + "wire_learn*.test.ts", AN + "fleet_resubscribe.test.ts",
        AN + "r136_tab_joins_step.test.ts", AN + "r180_one_session_per_tab.test.ts", AN + "api.test.ts", AN + "main_wiring.test.ts",
        AN + "missions*.test.ts", AN + "panes.test.ts", AN + "wire_trust_minion.test.ts", AN + "kheira_names.test.ts",
        AN + "tail_wiring.test.ts", AN + "fast_act.test.ts", LEARN],
  accept=ACC("aux-node"),
  steps=["Why: item N40. fakeCoreSocket / fakeCore / fakeExt are defined locally in 14 test files although testutil.ts "
         "startFakeCore exists; 6 tests assert the source TEXT of main.ts / wire_services.ts (panes.test.ts ~1222, "
         "wire_trust_minion.test.ts ~130, missions_watch_pictures.test.ts ~72, kheira_names.test.ts, tail_wiring.test.ts ~148, "
         "fast_act.test.ts ~249), so any refactor breaks them.",
         "Move the fakes into testutil.ts and import them. Replace each source-text assert with a behaviour assert on the wired "
         "object when one exists; if the behaviour is already covered elsewhere, delete the assert and name the covering test.",
         TESTS1ST],
  test="aux-node suite: same sorted test-title list before/after (paste the diff, must be empty) and same pass count",
  out="real-time sleeps in tests (v1.3)."),
 # ------------------------------------------------------------------ wave 9-10
 TNC(key="n32", who="t3-claude", pts=5, wave=9, after=["n31"],
  title="v1.2.0 N32 Operation page: mountOperate (~2,460-line closure) -> controllers + one pane index; operate.mjs < 1,000",
  owns=[MS + "operate.mjs", MS + "operate-panes.mjs", MS + "operate-startbar.mjs", MS + "operate-drawer.mjs",
        MS + "operate-reset.mjs", MS + "operate-split.test.mjs", MI + "ui/operate_split.static.test.ts", LEARN],
  accept=ACC("mission"),
  steps=["Why: item N32. mountOperate (operate.mjs ~542-3000) has ~75 inner functions; four parallel pane lists (state.panes, "
         "ownerPanes, agentPanes, minionPanes) are merged and deduped by paneOptionKey in 3+ loops inside renderPanePickers "
         "(~1744-2033); operate.mjs:139-148 patches HTMLCollection.prototype.some at import; ~20 `typeof x === 'function'` guards "
         "exist only so tests can pass partial fakes.",
         "One PaneIndex (keyed map with origin tag: byKey, forMission, grouped) built once per refresh; controllers in the pattern "
         "stop.mjs/restart.mjs use (createXController({doc, api, state})): panes/canvas sources, start bar, drawer tabs, reset "
         "dialog. Fix the children.some() callers with [...children].some and drop the prototype patch. Resolve deps once with real "
         "no-op defaults; drop the guards on deps mount always provides.", TESTS1ST],
  test="operate-split.test.mjs (bridged): PaneIndex dedupe equals today's picker list on the operate test fixtures; all operate "
       "tests green; wc -l operate.mjs < 1000",
  out="sample mode branches (owner decision); page events contract (v1.3)."),
 TNC(key="n41", who="t3-agy", pts=3, wave=10, after=["t4"], auto=True,
  title="v1.2.0 N41 mission page tests: one test kit (fake fetch, host, storage, waitFor, DOM) instead of 16-way copies",
  owns=[MS + "test-kit.mjs", MS + "*.test.mjs", MI + "ui/test_kit.static.test.ts", LEARN],
  accept=ACC("mission"),
  steps=["Why: item N41. In the static tests (after t4's merges): makeFakeFetch is copied in 16 files, makeHost 14, "
         "makeMemoryStorage 11, waitFor 11, makeOperateDom 10, flushMicrotasks 7; 46 test files read page source text, many "
         "asserting regexes over JS/CSS instead of behaviour.",
         "static/test-kit.mjs exports the fakes; the tests import it. Keep the real policy checks over source (no innerHTML sinks, "
         "CSS uses tokens) in ONE lint-style test; a source-regex assert whose behaviour another test covers is deleted (name the "
         "covering test).", TESTS1ST],
  test="mission suite: same sorted test-title list before/after (empty diff), same pass count",
  out="product page code."),
 # ------------------------------------------------------------------ wave 11: comment sweeps (last: they touch every file)
 TNC(key="n50", who="t3-agy", pts=3, wave=11, after=[], auto=True,
  title="v1.2.0 N50 comment sweep mission/src: card ids and change history out, the why stays",
  owns=[MI + "**", LEARN], accept=ACC("mission"),
  steps=["Why: item N50. ~1,900 comment lines in mission/src name cards or versions (R205-A, D108g, 'Review t99bb8177', "
         "'v1.0.12 review') instead of stating the invariant.", SWEEP],
  test="mission suite green; the comment-only diff check prints nothing", out="code changes of any kind."),
 TNC(key="n51", who="t3-agy", pts=2, wave=11, after=[], auto=True,
  title="v1.2.0 N51 comment sweep mission/static (pages and CSS): card ids and change history out, the why stays",
  owns=[MS + "**", LEARN], accept=ACC("mission"),
  steps=["Why: item N51. ~600 tagged comment lines in mission/static pages and CSS (operate.mjs 97, assist-panel.mjs 52, "
         "talk-to.mjs 38, operate.css 24, minion-operate.css 25, ...).", SWEEP],
  test="mission suite green; the comment-only diff check prints nothing", out="code changes of any kind."),
 TNC(key="n52", who="t3-agy", pts=2, wave=11, after=[], auto=True,
  title="v1.2.0 N52 comment sweep aux-node: card ids and change history out, the why stays",
  owns=[AN + "**", LEARN], accept=ACC("aux-node"),
  steps=["Why: item N52. ~920 tagged comment lines in aux-node/src product files (wire_learn.ts ~220, missions.ts ~140).", SWEEP],
  test="aux-node suite green; the comment-only diff check prints nothing", out="code changes of any kind."),
 TNC(key="n53", who="t3-agy", pts=3, wave=11, after=[], auto=True,
  title="v1.2.0 N53 comment sweep agent-runtime, pane, browser-ext, tools, skills, memory, fleet, aux-sdk, canvas",
  owns=[f"{P}/{d}/**" for d in ("agent-runtime", "pane", "browser-ext", "tools", "skills", "memory", "fleet", "aux-sdk", "canvas")] + [LEARN],
  accept=ACC("agent-runtime", "pane", "browser-ext", "tools", "skills", "memory", "fleet", "aux-sdk", "canvas"),
  steps=["Why: item N53. ~900 tagged comment lines (agent-runtime 256, browser-ext 128, pane 127, tools 108, skills 98, memory "
         "78, fleet 48, canvas 30, aux-sdk 28); loop.ts opens with 12 lines of story.", SWEEP],
  test="the nine suites green; the comment-only diff check prints nothing", out="code changes of any kind."),
 TNC(key="n3", who="t3-agy", pts=2, wave=11, after=[], auto=True,
  title="v1.2.0 N3 Go hygiene: one spelling per error code (E_*), card ids out of core comments",
  owns=["core/**", LEARN], accept=ACC(go=True),
  steps=["Why: item N3. errs.go:32-52 adds CamelCase aliases for every code; product code uses both (EBadRequest 201 vs "
         "E_BAD_REQUEST 106, EInternal 148 vs E_INTERNAL 80, EUnavailable 108 vs E_UNAVAILABLE 48), often in one file. Keep E_* "
         "(the same text as the wire code, greppable from TypeScript): `gofmt -r 'errs.EBadRequest -> errs.E_BAD_REQUEST' -w` per "
         "alias (inside package errs without the prefix), then delete the alias block; " + GOV + ".",
         "Go comments: " + SWEEP],
  test="go vet linux+windows (also " + GOV + ") and all core tests green; `git grep -nE 'errs\\.E[A-Z][a-z]' core` finds nothing",
  out="any other code change."),
]


TESTDOC = D + "research/v1.2/04-testing.md"


def TTC(**c):
    """Testing cards (R209). Same body rules as the rest; the numbers they must beat are in 04-testing.md."""
    c.setdefault("brief", (
        "Kheira v1.2.0 lighter, systematic testing (Cheng 12 Dec R209: 'It spike the load in Ryzen which is already a powerful "
        "machine. Also there should be amore systematic testing, not everything need to go through a full tests every time'). "
        "Measured today on Ryzen: one full suite 446 s at 100 % of all 24 cores and 6.3 GB peak RAM; the fixed pack/scp/unpack/"
        "install step is 56 s of it; go (151 s) + aux-node (81 s) + mission (70 s) are 80 % of the rest. Find code with Trail first. "
        "Tests first. No product behaviour change. No deploy."))
    return c


CARDS += [
 # ------------------------------------------------------------------ waves 12-15: R209 lighter, systematic testing
 TTC(key="t7", who="t3-claude", pts=4, wave=12, after=[],
  title="v1.2.0 T7 test runner into the repo + per-package seconds and peak CPU/RAM on one testrun line",
  owns=["scripts/ryzen-test.sh", "scripts/ryzen_test_lib.py", "scripts/test_ryzen_test_lib.py",
        "scripts/test_load_sampler.ps1", "docs/test-runner.md", LEARN],
  accept="python3 -I scripts/test_ryzen_test_lib.py && bash scripts/ryzen-test.sh . skills && echo accept-ok",
  steps=["Why: R209. The runner that decides how every card is accepted lives outside this repo "
         "(/home/ngom/trellis-demo/ryzen-test.sh) and records nothing, so the per-package cost of a run had to be rebuilt by hand "
         "this morning (" + TESTDOC + " sections 1-2): full suite 446 s, go 151 s, aux-node 81 s, mission 70 s, fixed overhead 56 s, "
         "host CPU 100 % of 24 cores, 6.3 GB peak RAM. " + TR("trail ask 'ryzen test runner package loop'",
         "trail ask 'codebase_size.py cli argparse'"),
         "Copy the runner into this repo as scripts/ryzen-test.sh unchanged in behaviour (same package loop, same stallguard, same "
         "log lines) and move the pure parts into scripts/ryzen_test_lib.py (no I/O in it): parse_args, the ordered plan "
         "(prep, packages, teardown), parse_live (output lines -> per-package start, end, pass, fail), overhead_seconds, "
         "format_testrun. The shell script keeps the ssh, tar, scp and loop code and calls the library for the plan and the summary.",
         "Measure: a 1 s host sampler (scripts/test_load_sampler.ps1, the same one used for " + TESTDOC + ", launched once per run "
         "and stopped after it) gives peak CPU % and minimum free MB; the runner writes ONE 'testrun' line to "
         "/home/ngom/trellis-demo/ryzen-tests-live.log next to the run's other lines: sha, total_s, overhead_s, tests_s, "
         "peak_cpu, min_free_mb, and per package name:seconds. No behaviour change to any test.",
         "The harness copy /home/ngom/trellis-demo/ryzen-test.sh becomes a 3-line wrapper (exec this repo's script with the same "
         "arguments) so the old command keeps working for every card; that file is outside this repo, so print the exact wrapper "
         "in the handoff and run it once to prove it reaches the new script. " + TESTS1ST],
  test="scripts/test_ryzen_test_lib.py: parse_live on the captured output of run c1d2e4cd88 (fixture kept under scripts/fixtures/) "
       "returns the 12 package rows with go 151 s and aux-node 81 s (+-3 s), overhead_seconds is 56 s, and the testrun line it "
       "formats parses back to the same numbers; a package with no summary line is an error, never 0 s",
  out="what any test asserts; the tier map (t8), the warm tree (t10), concurrency caps (t9)."),
 TTC(key="t10", who="t3-claude", pts=4, wave=13, after=["t7"],
  title="v1.2.0 T10 test runner: warm tree, changed files only, no pnpm install when the lockfile is unchanged",
  owns=["scripts/ryzen-test.sh", "scripts/ryzen_test_lib.py", "scripts/test_ryzen_test_lib.py", LEARN],
  accept="python3 -I scripts/test_ryzen_test_lib.py && bash scripts/ryzen-test.sh . skills && "
         "bash scripts/ryzen-test.sh . skills && echo accept-ok",
  steps=["Why: R209. Every run pays 56 s and a ~54 MB transfer before the first test, even when it runs one 10-second package "
         "(" + TESTDOC + " section 1, item E2): git archive of the whole tree, gzip, scp, untar, pnpm install. " +
         TR("trail ask 'ryzen test runner prep scp tar'"),
         "Keep one warm tree per branch on Ryzen: ~/kheira-ci/warm/<branch>/ with a .sent-commit file. When .sent-commit exists and "
         "is an ancestor of the commit under test, send only `git diff --name-only <sent>..HEAD` plus the deleted paths "
         "(git diff --diff-filter=D) as one tar over the same ssh channel, untar over the warm tree, and write the new commit. Send "
         "the full archive only when there is no warm tree or the branch diverged (force-push, rebase).",
         "Skip pnpm install when `git diff --name-only <sent>..HEAD -- aux/pnpm-lock.yaml aux/vendor` is empty (the store is already "
         "resolved for that lockfile); otherwise run it as today. Never rm -rf the warm tree at the end. A run must be "
         "byte-identical to a full unpack: after the changed-files path, `git -C <warm> status --porcelain` plus the tar list is "
         "empty, and print that.",
         "Measure: the testrun line's overhead_s (and the bytes sent, add sent_kb) on three consecutive runs: the first full, the "
         "next two warm. Target <= 10 s overhead. " + TESTS1ST],
  test="scripts/test_ryzen_test_lib.py: warm_plan(sent, head, changed_files, deleted_files) returns send=changed+deleted and "
       "full=False when sent is an ancestor, full=True when sent is not an ancestor or missing; install_needed() is False for a diff "
       "that touches no lockfile and vendor, True for anything else",
  out="the tier map (t8); concurrency (t9); the package loop itself."),
 TTC(key="t8", who="t3-agy", pts=3, wave=13, after=["t7"],
  title="v1.2.0 T8 affected set: a card's accept and the merge check run owned + dependent packages only",
  owns=["scripts/test_tiers.py", "scripts/test_tiers.json", "scripts/test_test_tiers.py", "docs/test-tiers.md", LEARN],
  accept="python3 -I scripts/test_test_tiers.py && /home/ngom/.local/bin/kheira-accept --filter @trellis/tools test && echo accept-ok",
  steps=["Why: R209. The merge check runs a fixed 10-package set whatever the merged cards touched (341 s measured, " + TESTDOC +
         " section 1), and a card's accept is a hand-written list of packages, so cards drift. " + TR("trail ask 'kheira-accept filter'"),
         "scripts/test_tiers.json is data reviewed like code: for every workspace package its source dirs and its direct dependencies, "
         "plus the core lane (core/**) and the shared lane (aux/contracts/**, fixtures both sides read). Build it from "
         "`pnpm -r ls --depth -1 --json` plus each package.json dependencies, by hand, and let the test below keep it honest. It must "
         "cover ALL 15 packages: today's release list runs 11 and never runs cli, context, scheduler or checkpoints (24 test files, " +
         TESTDOC + " item E7).",
         "scripts/test_tiers.py (standard library only): affected(paths) -> the packages whose dirs contain a path, plus their "
         "reverse dependencies transitively; an unknown path returns EVERY package (fail safe, never a silent skip); --changed-from "
         "<sha> uses git diff to build the path list; --check compares the map with the real package.json files and exits 2 on a "
         "dependency that is not in the map. Print the kheira-accept arguments, one per line.",
         "Wiring: kheira-accept gains --affected (a 3-line hunk that runs the helper from the worktree; that file is outside this "
         "repo, so the handoff prints the hunk and the orchestrator applies it), and the merge check changes its fixed package list "
         "to `$(python3 scripts/test_tiers.py --changed-from <merge-base>)`. A card body keeps naming the packages it owns; --affected "
         "adds the dependents on top.",
         "Measure: the same merge run twice on one commit, all packages vs affected (" + TESTDOC + " section 4): same pass/fail, the "
         "testrun line shows the smaller set and the seconds saved; put both lines in the handoff. " + TESTS1ST],
  test="scripts/test_test_tiers.py: an aux-node-only change maps to aux-node + its dependents and never to mission or go; an aux-sdk "
       "change maps to every package that depends on it; an unknown path maps to all packages; a package.json dependency missing "
       "from the map makes --check exit 2",
  out="the runner's package loop (t7/t10/t9/t11); any product file."),
 TTC(key="t9", who="t3-agy", pts=3, wave=14, after=["t10"],
  title="v1.2.0 T9 load cap on Ryzen: 4-way test concurrency, go test -p 4, one run at a time, wait for idle",
  owns=["scripts/ryzen-test.sh", "scripts/ryzen_test_lib.py", "scripts/test_ryzen_test_lib.py", LEARN],
  accept="python3 -I scripts/test_ryzen_test_lib.py && bash scripts/ryzen-test.sh . skills && echo accept-ok",
  steps=["Why: R209. One run takes all 24 cores (peak 100 %, mean 78 %) and 6.3 GB, so the box is unusable for anything else while "
         "it runs, and the log shows two runs overlapping on 12 Dec 01:16-01:30 (" + TESTDOC + " section 2, item E3). " +
         TR("trail ask 'ryzen test runner pnpm test node --test concurrency'"),
         "Cap: node --test --test-concurrency=4 (Node 26 flag; per package via the PNPM script, use NODE_OPTIONS where the package "
         "script cannot take it), go test -p 4, and `nice -n 10` on the whole remote command. One run at a time: flock on "
         "~/kheira-ci/.testrun.lock held for the whole run; a second caller waits and says so on the live log instead of running.",
         "Wait for idle: before starting, read the host load (the sampler's first sample or Get-CimInstance LoadPercentage) and sleep "
         "in 30 s steps until it is under 25 % for two samples, at most 10 min, then run anyway and say so. Never block a card "
         "forever.",
         "Measure: the testrun line gains peak_cpu and min_free_mb (already there after t7); target peak_cpu <= 50 %, min_free within "
         "3 GB of idle, and one extra run started during a run waits. A slower total (446 s -> ~600 s) is the point: the box stays "
         "usable. " + TESTS1ST],
  test="scripts/test_ryzen_test_lib.py: cap_args() puts --test-concurrency=4 and -p 4 into the commands; the lock is taken before "
       "the first package and released after teardown (fake lock file); idle_wait() returns after the first two samples under the "
       "threshold and gives up after the deadline instead of blocking",
  out="the package list; the tier map (t8); the go step's content (t11)."),
 TTC(key="t11", who="t3-claude", pts=3, wave=15, after=["t9"],
  title="v1.2.0 T11 go step split: gofmt + vet linux always, windows vet and go test only when core changed",
  owns=["scripts/ryzen-test.sh", "scripts/ryzen_test_lib.py", "scripts/test_ryzen_test_lib.py", LEARN],
  accept=ACC(go=True, py="scripts/test_ryzen_test_lib.py"),
  steps=["Why: R209. The go step is 151 s of the 446 s run (34 %) and runs gofmt on the whole tree, vet for linux AND windows, and "
         "the whole core test suite, for every card, including a card that only touched an aux package (" + TESTDOC + " section 1, "
         "item E4). " + TR("trail ask 'go vet GOOS windows tags go-tags.sh'", "trail ask 'codebase_size.py core gofmt'"),
         "Split into two steps the runner can choose from: `go-fast` = gofmt on the changed files only (git diff --name-only ../core) "
         "plus `go vet -tags \"$(bash scripts/go-tags.sh)\" ./...` on linux (~20 s), and `go` = today's full step. The runner picks "
         "`go` when the changed paths touch core/** or scripts/go-tags.sh, `go-fast` for an aux-only or docs-only change, and always "
         "`go` in the release gate (all packages requested).",
         "Keep the `go` name meaning the full step so every existing card and the release gate behave exactly as today; the new name "
         "is the fast one. The build tags stay from scripts/go-tags.sh (never hard-code ts_omit_peerapiserver).",
         "Measure: the testrun line's per-package seconds for a card that touches only aux/ (go-fast ~20 s) vs one that touches core/ "
         "(full ~151 s); paste both lines. " + TESTS1ST],
  test="scripts/test_ryzen_test_lib.py: go_step(changed_paths) returns 'go' for core/**, 'go-fast' for aux-only and for docs-only, "
       "and 'go' when the caller asked for all packages; go-fast's command list has no GOOS=windows and no go test",
  out="core code; scripts/go-tags.sh itself; the package loop."),
]


def _autolink():
    """n-cards: an earlier-wave card that owns a file this card owns must be merged first. auto=True cards get every such card
    in `after` (sweeps); other n-cards get a link only when no listed `after` already reaches it. Same-wave overlaps stay an
    error (check())."""
    keys = [x["key"] for x in CARDS]
    for c in CARDS:
        if not c.get("tn"):
            continue
        for o in CARDS:
            if o is c or o["wave"] >= c["wave"] or o["key"] in c["after"]:
                continue
            if not any(x != LEARN and y != LEARN and _overlap(x, y) for x in c["owns"] for y in o["owns"]):
                continue
            by = {k["key"]: k for k in CARDS}
            reached = set(c["after"]).union(*[ancestors(by, a) for a in c["after"]]) if c["after"] else set()
            if c.get("auto") or o["key"] not in reached:
                c["after"].append(o["key"])
        c["after"].sort(key=keys.index)

UI_KEYS = {"n30", "n31", "n32", "n34", "n41", "n51", "b2", "k3", "k4", "k5", "k7", "k9", "k11", "k14", "k15", "k17", "k18", "k19", "k20", "k21", "v13a", "v13d", "v13h", "v13i", "v13j", "v13l", "v13m", "v13o", "v13p", "v13q"}  # n-cards that own mission/static page files (behaviour unchanged)
BRIDGED = {AR + "background/runtime.test.ts"}  # nested test that runs through a flat bridge (agent-runtime/src/*.test.ts import it)

TAIL7 = ("Do NOT connect to effibit01. Ryzen: only through /home/ngom/trellis-demo/ryzen-test.sh (tests) unless a step says more; never "
         "Kheira's own install there (the orchestrator measures the install with the read-only probe after the release). MINION SIDE: "
         "Ryzen runs the overlord AND its own local minion (node n-local, fleet.ts selfRunner); every fix must work on both paths. "
         "TESTS ON RYZEN ONLY (owner rule): never run node --test / pnpm test / go test on this Linux box, not in a subagent either; "
         "commit, then /home/ngom/trellis-demo/ryzen-test.sh <worktree> <packages> (\\\"go\\\" for core).\\n"
         "Commit after each step.")
BRIEF = ("Kheira v1.2.0 (Cheng 11 Dec R206 'reduce the overall memory requirement', R207 'house keep the codebase ... Track the "
         "size'). Find code with Trail first (trail ask / callers / skeleton, as shell commands). Tests first. Add a Trail learning. "
         "No deploy.")
NEW = {"mem_meter.go", "mem_meter_test.go", "idem_stats_test.go", "mem_meter.ts", "mem_meter.test.ts", "limits_test.go",
       "frontdoor_timeouts_test.go", "session_lru.test.ts", "nodeexe_linux.go", "nodeexe_windows.go", "deps_test.go",
       "static_unbridged.static.test.ts", "idem_mem_test.go", "memlimit.go", "memlimit_test.go", "service_mem_test.go",
       "ops_mem_test.go", "agents.test.ts", "codebase_size_budget.json", "test_codebase_size.py",
       "ryzen-test.sh", "ryzen_test_lib.py", "test_ryzen_test_lib.py", "test_load_sampler.ps1", "test-runner.md",
       "test_tiers.py", "test_tiers.json", "test_test_tiers.py", "test-tiers.md"}
MAX_BODY = 6500


def tier(c):
    """Cheng 10 Dec (conserve tokens): complex -> t3-claude Opus 5.5 high; normal -> t3-claude Sonnet 5.5 high or
    t3-agy Gemini 4 Hydrogen high; simple -> t3-agy Gemini 4 Hydrogen medium. Factory reads `tier:` (t3_runner)."""
    return c.get("tier") or ("complex" if c["pts"] >= 5 else "normal" if c["pts"] >= 3 else "simple")


def body(c):
    head = [f"repo: {REPO}", "owns: " + ", ".join(c["owns"]), "accept: " + c["accept"], "tier: " + tier(c)]
    steps = "\n".join(f"{i}. {s}" for i, s in enumerate(c["steps"], 1))
    after = ("This card starts after: " + ", ".join(c["after"]) + " (merged first; build on main as it is then).\n\n" if c["after"] else "")
    return ("\n".join(head) + "\n\n" + c.get("brief", BRIEF) + "\n\n" + c["title"] + "\n\n" + after + c.get("common", COMMON) +
            "\n\nSteps, in order:\n" + steps +
            "\n\nTest to write first: " + c["test"] + "\n\nOut of scope: " + c["out"] + "\n\n" + TAIL7 + "\n")


def _overlap(a, b):
    if a == b:
        return True
    for x, y in ((a, b), (b, a)):
        if x.endswith("/**") and (y.startswith(x[:-2]) or y == x[:-3]):
            return True
        if fnmatch.fnmatch(y, x) and "*" in x:
            return True
    return False


def ancestors(by, k, acc=None):
    acc = set() if acc is None else acc
    for a in by[k]["after"]:
        if a not in acc:
            acc.add(a); ancestors(by, a, acc)
    return acc


# Lanes of cards already launched (worktree exists) stay as they are. Snapshot 12 Dec at resume.
LAUNCHED = {'h1': 't3-agy', 'h2': 't3-agy', 'h3': 't3-agy', 'h4': 't3-agy', 'h5': 't3-agy', 'h7': 't3-agy', 'h8': 't3-agy', 'm0a': 't3-claude', 'm0b': 't3-agy', 'm1': 't3-claude', 'm10': 't3-claude', 'm2': 't3-agy', 'm3': 't3-claude', 'm4': 't3-agy', 'm5a': 't3-claude', 'm5b': 't3-agy', 'm6': 't3-claude', 'm7': 't3-claude', 'm9': 't3-agy', 'n1': 't3-agy', 'n10': 't3-agy', 'n11': 't3-claude', 'n14': 't3-agy', 'n3': 't3-agy', 'n33': 't3-agy', 'n4': 't3-claude', 'n50': 't3-agy', 'n51': 't3-agy', 'n52': 't3-agy', 'n53': 't3-agy', 'n8': 't3-agy', 't1': 't3-claude', 't10': 't3-claude', 't2': 't3-agy', 't4': 't3-agy', 't5a': 't3-agy', 't6': 't3-claude', 't7': 't3-claude', 't8': 't3-agy', 't9': 't3-agy'}


def lanes():
    """Cheng 10 Dec tiers + 12 Dec resume: complex -> t3-claude (Opus 5.5 high); simple -> t3-agy; normal -> 70% t3-claude
    (Sonnet 5.5 high), 30% t3-agy ("For the normal tasks use 70/30 rules with claude doing 70%"). Launched cards keep their lane;
    the normal cards still to build go agy at positions 2, 5, 8 of every 10 (by wave, key), the rest claude."""
    i = 0
    for c in sorted(CARDS, key=lambda c: (c["wave"], c["key"])):
        if c["key"] in LAUNCHED:
            c["who"] = LAUNCHED[c["key"]]
        elif tier(c) == "simple":
            c["who"] = "t3-agy"
        elif tier(c) == "complex":
            c["who"] = "t3-claude"
        else:
            c["who"] = "t3-agy" if i % 10 in (2, 5, 8) else "t3-claude"
            i += 1


def check():
    lanes()
    by = {c["key"]: c for c in CARDS}
    assert len(by) == len(CARDS), "duplicate key"
    pkgs = set()
    for d in os.listdir(os.path.join(REPO, P)):
        pj = os.path.join(REPO, P, d, "package.json")
        if os.path.exists(pj):
            pkgs.add(json.load(open(pj))["name"])
    warn = []
    for c in CARDS:
        k = c["key"]
        assert c["who"] in ("t3-claude", "t3-agy"), k
        assert c["wave"] in range(1, 63), k
        assert c["pts"] <= 5, (k, "split anything over 5 pts")
        assert all(a in by for a in c["after"]), k
        assert all(by[a]["wave"] < c["wave"] for a in c["after"]), (k, "dep must be in an earlier wave")
        assert len(c["title"]) <= 118, (k, len(c["title"]))
        assert c["accept"].endswith("&& echo accept-ok"), k
        assert LEARN in c["owns"], k
        assert "effibit" not in c["accept"], k
        assert "Measure" in " ".join(c["steps"]) or c["key"].startswith(("h", "t")) or c.get("tn"), (k, "memory card must name its measurement")
        assert not c.get("tn") or c["steps"][0].startswith("Why: item "), (k, "n-card step 1 names its design item")
        if len(body(c)) > (MAX_BODY + 1200 if k == "b1" else MAX_BODY):  # b1 (claude lane) owns the moved approval code: wider owns
            warn.append(f"TOO LONG {k}: {len(body(c))}")
        filters = set(re.findall(r"--filter (\S+)", c["accept"]))
        assert filters <= pkgs, (k, filters - pkgs)
        prose = body(c).split("\n", 4)[4]
        assert not m.FIELD_TOKENS.search(prose), (k, m.FIELD_TOKENS.search(prose).group(0))
        ui = any(o.startswith(f"{P}/mission/static/") and not o.endswith(".test.mjs") for o in c["owns"])
        assert ui == (k in UI_KEYS), (k, "UI card list")
        # a static page test needs a bridge under mission/src (the mission test glob runs only src/**/*.test.ts)
        if any(o.startswith(f"{P}/mission/static/") and o.endswith(".test.mjs") for o in c["owns"]):
            assert any(o.startswith(f"{P}/mission/src/") and o.endswith("static.test.ts") for o in c["owns"]), (k, "bridge")
        for o in c["owns"]:
            for flat in ("agent-runtime", "aux-node", "memory", "tools", "skills", "cli"):
                pre = f"{P}/{flat}/src/"
                if o.startswith(pre) and o.endswith(".test.ts") and "/" in o[len(pre):] and o not in BRIDGED:
                    raise AssertionError((k, "nested test never runs", o))
            if "*" in o or o == LEARN:
                if "*" in o and not o.endswith("/**"):
                    hits = [f for f in subprocess.run(["git", "-C", REPO, "ls-files", o.split("*")[0] + "*"], capture_output=True,
                                                      text=True).stdout.split() if fnmatch.fnmatch(f, o)]
                    if not hits:
                        warn.append(f"{k}: glob matches no tracked file: {o}")
                continue
            if not os.path.isdir(os.path.join(REPO, os.path.dirname(o))):
                warn.append(f"{k}: new folder {os.path.dirname(o)}")
            elif not os.path.exists(os.path.join(REPO, o)) and not (o.endswith(".test.ts") or o.endswith(".test.mjs")
                                                                     or os.path.basename(o) in NEW or o.endswith(".json")):
                warn.append(f"{k}: owned file does not exist yet (new?): {o}")
    assert not [w for w in warn if w.startswith("TOO LONG")], [w for w in warn if w.startswith("TOO LONG")]
    for i, a in enumerate(CARDS):
        for b in CARDS[i + 1:]:
            shared = [(x, y) for x in a["owns"] for y in b["owns"] if x != LEARN and y != LEARN and _overlap(x, y)]
            if shared:
                assert a["wave"] != b["wave"], (a["key"], b["key"], "same wave, same file", shared[:2])
                assert a["key"] in ancestors(by, b["key"]) or b["key"] in ancestors(by, a["key"]), (a["key"], b["key"], shared[:2])
    return sorted(set(warn))


def main():
    rc = m.run_card_mod()
    _autolink()
    warn = check()
    waves = [int(a.split("=", 1)[1]) for a in sys_argv0 if a.startswith("--wave=")]
    only = [k for a in sys_argv0 if a.startswith("--only=") for k in a.split("=", 1)[1].split(",")]
    if CREATE and len(waves) != 1:
        sys.exit("--create needs exactly one --wave=N (the orchestrator creates one wave at a time)")
    rows = []
    for c in CARDS:
        if waves and c["wave"] not in waves: continue
        if only and c["key"] not in only: continue
        b = body(c); o, a = rc.parse_card_fields(b)
        assert o == c["owns"] and a == c["accept"], (c["key"], o[:3], a[:60])
        assert rc.resolve_repo(b, "/x") == REPO, c["key"]
        c["_parsed"] = (len(o), len(b))
        rows.append(c)
        if not CREATE:
            continue
        cmd = ["hermes", "kanban", "--board", "trellis-harness", "create", c["title"][:118], "--assignee", c["who"],
               "--workspace", "dir:" + REPO, "--body", b, "--json"]
        p = subprocess.run(cmd, capture_output=True, text=True)
        if p.returncode != 0 or "{" not in p.stdout:
            sys.exit(f"{c['key']}: create failed: {p.stderr or p.stdout}")
        tid = json.loads(p.stdout[p.stdout.index("{"):])["id"]
        s = subprocess.run(["hermes", "kanban", "--board", "trellis-harness", "notify-subscribe", "--platform", "telegram",
                            "--chat-id=" + os.environ["KHEIRA_TG_CHAT"], "--thread-id", "27249", "--user-id", os.environ["KHEIRA_TG_USER"], "--chat-type", "group",
                            "--delivery-mode", "notify+wake", tid], capture_output=True).returncode
        print(c["key"], tid, c["who"], "ready", "sub", s)
    if CREATE:
        return
    if "--md" in sys_argv0:
        print("| Key | Title (plain words) | Pts | Tier / builder | After | Wave |\n|---|---|---|---|---|---|")
        for c in rows:
            t = c["title"].replace("v1.2.0 ", "").replace("|", "/")
            print(f"| {c['key']} | {t} | {c['pts']} | {tier(c)} / {c['who']} | {', '.join(c['after']) or '-'} | {c['wave']} |")
        return
    print(f"{'wave':<4} {'key':<5} {'who':<9} {'pts':>3} {'owns':>4} {'body':>5} {'after':<14} title")
    for c in rows:
        print(f"{c['wave']:<4} {c['key']:<5} {c['who']:<9} {c['pts']:>3} {c['_parsed'][0]:>4} {c['_parsed'][1]:>5} "
              f"{','.join(c['after']) or '-':<14} {c['title']}")
    print()
    for w in sorted({c['wave'] for c in rows}):
        ws = [c for c in rows if c["wave"] == w]
        lanes = {l: [c for c in ws if c["who"] == l] for l in ("t3-claude", "t3-agy")}
        print(f"wave {w}: {len(ws)} cards, {sum(c['pts'] for c in ws)} pts | t3-claude {len(lanes['t3-claude'])} cards "
              f"{sum(c['pts'] for c in lanes['t3-claude'])} pts | t3-agy {len(lanes['t3-agy'])} cards "
              f"{sum(c['pts'] for c in lanes['t3-agy'])} pts")
    for l in ("t3-claude", "t3-agy"):
        ls = [c for c in rows if c["who"] == l]
        print(f"lane {l}: {len(ls)} cards, {sum(c['pts'] for c in ls)} pts")
    print(f"total: {len(rows)} cards, {sum(c['pts'] for c in rows)} pts, waves {len({c['wave'] for c in rows})}, "
          f"longest body {max(c['_parsed'][1] for c in rows)} chars")
    for w_ in warn:
        print("note:", w_)
    print(f"{len(rows)} cards; every body parsed by fctl run_card (owns, accept, repo); no file owned twice in one wave; shared "
          "files chained by after - dry run only, nothing created")


if __name__ == "__main__":
    main()
