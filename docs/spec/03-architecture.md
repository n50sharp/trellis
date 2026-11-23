# Trellis Harness: Architecture (v0.2)

| Field | Value |
|---|---|
| Version | v0.2 |
| Date | 2026-11-20 |
| Status | Draft for Cheng review. ADR-001 **Accepted** (decided by Cheng 2026-11-20); ADR-002 to ADR-009 Proposed |
| Author | ChiefEngineer (kanban `t_4af2ac00` for v0.1, `t_6699d192` for v0.2) |
| Changelog | v0.2 (2026-11-20): App Canvas for E16, per Cheng: ADR-007 extended (canvas, screencast vs video vs VNC, virtual-desktop fallback), flow 6.7 redrawn, A10 detailed (frame pipeline, overlay events, input forwarding, replay sampling), live subjects in 8.2, K8 and K9 live relay, security B9 and rules 8 to 10, failure rows, spikes B2 to B4. v0.1: first draft |
| Inputs | `docs/01-prd.md` v0.3 (story IDs `Exx-Syy`), `research/*.md` (keys H, P, N, M, F as in the PRD), Pi source `~/src/trellis-vendor-pi` @ `edfe6b2`, Hermes source (read-only) |
| Next | `docs/05-design.md` (detailed design); Dev3 slices build cards; spikes in section 14 run before the cards they gate |

**How to read this.** Section 1 is the one-page summary. Sections 2 to 4 say where things run and what is immutable. Section 5 lists every component with its interfaces. Section 6 walks the eight flows the PRD depends on. Sections 7 to 11 cover storage, the fleet channel, security, observability and failure. Section 12 holds the ADRs. Section 13 maps every epic to components. Citations: `[N§5]` = research file N, section 5; story IDs point into the PRD. A number marked **(target)** is a design goal to test, not a measurement. `[UNVERIFIED]` means not yet confirmed from a primary source or by running it; each such item has a spike in section 14.

Builders: read section 4 (the core/aux line), your component in section 5, and the flows that name it. You do not need the rest to start.

---

## 1. Decisions in one page

1. **Two languages, one line between them (ADR-001, Accepted).** The immutable **core** is one Go binary, `trellisd`, plus a tiny Go boot shim. Everything the agents may change, the **aux**, is TypeScript on a pinned Node runtime: agent loop, tools, memory, skills, plugin host, scheduler, dashboard backend and web UI, CLI. Aux reuses Pi's `pi-ai`, `pi-agent-core`, `pi-mcp`, `pi-schema`, `pi-telemetry` and `pi-codemode` packages [P§1, P§2, P§5, P§6, P§9, P§10].
2. **Each install is its own tailnet node (ADR-009).** The core embeds Tailscale's `tsnet` library. Its node key lives in a core-only directory, so no agent process can speak as the node [N§4.5]. Identity comes from `WhoIs` on the core's own network stack, never from a header [N§1]. Minions open no listening port.
3. **One fleet channel: NATS JetStream embedded in the overlord core (ADR-002).** No separate broker service to install, upgrade or retire [F§3]. `sync_interval: always` [N§5.2]. Every message rides a signed envelope with realm, epoch and message id. The overlord registry, not the broker, is the source of truth.
4. **Deterministic policy in the core: Cedar Go (ADR-003).** Permit, forbid, or (no match) ask [N§6.2]. Policy bundles are compiled from the dashboard form, tested, signed with the realm key and pushed. Model checks may only raise risk.
5. **One OS user per agent; the core is the only privileged process (ADR-008 for plugins).** Agents, plugins, MCP servers and browsers run as non-admin users, sandboxed, with **no direct network**. All egress, secrets and escalations go through the core over a local socket or pipe whose caller the core identifies by peer credentials [N§7].
6. **Stores (ADR-004).** Per node: a core-owned, hash-chained SQLite ledger plus a content-addressed blob store; an aux-owned SQLite projection (`node.db`) with FTS5 and vectors, rebuildable from the ledger. Overlord: the same, plus a core registry and an aux `fleet.db`. SQLite everywhere in MVP, so a Windows overlord needs no database server; the 10M-vector target (E13-S05, R2) is re-decided by a benchmark.
7. **Context is a view over the ledger (ADR-005).** Ledger + Capsule [M§2.3]: stable prefix, capsule stack, verbatim tail, retrieval on demand; compaction appends, never deletes.
8. **Updates (ADR-006).** Aux runs in two slots with last-known-good, probation and automatic rollback, all done by the core. The core itself updates only from an owner-signed release, through the boot shim, at a **fixed executable path** so antivirus rules keyed to the path keep working [F§3].
9. **Embedded web apps on an App Canvas (ADR-007, R2).** Server-side Chromium per pane, run as the agent user, driven over a CDP pipe held by the pane controller. The dashboard draws the pane on an HTML canvas from CDP screencast frames (no iframe), with an action overlay, a step timeline, sampled replay and takeover on the same canvas. Frames ride non-durable live subjects; human input and human leases enter only through the core front door. Non-web apps use a virtual desktop as a second frame source behind the same viewer (R3) [M§4].
10. **Human authority stays in the core.** Approvals, policy publish, emergency stop and release signing are core endpoints. The aux dashboard displays them but cannot forge a human decision.

---

## 2. Context

```mermaid
flowchart LR
  owner([Owner and approvers<br/>browser, phone])
  tg[Telegram]
  ts[(Tailscale<br/>control plane)]
  llm[Model providers]
  web[Web apps<br/>and sites]
  rel[(Release store<br/>owner-signed)]
  subgraph fleet [Private tailnet]
    ov[Trellis overlord<br/>install]
    m1[Minion<br/>Linux]
    m2[Minion<br/>Windows]
  end
  hermes[Hermes, Squads<br/>same hosts]
  owner -- HTTPS --> ov
  owner -- chat --> tg
  tg -- bot API --> ov
  m1 -- NATS --> ov
  m2 -- NATS --> ov
  ov -- API --> ts
  m1 -- egress --> llm
  ov -- egress --> llm
  m2 -- browse --> web
  ov -- fetch --> rel
  hermes -. coexist .- m1
```

| Actor or system | Relationship | Stories |
|---|---|---|
| Owner, approvers | Use the overlord dashboard over the tailnet; identity from `WhoIs`; approve from dashboard or, for low and medium risk, from the phone | E01-S03, E30-S01, E29-S03 |
| Telegram | First push channel; a plugin on the overlord aux | E29-S01 |
| Tailscale control plane | Admits nodes (pre-tagged auth key), retags pending to minion through a scoped OAuth client (decision Q2) | E09, E12-S01 |
| Model providers | Reached only through the node core's egress proxy, keys injected by reference | E06-S06, E19-S02 |
| Web apps | Driven by a server-side browser per pane (R2) | E16 |
| Release store | Holds owner-signed core, platform packs and aux bundles; the overlord mirrors them for minions | E24-S01, E25 |
| Hermes, Squads | Run beside Trellis on the same hosts; no shared ports, paths, service names or tags | E34-S01 |

---

## 3. Deployment view

### 3.1 Processes on every node

Every install runs the same artifact; the role (overlord or minion) is a setting (G1, E01-S01, E11-S01).

| Process | Language | OS user | Started by | Role |
|---|---|---|---|---|
| `trellis-boot` | Go | root / LocalSystem | systemd / Service Control Manager | Boot shim: starts the core at its fixed path, keeps the last-known-good core, restores it after 3 failed starts (ADR-006) |
| `trellisd` (core) | Go | root / LocalSystem | `trellis-boot` | Supervisor, launcher, ledger writer, vault, egress, policy, broker, fleet link, front door, release manager; on the overlord also realm authority, registry, join service, NATS server, approval authority |
| `trellis-aux` (node service) | TypeScript on Node | `trellis-svc` (non-admin, not an agent) | core | Local API and event stream, dashboard backend, scheduler, memory service, plugin host for node plugins, fleet services; on the overlord also work queue, fleet memory, change pipeline |
| `trellis-agent` (one per agent profile) | TypeScript on Node | `trellis-a-<agent>` (non-admin) | core, at the request of `trellis-aux` | Agent loop, tools, context compiler, subagents (E05-S01: one profile = one OS user + one home + one process) |
| Plugin, MCP server | any (protocol) | the owning agent's user, or `trellis-svc` for node plugins | core | Out of process, sandboxed (ADR-008) |
| Chromium per pane (R2) | binary | the owning agent's user | core | Browser for an embedded app (ADR-007) |
| Virtual desktop per desktop pane (R3) | binary (Linux: TigerVNC `Xvnc`; Windows: spike B3) | the owning agent's user | core | Frame source for non-web apps on the App Canvas (ADR-007, E16-S08, E16-S16) |
| Gate candidate, build (R2) | TypeScript | `trellis-gate`, `trellis-build` | core | Runs a candidate aux in the idle slot against the signed gate pack (E21-S02); reproducible rebuild (E14-S04) |

The core is the only process with admin rights, the only process with network access, and the only process that holds keys. That one rule gives the security model (section 9), keeps antivirus and firewall rules down to one executable path [F§3], and makes "an agent cannot change the core" a property of the OS, not of the code (E15-S03).

### 3.2 Overlord host and minion host

```mermaid
flowchart TB
  subgraph O [Overlord host]
    ob[trellis-boot] --> oc[trellisd core<br/>tsnet node<br/>NATS server<br/>registry, realm]
    oc --> oa[trellis-aux<br/>dashboard, queue<br/>fleet memory]
    oc --> og[trellis-agent<br/>overlord agent]
  end
  subgraph M [Minion host]
    mb[trellis-boot] --> mc[trellisd core<br/>tsnet node<br/>NATS client]
    mc --> ma[trellis-aux<br/>node service]
    mc --> mg1[trellis-agent<br/>agent A]
    mc --> mg2[trellis-agent<br/>agent B]
  end
  mc -- NATS --> oc
  mc -- join --> oc
```

| | Overlord | Minion |
|---|---|---|
| Tailnet node | `trellis-overlord-<host>`, tag `tag:trellis-overlord` | `trellis-m-<host>`, tag `tag:trellis-pending` then `tag:trellis-minion` [N§2] |
| Listeners (tsnet only, never a host interface) | `:443` front door (dashboard, `/get/` installer, core endpoints), `:4443` realm and join API, `:4222` NATS | **None** (E12-S05) |
| Local endpoints | Core API socket or pipe; aux API socket or pipe | same |
| Stores | Core: `ledger.db`, `state.db`, `vault.db`, `registry.db`, blobs, JetStream dir. Aux: `node.db`, `fleet.db` | Core: `ledger.db`, `state.db`, `vault.db`, blobs, outbox. Aux: `node.db` |
| Agents | Overlord agent (curation, review, approvals within policy) plus any work agents | Work agents |

Tailnet grants follow [N§2]: pending and minion nodes reach only the overlord's three ports; minions cannot reach each other; the overlord has no grant to dial minions. Because the overlord's listeners are tsnet listeners, they are not reachable from a non-tailnet interface at all (E01-S03), and nothing on the overlord host's loopback can reach them either.

**Coexistence (E34-S01).** The tsnet node is separate from the machine's own `tailscaled`, so Trellis needs no change to the host's Tailscale setup and Hermes, Mission Control and Squads keep their ports (8781, 8790, 8791, 8849). Every Trellis name starts with `trellis`. One consequence: each install adds one device to the tailnet (ADR-009).

### 3.3 Linux specifics

| Concern | Design | Source |
|---|---|---|
| Service manager | `trellis-boot.service`, `Type=notify`, `WatchdogSec=30s` (target), `Restart=always`, `StartLimitBurst` crash budget; the core pings the shim, the shim pings systemd from its main loop, not a timer thread | [M§3.2], E07-S01 |
| Paths | Binaries `/opt/trellis/bin` (root, 0755); core state `/var/lib/trellis/core` (root, 0700); aux slots `/var/lib/trellis/aux/{a,b}` (root-owned, read-only to `trellis-svc`); agent homes `/var/lib/trellis/agents/<agent>` (agent, 0700); workspaces `/srv/trellis/ws/<agent>` (agent, 0700) | [N§7.1], E05-S02 |
| Users | `trellis-svc`, `trellis-a-<agent>`, `trellis-gate`, `trellis-build`: `useradd -r -s /usr/sbin/nologin`, in no `sudo`, `adm`, `docker` or similar group | E05-S02 |
| Launch | Core forks and execs with the target uid and gid, a fixed environment, the agent's cgroup (`trellis-agents.slice/<agent>`, memory and CPU caps) and a sandbox | E05-S05 |
| Sandbox | `bwrap` with seccomp; Landlock where Ubuntu 24.04's AppArmor blocks unprivileged user namespaces; `doctor` reports which one is active and fails loud if neither works. Mount view: workspace read-write, agent home read-write, aux slot read-only, everything else hidden; `tailscaled.sock` never mounted | [N§7.1, N§7.4], E05-S05 |
| Network fence | nftables table `inet trellis`, owned and checked by the core: drop all output by `meta skuid` for agent, plugin and gate users, except loopback to that agent's own port range (default 20000 + 100 per agent slot, target) so its own test servers work | [N§7.1] |
| Broker IPC | Unix sockets in `/run/trellis/`; the core reads `SO_PEERCRED` (uid, pid) and maps the pid to its own launch record (pidfd) | [N§7.1], E05-S07 |
| Firewall / AV | No host listener exists, so no inbound rule is needed; AppArmor profile for `trellisd` shipped but optional | [F§3] |

### 3.4 Windows specifics

| Concern | Design | Source |
|---|---|---|
| Service manager | `TrellisBoot` service, LocalSystem, automatic start, failure actions "restart" with no limit; no scheduled tasks (the 72 h task time limit bit Squads) | [F§3], E24-S03, E07-S01 |
| Paths | Binaries `C:\Program Files\Trellis\bin\` (Administrators, SYSTEM; read for users); data `C:\ProgramData\Trellis\` with `core\` (SYSTEM only), `aux\{a,b}\` (read-only to `trellis-svc`), `agents\<agent>\`, `ws\<agent>\` (ACL: that agent and SYSTEM only) | [N§7.1], E05-S03 |
| Users | Local users `trellis-svc`, `trellis-a-<agent>`, outside Administrators; random 32-byte password generated by the core and stored only in the vault (DPAPI machine scope); rights: "Log on as a service" granted, "Deny log on locally", "Deny log on through Remote Desktop" and "Deny access from the network" set | E05-S03, [N§7.1] |
| Launch | `LogonUser` (service logon) then `CreateProcessAsUser`, each process tree in a **Job Object** (kill on close, memory and process-count caps) | E05-S10 |
| Sandbox | Dedicated user, write-restricted ACLs, Job Object, low-box token not used in MVP; Microsoft's newer sandbox options are tracked, not depended on | [N§7.1], E05-S10 |
| Known gap (accepted) | `C:\Users\Public` (and other folders Windows leaves writable to every service logon via NT AUTHORITY\SERVICE) stay writable by agents. Owner decision 2026-11-20: allowed, kept as a security note; the privileged 20-path test logs it as KNOWN GAP and fails on any other outside write. Closing option for later: run agents at low integrity (deny all writes outside workspace and home in one step) after checking Node, git and pnpm at that level. | Ryzen T013a run, owner decision |
| Network fence | Windows Filtering Platform filters keyed to the agent user's SID block outbound connects, with the same loopback-port exception as Linux `[UNVERIFIED]`, spike W1 | [N§7.1], E05-S10 |
| Broker IPC | Named pipes `\\.\pipe\trellis-core-<agent>`; DACL admits only that agent's SID and SYSTEM; the core checks the client token SID and `GetNamedPipeClientProcessId` against its launch record | E05-S10 |
| Antivirus and firewall | Only `C:\Program Files\Trellis\bin\trellisd.exe` makes network connections. Its path never changes across updates (ADR-006). The exe is Authenticode-signed. `trellis doctor` reads Security-5157 events and names `os error 10013` as an AV block with the fix; it re-runs after every upgrade. Never "fixed" by renaming the exe | [F§3], E24-S05 |
| Installer | `install.ps1` from the overlord's `/get/` (or the release store), SHA-256 checked before anything runs; the same script uninstalls | [F§1], E24-S01, E24-S07 |
| Windows overlord | Same artifact with role overlord. The embedded NATS server and SQLite stores mean no extra service is needed | E24-S08 |

### 3.5 Install and footprint (targets)

| Item | Target | Note |
|---|---|---|
| Core binary (`trellisd`, includes tsnet, NATS server, Cedar, SQLite) | at most 80 MB | Go static binary; measured in spike L1 |
| Platform pack (Node runtime plus native addons) | at most 120 MB | Owner-signed, changes rarely |
| Aux bundle (JS plus assets, dashboard) | at most 40 MB | Changes often; T2 target |
| Resident memory: core | at most 150 MB | |
| Resident memory: one idle agent process | at most 120 MB | One process per agent is a PRD rule (E05-S01); measured in spike L1 |
| Join time, install line to working channel | under 60 s | G3, E12-S01 |

---

## 4. The immutable core and the changeable aux

### 4.1 What lives in the core (exact list)

The core is everything an agent must not be able to change, and nothing more [M§3.4, E15-S03]. It is the Go binary `trellisd` plus the boot shim `trellis-boot`.

| # | Core module | Why it is core | Stories |
|---|---|---|---|
| K0 | Boot shim (`trellis-boot`) | Recovers a bad core; must be smaller than what it recovers | E25-S01, E07-S01 |
| K1 | Supervisor and launcher | Decides which code runs, as whom, in which sandbox | E07-S01, E05-S02, E05-S03, E05-S05, E05-S10, E15-S04 |
| K2 | Release manager and verifier (trust store, slots, last-known-good, probation, release metadata checks) | An agent must not be able to activate its own build | E15-S03, E15-S04, E25-S01, E25-S02 |
| K3 | Ledger writer and blob store | History must be tamper-evident; only one writer | E08-S01, E22-S01 |
| K4 | Policy decision point (Cedar Go) and hard-line list | Guardrails must not be editable by the guarded | E10-S01, E10-S05, E26-S02 |
| K5 | Broker: escalation executor and grant verifier | The privileged half of every escalation | E05-S06, E05-S07 |
| K6 | Vault and egress proxy | Secrets and network must stay out of agent reach | E19-S01, E19-S02, E05-S05 |
| K7 | Core API server (versioned, additive-only) | The single seam aux uses; must stay stable | E15-S05 |
| K8 | Fleet link: tsnet node, NATS client, envelope signing and verification, outbox | Holds the node key and decides what to trust | E09, E11-S02, E12-S05, E12-S06, E12-S08 |
| K9 | Front door: tailnet HTTPS, `WhoIs` identity, routing, core-served approval and stop pages | Human identity must not pass through agent-changeable code | E01-S03, E30-S01, E17-S04 |
| K10 | Core telemetry (heartbeat, flight recorder) and kill switch | Must work when aux is dead | E18-S02, E15-S07, E27-S01..S03 |
| K11 | Gate runner | The judge must sit outside what it judges [M§3.1] | E21-S01, E21-S02, E21-S03 |
| K12 | Realm authority (overlord): realm key, epoch, lease, probe-before-start, self-demotion | One overlord per realm | E11-S01..S05, E23-S02 |
| K13 | Registry and join service (overlord): node registry, CA, credentials, Tailscale retag, revocation | Who is in the fleet is security state | E12-S01..S04, E12-S09 |
| K14 | Embedded NATS server and authenticator (overlord) | The channel's admission control | E12-S05 |
| K15 | Approval authority (overlord): approval queue, principals and roles, grant signing, policy publish signing, change-approval signing | Every human or policy decision that grants rights | E05-S07, E10-S03, E14-S05, E29-S02, E30 |

**Not in the core, on purpose:** the agent loop, prompts, the context algorithm, memory and its search, tools, skills, plugins, the scheduler, the work queue, fleet memory, the change pipeline's intake and review logic, dashboards, notifications, the CLI. These are aux. The core signs and verifies; the aux decides what to propose.

### 4.2 What lives in aux

| Aux part | Process | Stories |
|---|---|---|
| A1 Local API and event stream | `trellis-aux` | E01-S02 |
| A2 Dashboard backend and web UI | `trellis-aux` (+ browser) | E01-S03, E17 |
| A3 Agent runtime (loop, model client, tools, subagents) | `trellis-agent` | E04, E06, E15-S01, E15-S02, E20, E28 |
| A4 Context compiler and history tools | `trellis-agent` | E08-S02..S07 |
| A5 Memory service | `trellis-aux` | E02-S01, E02-S09, E03, E13-S03 |
| A6 Skills and plugin host, MCP client | `trellis-aux`, `trellis-agent` | E02, E32, E33 |
| A7 Scheduler, hook bus, rules | `trellis-aux` | E06-S02..S04, E07-S03..S07 |
| A8 Fleet services (minion side) | `trellis-aux` | E13-S01..S03, E14-S02, E31-S02 |
| A9 Overlord services | `trellis-aux` (overlord) | E31, E13-S04..S06, E14-S03..S08, E10-S02, E18-S04 |
| A10 Pane controller (R2) | `trellis-aux` | E16 |
| A11 Observability pipeline and alert rules | `trellis-aux` | E18-S01, E18-S03..S08 |
| A12 CLI (`trellis`) | short-lived Node process | E01-S01, E01-S04, E17-S06 |
| A13 Notifications and approval inbox | `trellis-aux` | E29 |

### 4.3 Boundary rules

1. **Aux reaches privileged things only through the core API (K7).** Aux never holds a key, opens a network socket off-host, or writes the ledger file. A buggy or malicious aux can ask; only the core can do.
2. **Aux keeps no state outside the ledger and its projections** (E15-S04). `node.db` and `fleet.db` are projections rebuilt by replaying ledger events; aux slots can be swapped at any time.
3. **The core API is additive-only and versioned** (`core.v1`). A method is never removed or changed in meaning; CI runs the compatibility test of E15-S05.
4. **Core size budget (E15-S03).** First-party Go that builds into `trellisd` for one target OS (the larger of Linux and Windows; each shipped binary holds one OS's code), excluding tests, generated code and pinned third-party modules (tsnet, nats-server, cedar-go, SQLite). Budget 22,000 lines for milestone M1 (owner raise 2026-11-21, from 17,000), raised only in owner-approved steps up to a hard ceiling of 40,000 for the finished core; `trellis-boot` at most 600 lines. Owner decision 2026-11-20 (was a flat 15,000 counted over both OSes). Tracked by a CI ratchet (`scripts/core_size.sh`, `scripts/core_size_budget.json`) that fails on growth past the budget without an owner-approved raise. Third-party modules are pinned by hash, listed in `THIRD_PARTY_NOTICES`, and reviewed on every bump.
5. **The core never runs agent-supplied code as root.** The gate runner launches candidates as `trellis-gate`; the broker runs only typed operations with its own copy of the arguments [N§7.3].
6. **Privileged message kinds originate only in the core.** Policy apply, approval grants, revocations, release activation, emergency stop and realm announcements are produced and signed by core modules; the core rejects any such kind that aux tries to send.

---
## 5. Component catalog

Each entry: what it does, then its interfaces (provided, used). Method names are the `core.v1` and `aux.v1` names detailed in `05-design.md`.

### 5.1 Core components (Go)

**K0 Boot shim (`trellis-boot`).** The OS service entry point. It starts `trellisd` from its fixed path, passes the watchdog through, and counts failed starts. A core update is staged by the core as `trellisd.next` with a verified signature; the shim swaps it in (rename on Linux; rename-the-running-file then copy on Windows), keeps the previous binary as `trellisd.lkg`, and restores it after 3 failed starts or missed readiness within 60 s (target). It reads one pointer file and writes one status file; it has no network code. *Provides:* service lifecycle, `boot.status` file. *Uses:* systemd notify / SCM, the staged binary and its detached signature.

**K1 Supervisor and launcher.** Starts, health-checks and restarts `trellis-aux` and every `trellis-agent`, plugin, MCP server, browser and gate process. Each launch creates a launch record `{launch_id, principal, os_user, pid handle, sandbox profile, caps}`, used later to identify callers. Aux must heartbeat from its main loop; three missed heartbeats or a crash loop trigger restart with backoff, then rollback (K2), then quarantine with an alert (E07-S01, E15-S04). *Provides:* `proc.launch`, `proc.signal`, `proc.list` (to aux, for agents and plugins it may request), `health.ping`. *Uses:* OS APIs (fork/exec with credentials, cgroups, bwrap or Landlock, nftables; `CreateProcessAsUser`, Job Objects, WFP), K3 for launch events.

**K2 Release manager and verifier.** Holds the trust store (owner root key, owner release key, realm key for aux approvals) baked into the binary or written once at realm creation. Verifies release metadata (only-up version, expiry, `min_core`, target hashes and sizes), stages artifacts into the idle aux slot, flips the `current` pointer atomically, records last-known-good, runs probation, and rolls back on failure (E15-S04, E25-S01, E25-S02). Activates an aux bundle only with a valid approval record bound to its hash, plus the owner co-signature for sensitive scopes (E14-S05). *Provides:* `release.status`, `release.stage`, `release.activate`, `release.rollback`, `release.quarantine` (core API for local admins; fleet commands from the overlord). *Uses:* K3, K8, blobs.

**K3 Ledger writer and blob store.** The only writer of `ledger.db` (E08-S01). Appends events in one transaction with `synchronous=FULL`, computes the hash chain, stores large payloads as content-addressed blobs, encrypts payloads with a per-session data key so redaction can erase the key without breaking the chain (E08-S08). Readers get append and query only. *Provides:* `ledger.append`, `ledger.read`, `ledger.query`, `ledger.verify`, `ledger.head`, `blob.put`, `blob.get`, `ledger.subscribe` (tail). *Uses:* SQLite (pure-Go driver, so `CGO_ENABLED=0` builds for Windows), filesystem.

**K4 Policy decision point.** Evaluates Cedar policies with cedar-go [ADR-003]. Returns `permit`, `forbid` (a matching forbid) or `ask` (no matching permit) with the matching policy ids. Applies the hard-line list before Cedar (E10-S05), the no-bundle default (workspace only, no network, no escalation; E26-S02), node-local overrides that may only add `forbid` (E10-S08), and the denial circuit breaker counter. *Provides:* `policy.decide(principal, action, resource, context)`, `policy.status`. *Uses:* the active signed bundle from K8/K15.

**K5 Broker.** Takes typed escalations (`pkg.install`, `service.restart`, `fs.write_outside`, `net.open_port`, `exec.raw`), validates arguments, resolves the binary and computes the action digest `SHA-256(op, resolved binary path, binary hash, args, cwd)`. Asks K4; on `ask` sends `req.approval` via K8 and parks the request until a grant or its TTL. Verifies a grant's signature, realm, epoch, expiry, single use and digest, then runs **its own copy** of the operation with a fixed environment, timeout and output cap, and writes the transcript to the ledger (E05-S06, E05-S07, E22-S01) [N§7.3]. *Provides:* `escalate`, `escalation.status`. *Uses:* K4, K8, K3.

**K6 Vault and egress proxy.** Stores secrets encrypted at rest (AES-256-GCM; master key in a root-only file on Linux, DPAPI machine scope on Windows; TPM later). Agents name secrets, never read them (E19-S01). The egress proxy accepts HTTP requests over the core socket, checks `NetConnect` policy for the caller's principal, injects the referenced secret as a header, and forwards over TLS; it streams responses (SSE) unchanged, so model streaming works (E19-S02, E06-S06). Each use is audited without the value (E19-S03); responses pass a redaction filter for known secret formats (E19-S04). *Provides:* `net.request` (HTTP over the socket, `X-Trellis-Secret: <name>`), `secret.list`, `secret.put` (human principals only), `secret.rotate`, `secret.revoke`. *Uses:* K4, K3, OS network.

**K7 Core API server.** One versioned RPC surface (`core.v1`, JSON-RPC 2.0 framed as one JSON object per line, plus raw HTTP for `net.request` and blob streams) on a Unix socket or named pipe per principal. The caller is identified by peer credentials mapped to its launch record, never by a token it presents (except the CLI used by a local admin, who is identified as root or an Administrator). Every method has a per-principal permission. *Provides:* the methods of all core modules. *Uses:* K1 launch records.

**K8 Fleet link.** Runs the tsnet node (state in core-only storage), discovers and pins the overlord (E09-S01, E09-S02), joins (E12-S01), keeps credentials fresh (E12-S03), connects to NATS through a tsnet dialer, signs outgoing envelopes with the node key and verifies incoming ones (realm, epoch, signature, schema version; E11-S02, E12-S06). Holds the SQLite outbox that drains in order on reconnect (E12-S08). Exposes to aux only non-privileged message kinds. Pushes ledger events for fleet replication (E13-S01) and the core heartbeat (E18-S02). Tracks the overlord lease and enters orphan mode (E26-S01). Carries **live traffic** for the App Canvas on separate `live` subjects (section 8.2): plain NATS publish, no JetStream, no outbox, signed, rate- and size-capped, dropped when offline; it never carries state, only pictures and input (E16-S15). *Provides:* `fleet.send`, `fleet.request`, `fleet.subscribe` (per allowed kind), `fleet.status`, `live.publish`, `live.subscribe`, `live.reply`. *Uses:* tsnet, nats.go client, K3, K2, K4.

**K9 Front door.** On the overlord, listens on the tsnet node at `:443` with the tailnet's TLS certificate. Every request is identified by `WhoIs` on the connection; unknown logins are refused (E30-S01). Routes: `/core/*` to core handlers (approval decision pages, emergency stop, policy publish confirmation, release confirmation, flight recorder download); `/get/*` installer artifacts with `SHA256SUMS` (E24-S01); everything else proxied to `trellis-aux` over its socket with a short-lived identity assertion signed by the core (aux verifies it with the core's public key). Minion views reach a minion through the fleet channel, never by dialing it (E01-S03). For the App Canvas it serves `/core/pane/*`: the take over, hand back and pause buttons, and the **human input WebSocket**. It checks the login's role (approver or owner may take over; E30), signs each lease and input message with the realm key as origin `core`, and sends it to the pane's node on its `live` subjects. Aux never sees human input and cannot mint a human lease (E16-S09, E16-S15). *Provides:* HTTPS and WebSocket endpoints. *Uses:* tsnet, K15, K10, K8.

**K10 Core telemetry and kill switch.** Sends the core heartbeat (versions, restart count, probation state, policy version, ledger head) every 15 s (target), independent of aux (E18-S02). Keeps a flight recorder: a ring buffer of the last 10 minutes (target) of core events and aux stderr (E15-S07). Honours a local stop file and `trellisd ctl stop` without aux or network (E27-S03), and the signed fleet emergency stop, which persists across restarts until the owner clears it (E27-S02). *Provides:* `telemetry.flight_recorder`, `stop.set`, `stop.clear` (human principal), `stop.status`. *Uses:* K3, K8, K1.

**K11 Gate runner.** MVP: runs the T1 gate (skill lint, skill test cases, prompt snapshot test) from a core-owned gate directory the agent cannot write (E21-S01). R2: runs the signed gate pack against a candidate aux in the idle slot as user `trellis-gate`, checks invariants (logging on, ledger append works, sandbox profile unchanged, protected paths untouched) and binds results to the candidate hash (E21-S02, E21-S03). *Provides:* `gate.run(kind, candidate_ref)`, `gate.report`. *Uses:* K1, K2, K3.

**K12 Realm authority (overlord).** Creates `realm_id`, the realm key and epoch 1 on first start only (E11-S01), signs the lease into every heartbeat reply, probes for other overlord-tagged peers on start and every 30 s, starts as standby or refuses (E11-S03), demotes on seeing a higher epoch, alerts on equal-epoch signers (E11-S04), and bumps the epoch on `promote-standby` and on restore (E11-S05, E23-S02) [N§3]. *Provides:* `/v1/realm` (tsnet `:4443`), `realm.status`, `realm.promote`, `realm.bump_epoch`. *Uses:* K8, `registry.db`.

**K13 Registry and join service (overlord).** Handles `POST /v1/join`: `WhoIs` on the source, signature check, revocation and duplicate-hostname checks, Cedar `Join` decision, Tailscale retag through the scoped OAuth client (decision Q2), credential issue (E12-S01..S04). Owns `registry.db`: nodes, keys, scopes, revocations, CA serials, join log. Default scopes `view` and `pause_kill` (E12-S02). *Provides:* `/v1/join`, `node.list`, `node.scope.set` (via approval), `node.revoke`. *Uses:* K12, K14, K4, K6 (OAuth secret), Tailscale API.

**K14 Embedded NATS server (overlord).** `nats-server` v2 run in-process with JetStream, file store under core state, `sync_interval: always`, listening only on the tsnet node (`:4222`) [N§5.2]. Client admission is an in-process authenticator that checks the minion's signed nonce and its registry row (not revoked, epoch current, `WhoIs` still matches) on every connect, and issues per-minion subject permissions (E12-S04, E12-S05) [N§4.2 step 7]. *Provides:* NATS to minions; an in-process connection for the overlord's own K8. *Uses:* K13.

**K15 Approval authority (overlord).** Holds the approval queue (requests from brokers, scope widening, T2 changes, policy publishes), the principals and roles (owner, admin, approver, viewer, overlord agent; E30), and the signing of grants and approval records. Applies policy to decide which principal may approve which risk class; the overlord agent may approve only what policy lets it, and never human-only items (PRD 2.4). Expired requests are recorded as `approval_expired`, never approved (E29-S02). Serves the approval decision through K9 pages so aux cannot forge a human click. *Provides:* `approval.list`, `approval.decide` (agent principal, within policy), core pages for human decisions, `grant.issue`. *Uses:* K4, K3, K8, K9.

### 5.2 Aux components (TypeScript)

**A1 Local API and event stream.** The single API that CLI and dashboard use (E01-S02): JSON-RPC 2.0 over the aux socket and over WebSocket through the front door, plus one versioned event stream whose vocabulary extends Pi's agent events (`agent_start`, `turn_start`, `message_update`, `tool_execution_end`, ...) [P§2, P§3.5]. Every dashboard action maps to one method. *Provides:* `aux.v1` methods and `events.subscribe`. *Uses:* every other aux component, K7.

**A2 Dashboard.** TypeScript single-page app (React and Vite, target bundle at most 2 MB) served by `trellis-aux` behind the front door. Screens follow E17-S01; cards not tables, one shared state map behind every count (E17-S05). Approval decisions link to core pages (K9). *Provides:* UI. *Uses:* A1 only.

**A3 Agent runtime.** One process per agent profile. Built on `pi-agent-core` (loop, steering and follow-up queues, parallel tool execution with ordered results, `beforeToolCall` and `afterToolCall`, `prepareRequest`) and `pi-ai` (provider-neutral streaming, `Usage` with cache split, cross-provider handoff) [P§1, P§2]. Model traffic goes to the core egress proxy by setting each provider's base URL to the core socket (spike X1). Tools: built-in file, shell, process, web fetch and search, todo, clarify (E04-S02), each registered with schema, availability check, caps and timeout (E04-S01); every tool call passes `policy.decide` in `beforeToolCall` (E10-S01); loop guard (E04-S04); per-task caps (E20-S03); error classifier (E20-S01); subagents as durable task records owned by the parent, run in the same process with depth and concurrency caps (E15-S01, E15-S02) [H§9, P§8]; steering (E28-S01). Work state is written as ledger events before it is shown, so a restart resumes (E07-S02) [P§8]. *Provides:* `agent.*` methods on the aux bus. *Uses:* K7 (`ledger.*`, `net.request`, `policy.decide`, `escalate`, `blob.*`), A4, A5, A6.

**A4 Context compiler and history tools.** Builds each request as a view over the ledger: stable prefix, core memory blocks, capsule stack, verbatim tail, current turn with retrieval (ADR-005). Runs compaction (deterministic prune, retain pass, summary capsule, coverage check) on the background model lane (E06-S07, E08-S03), daily and weekly handover capsules (E08-S05), and the `history.search`, `history.expand`, `history.grep` tools (E08-S04). Plugs into Pi's `transformContext` and `convertToLlm` seams [P§2]. *Provides:* `context.build`, `context.compact`, history tools. *Uses:* K3, A5.

**A5 Memory service.** Owns `node.db`: memory items (scope, sensitivity, validity, source event ids; E03-S03), chunks, FTS5, vectors, capsules index. Hybrid recall (BM25 and vector fused by reciprocal rank, then recency, importance and scope weights) [M§1.4]; automatic retrieval at most 5 items and 3k tokens per turn (E03-S04); local pinned embedding model (E03-S02); memory-provider interface with several providers at once (E02-S09); curated prompt memory with budgets and injection scan (E02-S01, E10-S06). Fleet items pulled from the overlord are stored with scope `fleet` (E13-S03). *Provides:* `memory.recall`, `memory.remember`, `memory.forget`, `memory.export`, provider registry. *Uses:* K3 (events are the source of truth), K7 (`net.request` for remote providers).

**A6 Skills and plugin host.** Loads SKILL.md directories unchanged from Hermes and the Agent Skills format (E02-S02), with name and description in the prompt and bodies on demand; skill writes through `skill.manage` become ledger events (E02-S03); lifecycle job (E02-S04). Plugin manager: manifest, discovery order, `register(ctx)` for bundled in-process plugins, out-of-process host protocol for the rest (ADR-008; E02-S06, E02-S07); complete-set reload with a report (E02-S08) [P§7]. MCP client on `pi-mcp` with servers launched by the core as the agent user (E32-S01). *Provides:* `skills.*`, `plugins.*`, `mcp.*`. *Uses:* K1 (`proc.launch`), K3, K4.

**A7 Scheduler, hook bus and rules.** Cron jobs with next-run advanced before dispatch, grace and catch-up windows, per-job model and skills (E06-S02) [H§7]; hook bus with async observers and sync interceptors that declare fail-open or fail-closed (E07-S03) [M§5.4]; outside events (E07-S04); event-pattern rules (E07-S05); idle gate for maintenance (E07-S07). Job and rule definitions are ledger events, projected into `node.db`. *Provides:* `cron.*`, `hooks.*`, `rules.*`. *Uses:* A3, A5, K3.

**A8 Fleet services, minion side.** Applies tasks from the overlord's work queue (claim, lease heartbeat, result; E31-S02), proposes T1 changes after the local gate (E14-S02), proposes fleet memory items after redaction (E13-S02), pulls curated fleet memory and approved T1 artifacts by version (E13-S03, E14-S07). Uses only non-privileged message kinds through K8. *Provides:* `fleet.tasks.*`, `fleet.memory.*`. *Uses:* K8 (`fleet.*`), K11, A5, A6.

**A9 Overlord services.** Present only on the overlord aux. Work queue store in `fleet.db` with idempotency keys, parent gating, leases, failure breaker and review states (E31-S01..S05) [H§10]; fleet memory store and consolidator (E13-S04..S06); change pipeline: intake checks, reviewer agent, rollout planner (canary, 25%, all) and halt rules (E14-S03..S08); policy editor drafts and dry-run (E10-S02, E10-S10); fleet view data (E18-S04); replicated ledgers for fleet search and audit (E13-S01, E22-S02). It asks K15 to sign and K2/K8 to publish; it signs nothing itself. *Provides:* `queue.*`, `fleetmem.*`, `changes.*`, `policydraft.*`, `fleetview.*`. *Uses:* K7, K15, K12, A5.

**A10 Pane controller (R2).** Owns each embedded app pane: asks the core to launch Chromium as the agent user, holds the CDP pipe, runs the tiered driver (page tools, accessibility snapshot with stable refs, raw CDP, vision), produces the App Canvas streams, enforces the control lease (agent, human, paused) and writes every action as a `pane_action` event (E16-S01..S05) [M§4]. The agent never holds the CDP connection; it calls `pane.*` tools on A10. *Provides:* `pane.open`, `pane.snapshot`, `pane.act`, `pane.lease` (agent side: yield to paused only), `pane.replay`, `pane.list`. *Uses:* K1, K3, K4, K6 (login fill from the vault, E16-S06), K8 (`live.*`). Wire formats are in `05-design.md` section 10.

*Frame source.* One interface, two implementations: `CdpSource` (Chromium, R2) and `DesktopSource` (virtual desktop, R3). Both deliver `{bytes (JPEG), w, h, css_w, css_h, scale, scroll, t_ms}` and accept the same input vocabulary, so everything downstream (mask, overlay, timeline, replay, takeover) is written once.

*Frame pipeline (E16-S03).* `Page.startScreencast {format: jpeg, quality, maxWidth, maxHeight}` runs only while at least one `full` or `phone` watch is live (watches expire 15 s after the last renewal). Chromium sends a frame when the page changes; A10 acks each frame (`Page.screencastFrameAck`) only after the frame is published, so a slow viewer or link slows the source instead of queueing frames. Per frame: stamp the pane clock `t_ms` and the last action `step`; apply the mask; publish to the newest-wins slot of each watch (a viewer never gets a backlog, only the latest frame). Profiles (targets): `full` 10 to 15 fps, quality 60 to 75, at most 1280 px wide; `phone` 2 to 5 fps, quality 40 to 55, at most 720 px; `thumb` about 1 fps at 320 px, taken with `Page.captureScreenshot` (clip with scale) instead of the screencast, so a board of tiles costs no transcoding. Adaptive step: when a viewer reports more than 2 frames behind or decode time above 50 ms, A10 steps quality down by 10, then halves fps; it steps back up after 10 s healthy. Frame cap 512 KB (target); a bigger frame is re-encoded at lower quality. Pages that never repaint get a keep-alive frame every 5 s so viewers can tell idle from stalled.

*Mask (E16-S12).* When the vault fills a field (E16-S06), A10 records the field's `backendNodeId` as a mask target for the life of that document. Before a frame leaves A10 (to viewers, to replay, or to the agent's vision tier), A10 reads each target's box (`DOM.getBoxModel`), pads it by 8 CSS px, maps it to frame pixels and paints it solid; decode and re-encode use libjpeg-turbo from the platform pack and run only on frames with a target in view. **Fail closed:** if a box cannot be read, or the scroll offset in the frame metadata differs from the offset at box time, the frame is withheld and the viewer shows "secret on screen" until a clean frame arrives. Unmasked pixels exist only in A10 memory.

*Overlay events (E16-S10).* The overlay is a projection of `pane_action` events, not a second source of truth. A10 appends the event to the ledger first, then publishes an `overlay` message with the same `event_id` and `step`, plus overlay geometry: `kind` (click, type, key, scroll, navigate, select, page_tool, wait, screenshot), `point`, `box` and accessible `label` of the target (both from the snapshot ref used by the action), masked `text_preview`, `result` (ok, failed, waiting, denied), `irreversible` and `approval_request_id`. Results that arrive later (an approval decided, a navigation done) are `overlay_update` messages carrying the same `event_id`. Ephemeral items that are not ledgered: `nav` (origin and path only; query and fragment dropped), `dialog` (a JavaScript dialog opened), `lease`, `withheld`. The dashboard draws an item on the first frame whose `t_ms` is at or after the item's `t_ms`; it animates the agent cursor between consecutive `point`s, so no cursor stream is sent. Labels and page text are untrusted page content: drawn as text, never as HTML.

*Step timeline (E16-S11).* Each `pane_action` carries `summary`: the agent's optional `intent` argument to `pane.act` (untrusted, at most 120 chars, never a secret) or, if absent, a template from kind and label ("Clicked Submit button", "Typed 5 characters into Search"). The timeline is the list of these events; it needs no extra store.

*Input forwarding (E16-S09).* A10 accepts input only from `live.input` deliveries that the node core verified as realm-signed, origin `core`, carrying the current `lease_id` of a human lease. It maps them 1:1 to `Input.dispatchMouseEvent` (move, press, release, wheel), `Input.dispatchKeyEvent` (keyDown, keyUp, char) and `Input.insertText` (paste and phone keyboard, at most 4 KB); coordinates arrive in viewport CSS pixels, already converted by the dashboard from the frame metadata. Mouse moves are coalesced to 30 per second. Every human click, key run or paste becomes a `pane_action` with `actor: human:<login>` and `chars: N`, never the characters. While the lease is not `agent`, `pane.act` from the agent returns `E_FORBIDDEN` with the holder named.

*Lease.* States `agent`, `human`, `paused`; transitions in the table below. A10 holds the state; the human transitions arrive only from K9 through the core (`live.lease`). Each change is a `lease_change` event, then an overlay `lease` message.

| From | To | Allowed by |
|---|---|---|
| agent | human | Owner or approver, take over (K9) |
| human | agent | Lease holder, hand back with optional note (K9); agent's next turn gets a fresh snapshot and the note |
| any | paused | Owner or approver (K9); the agent itself (yield); A10 when the human's input socket is silent for 30 s or idle for 15 min (targets); stop (E27) |
| paused | agent or human | Owner or approver (K9) only |

*Replay sampling (E16-S13).* A10 writes masked frames to the node blob store (`blob.put`): a keyframe every 10 s while the screen changes, and for each action the last frame before it, the first frame after it, and the first frame after the page settles (no repaint for 500 ms, at most 3 s). Identical frames are stored once (content addressing). Every 60 s, and at session end, A10 writes a reel manifest (frame list with `t_ms`, `sha256`, reason, `step`) as a blob and a `pane_reel` ledger event pointing at it with `retain_until`. Replay reads the manifests and the `pane_action` events of the session and redraws the overlay exactly as live. Frames bound to an irreversible action get the longer retention. Budget: at most 100 MB per busy hour (target, checked in spike B2).

*Desktop source (E16-S08, E16-S16, R3).* Linux: the core launches TigerVNC `Xvnc` as the agent user with `-inetd` (RFB over the process's stdin and stdout, no listening socket) and hands the other end to A10, the same pattern as the CDP pipe. A10 is the RFB client: framebuffer updates become frames, input becomes RFB pointer and key events, mask regions come from the agent's declared secret fields (no DOM). Agent tools in this tier: `desktop.screenshot`, `desktop.click`, `desktop.type`, `desktop.key`, `desktop.scroll`, tier `vision` in the timeline. Windows: mechanism chosen by spike B3 `[UNVERIFIED]`.

**A11 Observability pipeline.** OpenTelemetry GenAI spans and metrics from `pi-telemetry` with a Trellis exporter; attributes carry ids, never content (E18-S01) [M§5.1, P§9]; spool to disk while offline (E18-S07); ship batches over the fleet channel; alert rules (E18-S05); minion and fleet views (E18-S03, E18-S04). *Provides:* `obs.*`. *Uses:* K8, K3.

**A12 CLI (`trellis`).** Thin TypeScript client of A1, same commands on both roles, `--json` everywhere, error output with one fix hint (E01-S01, E17-S06), `--on <minion>` through the overlord (E01-S04). When aux is down, the CLI falls back to the core's `trellisd ctl` verbs (status, stop, rollback, quarantine, flight recorder; E15-S06, E26-S03). *Provides:* the command tree. *Uses:* A1, K7.

**A13 Notifications and approval inbox.** Routes events by severity to the dashboard and to a channel plugin (Telegram first), with quiet hours (E29-S01); approval inbox with reminders before expiry (E29-S02); daily digest (E29-S04). Phone approvals (R2, E29-S03) carry a core-issued one-time code bound to the action digest and are accepted by K15 only for low and medium risk (decision Q6). *Provides:* `notify.*`. *Uses:* A6 (channel plugins), K15.

---

## 6. Data flows

Arrow labels are kept to one or two words; the table under each diagram gives the detail.

### 6.1 Minion join

```mermaid
sequenceDiagram
  participant I as Installer
  participant MC as Minion core
  participant TS as Tailscale
  participant OC as Overlord core
  participant N as NATS (in OC)
  I->>MC: install
  MC->>TS: tsnet up
  MC->>OC: get realm
  OC-->>MC: realm, epoch
  MC->>OC: join (signed)
  OC->>OC: whois, policy
  OC->>TS: retag
  OC-->>MC: credentials
  MC->>N: connect
  N->>OC: authenticate
  MC->>N: hello
```

| Step | Detail | Stories |
|---|---|---|
| install | The owner pastes one line (`curl ... /get/install.sh \| sh -s -- <join-arg>` or the PowerShell equivalent). `join-arg` carries a single-use pre-tagged auth key (`tag:trellis-pending`), the overlord node name, `realm_id`, the realm public-key fingerprint and the artifact SHA-256. The installer checks the hash, installs `trellis-boot` and starts it. This is the only human act (decision Q1) | E24-S01, E12-S01 |
| tsnet up | The core brings up its tsnet node with the auth key; the key is then discarded | E09-S01 |
| get realm | `GET /v1/realm` on the overlord's `:4443`; the minion compares `realm_id` and key with the values from the install line and pins them with the epoch | E09-S01, E11-S02 |
| join | `POST /v1/join {pubkey, hostname, os, arch, versions, nonce}` signed by the minion's new ed25519 key (core-only file, DPAPI on Windows) | E12-S01 |
| whois, policy | K13 runs `WhoIs` on the connection, checks tags, signature, revocation list, duplicate hostname, rate caps; Cedar `Join` returns approve, quarantine or deny with a reason, written to the ledger | E12-S01, E12-S04 |
| retag | Scoped OAuth client moves the node from `pending` to `minion` (decision Q2) `[UNVERIFIED: retag without re-auth, spike N S4]` | E12-S01 |
| credentials | `minion_id`, 24 h client certificate, policy bundle v-current, scopes `view` and `pause_kill` only | E12-S02, E12-S03 |
| connect, authenticate | NATS over tsnet; the in-process authenticator re-checks the registry on every connect | E12-S05 |
| hello | First `evt.hello`, then heartbeats; the dashboard shows the minion within 2 s (target) | E18-S04, E17-S02 |

### 6.2 Task dispatch

```mermaid
sequenceDiagram
  participant O as Owner
  participant OA as Overlord aux
  participant OC as Overlord core
  participant MC as Minion core
  participant MA as Minion aux
  participant AG as Agent
  O->>OA: create task
  OA->>OC: send assign
  OC->>MC: cmd.task
  MC->>MC: verify
  MC->>MA: deliver
  MA->>OC: claim
  MA->>AG: start
  AG->>MA: progress
  MA->>OC: result
  OA->>O: review
```

| Step | Detail | Stories |
|---|---|---|
| create task | Board drawer action or API; idempotency key; parent gating | E31-S01, E31-S03 |
| send assign | A9 picks a minion (capability and load in R2, E31-S04) and calls `fleet.send(kind=task.assign)`; K8 signs with origin `aux` | E31-S04 |
| cmd.task | JetStream `CMD` stream, per-minion work-queue consumer; durable | E12-S05 |
| verify | Signature, realm, epoch, envelope schema; privileged kinds with origin `aux` are rejected | E11-S02, E12-S06 |
| claim | Lease renewed by heartbeat; stale lease reclaimed and requeued; breaker after 2 failures | E31-S02 |
| start | A3 runs the task in the agent's workspace under its caps and model; work is ledger events first | E07-S02, E20-S03 |
| result | `evt.task.result` with artifacts as blobs (SHA-256 checked); "returned" is not "accepted" | E12-S07, E31-S03 |
| review | Request review or request changes | E31-S05 |

### 6.3 Privileged-action approval

```mermaid
sequenceDiagram
  participant AG as Agent
  participant MC as Minion core
  participant OC as Overlord core
  participant O as Owner
  AG->>MC: escalate
  MC->>MC: policy
  MC->>OC: request
  OC->>OC: policy
  OC->>O: notify
  O->>OC: approve
  OC-->>MC: grant
  MC->>MC: verify, run
  MC-->>AG: result
  MC->>OC: audit
```

| Step | Detail | Stories |
|---|---|---|
| escalate | Typed op with arguments, cwd, justification, request id | E05-S06 |
| policy | Local Cedar: permit runs now; forbid denies; no match asks. Hard-line list first | E10-S01, E10-S05 |
| request | `req.approval {request_id, action_digest, op summary, risk class, justification, expires}`; waits in the outbox if the overlord is unreachable; nothing runs unapproved | E05-S07, E26-S01 |
| policy (overlord) | K15 decides whether the overlord agent may approve this class; low-risk typed ops may be auto-approved and logged; the rest go to a human | E05-S07, E10-S07 |
| notify, approve | Card in the dashboard (and phone for low and medium risk, R2); the approve action is a core page bound to the digest; silence never approves | E17-S04, E29-S02, E29-S03 |
| grant | `ApprovalGrant {request_id, action_digest, expires, single_use, realm, epoch, approver}` signed by the realm key | E05-S07 |
| verify, run | Digest, signature, expiry, epoch, single use; the broker runs its own copy with fixed env, timeout, output cap | E05-S07 |
| audit | `{os_user, pid, exe, op, digest, grant_id, transcript_ref}` in the minion ledger, replicated | E22-S01 |

### 6.4 Self-change: proposal, canary, fleet rollout, rollback

```mermaid
sequenceDiagram
  participant MA as Minion aux
  participant MC as Minion core
  participant OA as Overlord aux
  participant OC as Overlord core
  participant CN as Canary core
  participant FL as Fleet cores
  MA->>MC: local gate
  MA->>OA: propose
  OA->>OA: intake, review
  OA->>OC: sign approval
  OC->>CN: stage
  CN->>CN: probation
  CN-->>OA: metrics
  OA->>OC: next ring
  OC->>FL: stage
  FL-->>OC: healthy
  Note over CN,FL: on regression: rollback
```

| Step | Detail | Stories |
|---|---|---|
| local gate | T1: K11 runs the T1 gate. T2 (R2): K11 runs the gate pack on a local build | E21-S01, E14-S03 |
| propose | Proposal event with diff, rationale, source event ids, risk tier; T2 bundle also carries the build hash and the local gate report, signed by the minion | E14-S01..S03 |
| intake, review | T2 intake: allowed paths only, static scan, dependency and licence check, reproducible rebuild as `trellis-build` whose hash must match; overlord gate pack (held-out set, invariants, cost and latency); policy plus reviewer agent | E14-S04, E21-S02..S05 |
| sign approval | K15 signs an approval record bound to the hash; sensitive scopes (permissions, egress, secrets, observability, approval path) need the owner's co-signature through a core page (decision Q3) | E14-S05 |
| stage, probation | Canary core verifies, stages into the idle slot, activates, runs probation (60 min or 50 tasks, target) and reports error rate, task success, tokens per task, latency against a control | E14-S06, E15-S04 |
| next ring | About 25%, then all; automatic halt on regression | E14-S06 |
| rollback | Local: the core flips to last-known-good on failed readiness, missed heartbeats, crash loop or failed probation within 60 s (target). Fleet: K15 signs a release with a higher version that points at the old content | E14-S06, E15-S04, E25-S02 |

T1 artifacts (skills, prompts, in-schema config) follow the same path without slots: once approved, they are published as signed objects and recorded in fleet memory; other minions adopt them by pull, or opt out with a reason (E14-S02, E14-S07).

### 6.5 Context ledger to capsule compaction and history search

```mermaid
sequenceDiagram
  participant AG as Agent runtime
  participant CX as Context compiler
  participant LC as Ledger (core)
  participant MS as Memory service
  participant BL as Background lane
  AG->>LC: append events
  AG->>CX: build view
  CX->>MS: retrieve
  CX-->>AG: request
  Note over CX: over budget
  CX->>CX: prune
  CX->>MS: retain
  CX->>BL: summarise
  CX->>LC: capsule event
  AG->>CX: history.search
  CX->>MS: query
  MS-->>AG: hits, ids
```

| Step | Detail | Stories |
|---|---|---|
| append events | Every message, tool call and result before it is shown; outputs over 8k tokens become blobs with head, tail and an expand handle | E08-S01, E04-S02 |
| build view | Layout and budgets per ADR-005; the prefix is byte-identical between compactions | E08-S02 |
| retrieve | At most 5 items, 3k tokens, in the current turn only; trivial prompts skip | E03-S04 |
| prune, retain, summarise | Deterministic prune first; facts and lessons extracted to memory items; summary capsule on the cheap lane with constraints verbatim, identifier index, "tools remain active" frame; deterministic fallback if the model fails | E08-S03, E06-S07 |
| capsule event | `compaction` event with the covered event range; capsules can be expanded back to raw events | E08-S03 |
| history.search | Hybrid search over capsules and events, capsules ranked first, automation sessions below human sessions; `expand` and `grep` need no model call | E08-S04 |

Daily (03:00 node-local) and weekly capsules are produced by A7 jobs on the background lane; a new session starts from week, day and last-session capsules (about 3k tokens, target) plus retrieval, and does not resume work unless the latest user message asks (E08-S05) [M§2.3].

### 6.6 Fleet-memory promotion

```mermaid
sequenceDiagram
  participant AG as Minion agent
  participant MA as Minion aux
  participant OA as Overlord aux
  participant MB as Other minions
  AG->>MA: remember fleet
  MA->>MA: redact
  MA->>OA: proposal
  OA->>OA: review
  OA->>OA: consolidate
  MB->>OA: pull since
  OA-->>MB: items
```

| Step | Detail | Stories |
|---|---|---|
| remember fleet | `memory.remember(scope=fleet)` writes a node event and a proposal; never a direct write | E13-S02 |
| redact | Secrets, tokens and policy-listed patterns removed; items marked `secret` are never proposed or pushed | E13-S02, E19-S04 |
| review | Accept or reject with a reason (overlord agent within policy); untrusted-content tags kept | E13-S02, E10-S06 |
| consolidate | Dedupe, merge, supersede with `valid_to` and a `supersedes` link; never delete (R2) | E13-S04 |
| pull since | Incremental by fleet-memory version; recall marks fleet items and weights them by scope | E13-S03 |

Ledger events themselves replicate separately and continuously (decision Q5): K8 pushes events after the last acknowledged sequence; withheld (secret) events travel as header plus payload hash so the overlord can still verify the chain (section 7.2).

### 6.7 App Canvas: live frames, overlay and human takeover (R2)

The pane runs on a minion; the owner watches on the overlord dashboard. For a pane on the overlord itself the same steps run without the NATS hop.

```mermaid
sequenceDiagram
  participant AG as Agent
  participant PC as Pane controller
  participant BR as Chromium
  participant MC as Minion core
  participant OC as Overlord core
  participant OA as Overlord aux
  participant DB as Canvas
  participant O as Owner
  AG->>PC: pane.open
  PC->>MC: launch
  MC->>BR: start
  MC-->>PC: CDP pipe
  DB->>OA: watch
  OA->>MC: watch
  MC->>PC: watch
  PC->>BR: screencast
  BR-->>PC: frame
  PC->>PC: mask
  PC->>MC: publish
  MC-->>OA: frame
  OA-->>DB: frame
  AG->>PC: act
  PC->>MC: ledger
  PC->>BR: CDP
  PC-->>DB: overlay
  O->>DB: take over
  DB->>OC: lease human
  OC->>MC: lease
  MC->>PC: lease
  O->>DB: input
  DB->>OC: input
  OC->>MC: input
  MC->>PC: input
  PC->>BR: dispatch
  O->>DB: hand back
  DB->>OC: lease agent
  OC->>MC: lease
  MC->>PC: lease
  PC-->>AG: snapshot
  PC->>MC: reel blobs
```

| Step | Detail | Stories |
|---|---|---|
| pane.open, launch, start, CDP pipe | The core launches Chromium as the agent user with one profile per app, egress by policy, and hands the CDP pipe to A10 (no debugging port) | E16-S01, ADR-007 |
| watch | The dashboard asks its aux (A1) to watch a pane with a profile (`full`, `phone`, `thumb`); overlord aux sends `live.watch` to the minion, renewed every 5 s; frames stop 15 s after the last renewal | E16-S03, E16-S14 |
| screencast, frame, mask | CDP screencast frames (JPEG), acked only after publish; vault-filled fields painted over, frame withheld if a mask box is unknown | E16-S03, E16-S12 |
| publish, frame | `live.publish` on the minion core; plain NATS on `m.<id>.live.frame`, signed by the node key, never JetStream or the outbox; overlord aux pushes it down the existing aux WebSocket to the canvas, newest frame wins | E16-S15 |
| act, ledger, CDP | Tiered driver; the `pane_action` event (with point, box, label, summary) is appended before the CDP call; irreversible actions ask first and show a lock on the canvas | E16-S02, E16-S04, E16-S05 |
| overlay | Same path as frames (minion core, overlord aux) on `m.<id>.live.overlay`; drawn on the transparent layer when the frame clock reaches it; the step timeline lists the same events | E16-S10, E16-S11 |
| take over, lease human | The canvas calls `/core/pane/<node>/<pane>/lease` on the front door (K9), which checks the login's role and sends a realm-signed `live.lease` request; A10 switches the lease and replies with the `lease_change` event id. If the minion does not answer in 5 s the button shows "not taken", nothing changes | E16-S09, E28-S02 |
| input, dispatch | The canvas opens the core input WebSocket (K9) only while the owner holds the lease; K9 signs each batch with `lease_id` and `seq`; A10 drops any batch with a stale `lease_id`, an out-of-order `seq`, or older than 2 s; CDP `Input.dispatchMouseEvent`, `Input.dispatchKeyEvent`, `Input.insertText` | E16-S09 |
| hand back, snapshot | Lease to agent; the agent's next turn gets a fresh snapshot plus the owner's note | E16-S03, E28-S02 |
| reel blobs | Sampled masked frames and 60 s reel manifests as blobs, with a `pane_reel` event; replay redraws the overlay from the `pane_action` events | E16-S13 |

### 6.8 Guardrail edit to signed push

```mermaid
sequenceDiagram
  participant O as Owner
  participant OA as Overlord aux
  participant OC as Overlord core
  participant MC as Minion cores
  O->>OA: edit draft
  OA->>OA: compile, dry-run
  O->>OC: publish
  OC->>OC: validate, test
  OC->>OC: sign
  OC->>MC: push
  MC->>MC: verify, swap
  MC-->>OC: ack hash
```

| Step | Detail | Stories |
|---|---|---|
| edit draft | Structured form (paths, binaries, endpoints, packages, operations, scopes) or raw Cedar for admins; draft not live | E10-S02 |
| compile, dry-run | Form compiles to Cedar; dry-run over recorded actions (R2) | E10-S10 |
| publish | The owner confirms on a core page; scope-widening may need a second approver (R2/R3) | E10-S03, E30-S03 |
| validate, test | Parse, schema check, golden tests; any flipped golden blocks publish and names the case | E10-S03 |
| sign | Bundle `{version, parent, not_before, min_core, policies, schema, tests, sha256s}` signed with the realm key; versions only go up; rollback republishes an old version as new | E10-S03, E10-S04 |
| push, verify, swap | KV `TRELLIS_POLICY` plus broadcast `all.policy.push`; each core checks signature, realm, epoch, higher version, swaps atomically and acks the hash; the dashboard lists nodes not on the latest version | E10-S03 |

---
## 7. Storage design

### 7.1 Principles

1. **The ledger is the source of truth on each node; everything aux stores is a projection** that can be rebuilt by replaying events (E15-S04) [M§1.3]. Rebuild is a tested command (`trellis aux rebuild`).
2. **One writer per file.** The core writes the core files; `trellis-aux` writes `node.db` and `fleet.db`; agents write only their home and workspace.
3. **SQLite everywhere in MVP**, WAL mode. Core files use `synchronous=FULL` (no acknowledged event lost on power loss, E08-S01); projections use `synchronous=NORMAL` because they can be rebuilt [P§14 item 10].
4. **Derived data is not replicated.** Nodes rebuild FTS and vectors locally; vectors carry `(model_id, dim, quantizer, generation)` [M§1.3, M§1.4].

### 7.2 Node store (every install)

| File | Owner | Holds | Stories |
|---|---|---|---|
| `core/ledger.db` | K3 | `events` (hash-chained), `blobs` index, `session_keys` (wrapped data keys for redaction), `outbox`, `launches` | E08-S01, E08-S08, E12-S08 |
| `core/state.db` | K2, K4, K8 | Release slots, last-known-good, probation; active and previous policy bundles; realm pins and highest epoch; credentials metadata; stop flag | E15-S04, E11-S02, E27-S02 |
| `core/vault.db` | K6 | Encrypted secrets, scopes, rotation history | E19 |
| `core/blobs/sha256/ab/cd/<hash>` | K3 | Content-addressed large payloads (tool output over 8k tokens, artifacts, screenshots, bundles) | E04-S02, E12-S07, E16-S04 |
| `aux/node.db` | A5, A7, A6 | Memory items, chunks, FTS5, vectors, capsules index, sessions index, cron jobs, rules, skill lifecycle counters, plugin registry, telemetry spool | E02, E03, E06, E07, E08-S04, E18-S07 |
| Agent home `MEMORY.md`, `USER.md`, `skills/` | agent (writes via tools, each write also a ledger event) | Curated memory and skills, Hermes-compatible | E02-S01..S03 |

**Event and hash chain.** `hash = SHA-256(prev_hash || JCS(header) || payload_hash)`, where `header` is the event without payload and `payload_hash` is the SHA-256 of the encrypted payload. Consequences: (a) `trellis ledger verify` detects any change, removal or reorder (E08-S01); (b) a redaction erases the data key, and the chain still verifies (E08-S08); (c) a secret event can be replicated as header plus `payload_hash` only, so the overlord verifies the minion chain without seeing the content (E03-S03, E13-S01); (d) the overlord anchors each minion's head regularly (E22-S03). Schema in `05-design.md` §3.

**Embedding model.** Local, pinned, versioned (E03-S02). Default chosen in spike M1 between EmbeddingGemma-300M [M§1.4] and an Apache-2.0 or MIT model (nomic-embed-text-v1.5, bge-m3), on recall@k over Trellis history **and** redistribution licence; the PRD requires the licence on record (M§7 Q6). Runs in `trellis-aux` through a native inference addon shipped in the owner-signed platform pack, not in the T2-changeable bundle.

### 7.3 Fleet store (overlord only, in addition to its node store)

| File | Owner | Holds | Stories |
|---|---|---|---|
| `core/registry.db` | K12, K13, K15 | Realm record, epochs, nodes, keys, scopes, revocations, CA serials, join log, principals and roles, approval queue, issued grants, policy versions, release records | E11, E12, E15, E30 |
| `core/jetstream/` | K14 | Streams `CMD`, `EVT`, `MEMSYNC`; KV `TRELLIS_POLICY`, `TRELLIS_PRESENCE`; object store `TRELLIS_BUNDLES` | E12-S05, E12-S07 |
| `aux/fleet.db` | A9 | Replicated ledgers (partitioned by node, verified), work queue, fleet memory items and vectors, change proposals and rollouts, policy drafts, notifications, telemetry for fleet views | E13, E14, E18-S04, E31, E10-S02 |

**JetStream is delivery, not record.** If its store is lost, the overlord rebuilds pending commands from the registry and the work queue, and minions re-push events after their last acknowledged sequence [N§5.2] (E12-S05).

**Scale.** MVP targets (1M chunks per node at p95 at most 200 ms; 1M events searched at p95 at most 500 ms) fit SQLite FTS5 and sqlite-vec with int8 vectors and rescore [M§1.1]. The R2 target of 10M fleet vectors at p95 at most 300 ms (E13-S05) does not fit brute force (1M x 1024 took 101 ms with rescore in the cited benchmark, roughly linear) [M§1.1]. ADR-004 keeps a `VectorIndex` interface and decides at R2 by benchmark between an embedded HNSW index file and Postgres with pgvector on the overlord.

### 7.4 Backup and restore

The overlord backs up `registry.db`, the encrypted realm key, `fleet.db`, the JetStream directory and its own ledger daily to a configured target, encrypted with an owner-held key, with an integrity check after each run (E23-S01). Minion ledgers are already replicated (E23-S03). Restore requires an epoch bump (E23-S02) [N§3]. SQLite files are copied with the online backup API, never by plain file copy.

---

## 8. Fleet channel design

### 8.1 Transport stack

`NATS (JetStream) -> TLS (overlord CA, realm-pinned) -> tsnet (WireGuard)`. Three layers for three threats: WireGuard hides traffic, TLS authenticates the server independent of the tailnet, and the envelope signature protects against a compromised broker account [N§5.3].

### 8.2 Subjects

Adopted from [N§5.3] with one realm per network, so the realm lives in the envelope, not the subject.

```
trellis.v1.m.<minion>.cmd.<kind>    overlord -> minion   stream CMD, work-queue consumer per minion
trellis.v1.m.<minion>.evt.<kind>    minion -> overlord   stream EVT
trellis.v1.m.<minion>.req.<kind>    minion -> overlord   request-reply
trellis.v1.m.<minion>.mem.<kind>    minion -> overlord   stream MEMSYNC (ledger replication)
trellis.v1.all.<kind>               overlord -> all      broadcast (policy.push, sys.revoke, sys.estop)
trellis.v1.sys.realm                overlord -> all      epoch and lease announcements
_INBOX.m-<minion>.>                 replies
KV  TRELLIS_POLICY   policy.current, policy.<version>    read-only to minions
KV  TRELLIS_PRESENCE m-<minion>                          per-key TTL 90 s
OBJ TRELLIS_BUNDLES  <kind>/<name>@<sha256>              bundles, artifacts, T1 objects
OBJ TRELLIS_REELS    <node>/<sha256>                     App Canvas replay frames on demand, 24 h TTL (R2)
trellis.v1.m.<minion>.live.frame.<pane>     minion -> overlord   App Canvas frames (plain NATS, R2)
trellis.v1.m.<minion>.live.overlay.<pane>   minion -> overlord   overlay events (plain NATS)
trellis.v1.m.<minion>.live.watch            overlord -> minion   viewer demand, origin aux
trellis.v1.m.<minion>.live.lease            overlord -> minion   human lease request-reply, origin core
trellis.v1.m.<minion>.live.input            overlord -> minion   human input, origin core
```

`live` subjects are in **no JetStream stream** (the stream filters name `cmd`, `evt`, `mem` only) and have no outbox: a lost frame is replaced by the next one, a lost input batch is refused by the sequence check, and nothing that matters for state rides them; state changes are ledger events that replicate as usual (E16-S15).

Per-minion permissions: publish only to its own `evt`, `req`, `mem`, `live.frame.*`, `live.overlay.*` and JetStream ack subjects; subscribe only to its own `cmd`, `live.watch`, `live.lease`, `live.input`, `all.>`, `sys.realm` and its inbox. No minion sees another's subjects (E12-S05).

### 8.3 Envelope

```
{ v: 1, realm, epoch, msg_id (ULID), sender (node id), seq, ts, kind, origin: "core" | "aux",
  corr_id?, ttl_s?, payload | payload_ref {obj, sha256, size}, sig }
```

`sig` is Ed25519 over the JCS canonical form of every other field, by the sender's node key (minion) or the realm key (overlord). Receivers reject, log and count: unknown `v` major, wrong realm, lower epoch, bad signature, expired `ttl_s`, unknown `kind`, or a privileged kind with `origin: aux` (E12-S06, E11-S02). Unknown errors fail loud with the shared error enum (`05-design.md` §5) [F§3].

### 8.4 Ordering and delivery

- **At-least-once with dedupe.** JetStream publish carries `Nats-Msg-Id = <sender>/<seq>`; the receiver keeps a dedupe table by `msg_id` for 24 h (target), longer than the JetStream window (E12-S05) [N§5.2].
- **Order per stream per sender.** `seq` is monotonic per sender and stream; a receiver that sees a gap asks for a replay from the stream (`EVT`, `MEMSYNC`) or from the registry (`CMD`).
- **Ledger replication** is by event `seq` per node, resumed after the last acknowledged sequence, idempotent insert on the overlord (E13-S01).
- **Large objects** up to 64 MB (target) in the object store, 128 KB chunks, SHA-256 checked on receive (E12-S07).
- **Live traffic is best effort.** Signed like every envelope, but the body is binary next to a signed header that carries its SHA-256 (`05-design.md` §10.1). Caps per pane (targets): 2 MB/s and 20 frames per second out, 60 input batches per second in. Over the cap, K8 drops the oldest frame first and counts it.

### 8.5 Offline outbox

The minion core writes every outgoing envelope to the `outbox` table in `ledger.db` in the same transaction as the event that caused it, publishes in `seq` order on reconnect, and deletes the row on JetStream acknowledgement (E12-S08). Approval requests in the outbox keep their TTL; when it passes, the request is recorded as expired and nothing runs (E05-S07, E29-S02). Telemetry spools separately with oldest-first drop and a counter (E18-S07).

### 8.6 Lease and orphan mode

Every heartbeat reply carries a realm-signed lease `(realm_id, epoch, holder, ttl=90 s)` [N§3]. A minion with no valid lease for 2 x ttl enters orphan mode: last verified policy stays active, events queue, new escalations wait, workspace work continues (E26-S01). The epoch, not the lease, is the authority: a message with a lower epoch is always rejected.

---

## 9. Security model and trust boundaries

### 9.1 Threat assumptions

As PRD 4.1: the model may be adversarial or injected at any time; web pages, tool output, other agents and memory may carry instructions; a minion may be compromised; the broker may be compromised [H§15, P§3.6, N§7]. The real boundaries are the OS user, the sandbox, the network fence and the core.

### 9.2 Trust boundaries

```mermaid
flowchart LR
  subgraph T0 [Owner devices]
    br[Browser]
  end
  subgraph T1 [Node core: root]
    core[trellisd]
  end
  subgraph T2 [Aux: trellis-svc]
    aux[trellis-aux]
  end
  subgraph T3 [Agent users]
    ag[trellis-agent]
    pl[plugins, MCP,<br/>browser]
  end
  subgraph T4 [Other nodes]
    peer[Peer cores]
  end
  ext[Internet,<br/>providers]
  br -- whois --> core
  core -- assertion --> aux
  aux -- core API --> core
  ag -- core API --> core
  ag -- aux bus --> aux
  pl -- stdio --> ag
  core -- envelopes --> peer
  core -- egress --> ext
```

| Boundary | Crossing | Control |
|---|---|---|
| B1 Owner device to front door | HTTPS over the tailnet | `WhoIs` on the connection; login allowlist; roles from K15; core pages for decisions (E30-S01, E17-S04) |
| B2 Core to aux | Proxied requests with a core-signed identity assertion; core API calls back | Peer credentials; per-principal method permissions; privileged kinds core-only (section 4.3) |
| B3 Agent to core | Core API socket or pipe | Peer credentials mapped to launch record; policy on every escalation and egress; no secret values ever returned (E19-S01) |
| B4 Agent to aux | Bus relayed by the core (`bus.attach`/`bus.connect`, 2026-11-21) | Core endpoint identity (uid/SID + launch pid); agent may act only on its own sessions, memory scopes and panes |
| B5 Plugin, MCP, browser to agent | stdio JSON-RPC, CDP pipe held by A10 | Out of process, sandboxed, capability manifest (ADR-008); untrusted-content tagging (E10-S06) |
| B6 Node to node | NATS envelopes | Signed envelopes, realm and epoch fencing, per-minion subjects (E11-S02, E12-S06) |
| B7 Node to internet | Core egress proxy | `NetConnect` policy per principal; secret injection by reference; audit (E05-S05, E19-S02) |
| B8 Release path | Owner-signed artifacts | Trust store in the core; only-up versions; expiry (E25) |
| B9 Owner canvas to pane (R2) | Display: aux WebSocket (frames, overlay). Control: core WebSocket on K9 (lease, input) | Display is low trust: frames are masked in A10 before they leave it, labels drawn as text. Control is human authority: `WhoIs` plus role at K9, realm-signed `live.lease` and `live.input` bound to `lease_id` and `seq`, accepted by A10 only under a human lease (E16-S09, E16-S12, E16-S15) |

### 9.3 Keys

| Key | Held by | Use | Rotation |
|---|---|---|---|
| Owner root key | Owner, offline | Signs the owner release key and trust-store changes | Manual; ceremony documented in `05-design.md` §7 |
| Owner release key | Owner (hardware key or offline file) | Signs core and platform-pack releases; co-signs sensitive T2 approvals (E14-S05) | Yearly (target) |
| Realm key (Ed25519) | Overlord core, encrypted at rest; encrypted backup with owner-held key | Signs commands, leases, policy bundles, grants, approval records, aux releases | Rotation record signed by old and new key, accepted only with a higher epoch [N§4.3] |
| Overlord CA (intermediate; root offline) | Overlord core | 24 h client certificates, NATS server certificate | Intermediate yearly |
| Node key (Ed25519) | Each core (root-only file or DPAPI) | Signs join requests and outgoing envelopes | 90 days, new key signed by old (E12-S03) |
| tsnet node state | Each core | Tailnet identity | Tailscale node key rotation |
| Vault master key | Each core (root-only file or DPAPI machine scope) | Encrypts `vault.db` | On owner command |
| Session data keys | K3, wrapped by the vault master key | Encrypt ledger payloads; erased on redaction | Per session |

### 9.4 Rules that hold the model

1. **Silence is never consent.** Expiry means not taken, task held, banner, `approval_expired` event (E29-S02) [F§2].
2. **Approvals bind to a digest, are single-use and time-boxed** (E05-S07).
3. **Model-based checks may only raise risk** (E10-S09) [N§6.2].
4. **No approval may rest on untrusted text alone** (E10-S06).
5. **Agent T3 changes are refused by the core whatever the approval** (E14-S01).
6. **New minions get `view` and `pause_kill`** (E12-S02).
7. **Secrets never enter agent memory, context, logs or the ledger** (E19).
8. **No secret pixels leave the pane controller.** Vault-filled fields are masked in every frame, replay frame and agent screenshot; an unlocatable mask withholds the frame (E16-S12).
9. **Human input only under a human lease, and only from the core.** Aux and agents cannot grant a human lease or inject input that is recorded as human; a dropped human connection pauses the pane, it never returns control to the agent by itself (E16-S09).
10. **Human keystrokes are not recorded.** The ledger holds "typed N characters into <target>", never the text (E16-S09).

A full threat model (STRIDE per boundary) is a required document before build (PRD 4.1); this section is its frame, not its replacement.

---

## 10. Observability

| Signal | Producer | Path | Consumer | Stories |
|---|---|---|---|---|
| Core heartbeat | K10, every 15 s (target) | `evt.heartbeat` | Fleet view; missed 3 = unhealthy | E18-S02 |
| Traces and metrics | A11 (`pi-telemetry` with a Trellis OTel GenAI mapping, convention version pinned) | Spool in `node.db`, batches over `evt.telemetry` | Overlord fleet views; optional OTLP export plugin (R2) | E18-S01, E18-S07 |
| Content | Ledger only | Replication | History search, trace explorer by `trellis.event_id` | E18-S08, E08-S04 |
| Logs | Core and aux, structured JSON, no user content at INFO and above, full error chains for network errors | Local files; `trellis logs --on <minion>` over the channel | Operators | E18-S06 [F§3] |
| Flight recorder | K10 ring buffer | Core endpoint, works with aux dead | Dashboard download | E15-S07 |
| Cost | A3 per-call `Usage` rows (cache read and write split, billed or estimated) | Events | Budgets, reports | E20-S04, E20-S05 |
| Alerts | A11 rules on events and metrics | A13 | Owner | E18-S05 |

Every span carries `trellis.node_id`, `trellis.core_version`, `trellis.aux_version`, `trellis.context_epoch` and a `trellis.event_id`; never prompts, arguments or results (test) [M§5.1, P§9]. No telemetry leaves the private network (PRD 4.2). Phoenix is Elastic License 2.0 [M§5.2]; it is an optional export target, not a shipped component.

---

## 11. Failure modes and degraded mode

| Failure | Detection | Behaviour | Recovery | Stories |
|---|---|---|---|---|
| Aux crash or hang | Missed aux heartbeats, exit code | Restart with backoff; after budget, flip to last-known-good; then quarantine and alert | Owner or overlord activates a fixed release | E07-S01, E15-S04 |
| Core crash | Boot shim, watchdog | Restart; after 3 failed starts restore `trellisd.lkg` | Owner release | E25-S01 |
| Overlord unreachable | Lease expiry (2 x 90 s) | Orphan mode: keep last policy, queue events, escalations wait, workspace work continues | Automatic on reconnect, outbox drains in order | E26-S01, E12-S08 |
| No policy bundle | Startup check | Workspace only, no network, no escalation | First bundle arrives | E26-S02 |
| Two overlords, same realm | Probe, minion sees two signers | Higher epoch wins; equal epoch: minions read-only and alert | Owner picks one; `promote-standby` bumps epoch | E11-S03, E11-S04 |
| Foreign overlord | Realm mismatch | Ignored and logged; dashboard alert | Owner removes its tag | E11-S03 |
| JetStream data loss | Gap in sequences, store error | Commands rebuilt from registry and queue; minions re-push events | Automatic | E12-S05 |
| Ledger corruption | `ledger verify` (on start and nightly) | Node read-only for new work; alert | Restore from overlord replica | E08-S01, E23-S03 |
| Disk nearly full | Free-space watermark (target 5%) | Stop new tasks, keep ledger writes from a reserved area, alert | Owner frees space; cold segments (R3) | E08-S09 |
| Model provider outage | Error classifier | Retry, fall back per chain, then pause the task (not fail) | Resume on recovery | E20-S01, E20-S02, E26-S04 |
| Runaway agent | Caps, loop guard, budgets | Pause and ask; hard stop at budget | Owner raises or cancels | E20-S03, E20-S05, E04-S04 |
| Revoked minion | Registry flag | Disconnected within 60 s (target); credentials stop renewing | Rejoin as new node | E12-S04 |
| Antivirus block (Windows) | `doctor`: Security-5157, `os error 10013` | Named cause and fix; nothing silently retried forever | Owner adds the rule for the fixed path | E24-S05 |
| Clock skew | `doctor`, envelope `ts` drift beyond 5 min (target) | Warn; ordering uses `seq` and epoch, not time; expiry checks allow the skew window | Fix time sync | E24-S05 |
| Canvas viewer or link slow (R2) | Viewer reports frames behind; K8 live cap | Newest frame wins; quality then fps stepped down; nothing queues | Steps back up after 10 s healthy | E16-S03 |
| Mask box unknown (R2) | `DOM.getBoxModel` fails or scroll moved | Frame withheld, canvas shows "secret on screen" | Next clean frame | E16-S12 |
| Human connection lost during takeover (R2) | Input socket silent 30 s | Lease to paused, banner, agent stays waiting | Owner resumes or hands back | E16-S09 |
| Emergency stop | Signed broadcast or local stop file | New work halted on every node; optional kill of in-flight work; persists until owner clears | Owner clears | E27-S02, E27-S03 |

Degraded state is always visible: a banner naming what is degraded and since when (E26-S03), and a ledger event for every degraded transition (E22-S01).

---

## 12. Architecture decision records

Format: context, options, decision, consequences. Status is Proposed unless marked otherwise.

### ADR-001 Implementation languages

**Status: Accepted, decided by Cheng 2026-11-20.** Requirement: PRD 4.7.

**Context.** The harness has a small, immutable, security-critical core that runs as a service on Linux and Windows and must ship as one signed binary per OS (E15-S03, E24-S03, E24-S06), and a large aux that LLM agents rewrite (E14-S03). Builders are LLM agents on Claude and Gemini.

**Options compared.**

| Criterion | A. Go core + TS aux | B. Rust core + TS aux | C. Rust core + Python aux | D. One language (TS) | E. One language (Python) |
|---|---|---|---|---|---|
| Linux + Windows parity | Strong: `CGO_ENABLED=0` cross-compiles to `windows/amd64` and `linux/arm64`; `x/sys/windows/svc` for services; pure-Go SQLite. Node runs on both | Strong for Rust (MSVC builds must run on a real Windows host; Squads shipped gnu cross-builds only [F§3]) | Python on Windows needs a bundled interpreter plus native wheels per platform [P§15] | Node needs a service wrapper for the core role; SEA is "Stability 1.1, active development" | Same as C for everything |
| Core security | Memory-safe, small dependency tree you can audit; standard crypto in stdlib | Strongest memory and thread safety; also small | Core as B | Core inherits the npm dependency tree and the Node runtime | Core inherits the interpreter and pip tree |
| Tailscale embedding | `tsnet` is Go; official, used in production by Tailscale [N§2 S3] | `tailscale-rs` is an "experimental preview, do not use in production"; `libtailscale` embeds a Go runtime anyway | As B | `libtailscale` binding only | `libtailscale` Python bindings, build reported broken |
| Broker | `nats-server` embeds in-process (`server.NewServer`, in-process connection) | `async-nats` is a client; the server stays a second service | As B | Client only; separate server | Client only; separate server |
| Policy | `cedar-go` v1.9.x: authorizer, all types, schema parsing; schema validator experimental, no partial evaluation, no templates | Reference Cedar (full validator) | As B | Cedar via WASM | Cedar via bindings |
| Self-modification of aux | TS: static types give a fast mechanical first gate (`tsc`), strong test tooling; models write it well [INF] | Same aux as A | Python: dynamic, type checks optional; models write it well | Same as A, but the core is in reach of the same toolchain | Same as C |
| Reuse | Pi `ai`, `agent`, `mcp`, `schema`, `telemetry`, `codemode` directly (Node >= 22.19, checked in each `package.json`) [P§1-P§10]; Hermes formats | As A | Hermes formats; no Pi code | As A | Hermes formats; Pi via RPC only |
| Install size and update | Core one static binary (target at most 80 MB); aux = JS bundle on a pinned Node platform pack | Smaller core; same aux | Python env per platform, the update pain Hermes spends 22k lines on [H§17] | One runtime, but the core updates with it | As C |
| Always-on performance | Go core cheap; one Node process per agent (target at most 120 MB idle) | Similar | Python per agent comparable; GIL limits concurrency per process | Same as A | Same as C |
| Team skill (LLM builders) | Go and TS are both strongly supported; Go's small language suits reviewers [INF] | Rust compile loops cost more iterations for agents [INF] | Mixed | One toolchain | One toolchain |

**Decision.** **A: Go for the core (`trellisd`, `trellis-boot`), TypeScript for everything else** (agent runtime, tools, memory, skills, plugin host, scheduler, dashboard backend and web UI, CLI). Reuse Pi packages where sensible; reuse Hermes formats (SKILL.md, memory files, cron semantics), not Hermes code (PRD R7).

**Why the others lost.** B's advantages (reference Cedar, Rust safety, Squads familiarity) do not outweigh losing in-process `tsnet` and `nats-server`, which would mean either an experimental Tailscale library or depending on the host `tailscaled`, plus a second broker service on every overlord, against the "no third-party service we do not own" lesson [F§3]. C adds Windows packaging pain to B's costs and loses Pi reuse. D and E put the core inside a large runtime and dependency tree, which breaks the small-audited-core requirement (E15-S03).

**Consequences.**
- Two toolchains in CI (Go, Node). The core/aux boundary is a language boundary, which is good for safety: aux code cannot import core internals.
- cedar-go lacks a stable schema validator: publish uses the experimental validator plus mandatory golden tests (E10-S03), and CI also validates bundles with the reference Cedar CLI (spike S5).
- Native addons (embedding inference, SQLite if needed) live in the owner-signed platform pack, outside T2's reach.
- Node version: the active LTS line at build time, pinned in the platform pack; must be at least 22.19 for Pi. Do not depend on Pi Gen 2 (`durable`, `chord`) or on `pi-env`, which depends on them (checked in `packages/env/package.json`) [P§0, P§7].
- Skills stay language-neutral (SKILL.md plus scripts); plugins speak a protocol (ADR-008).

**Evidence checked for this ADR (2026-11-20).** cedar-go README, "Comparison to the Rust implementation" (v1.9.2: no stable schema validator, no partial evaluation, no templates): `pkg.go.dev/github.com/cedar-policy/cedar-go`. Embedding `nats-server` in a Go process (`server.NewServer`, in-process connection, Apache-2.0): `github.com/nats-io/nats-server` and a third-party ADR citing v2.15.1 (secondary). `tailscale-rs` described by Tailscale as an experimental preview not for production, and `libtailscale` as tsnet behind a C wrapper that starts a Go runtime: `tailscale.com/blog/tailscale-rs-rust-tsnet-library-preview`. libtailscale's Python bindings reported broken in June 2025 (secondary: `github.com/daftdoki/research`). Node single executable applications at "Stability 1.1, active development" in v26.13.1: `nodejs.org/docs/latest/api/single-executable-applications.html`. Pi package engines `node >= 22.19.0` and `pi-env` depending on `chord` and `pi-durable`: local `package.json` files at `edfe6b2`. Rows marked [INF] are judgment, not measurement; the footprint targets are checked by spike L1.

### ADR-002 Fleet transport

**Context.** E12-S05 to S08 need durable per-minion queues, request-reply, broadcast, blobs, outbound-only minions, and no loss on a hard power cut. **Options:** NATS JetStream; gRPC bidi; WebSocket with JSON-RPC; MQTT 5; Zenoh; HTTP with SSE [N§5.1]. **Decision:** NATS JetStream, **embedded in the overlord core**, over tsnet, `sync_interval: always`, TLS, signed envelopes, SQLite outbox on minions; registry is the source of truth. **Why others lost:** only NATS covers queues, request-reply, fan-out, KV and object store in one component; gRPC and WebSocket would rebuild durability; Zenoh's replication is less mature [N§5.1]. **Consequences:** the Jepsen 2.12.1 findings make broker data loss a design assumption, not an exception (registry rebuild, re-push) [N§5.2]; `sync_interval: always` caps throughput at a few hundred messages per second, ample for control traffic; spike S8 must pass on Linux and Windows; NATS v2 upgrades ride core releases.

### ADR-003 Policy engine

**Context.** Every tool call, escalation, egress and join needs a deterministic three-way decision under 5 ms p99 (E10-S01). **Options:** Cedar; OPA/Rego; YAML rules; LLM guardrails [N§6.1]. **Decision:** Cedar, evaluated by cedar-go in the core. Outcome mapping: a satisfied `permit` and no satisfied `forbid` = permit; any satisfied `forbid` = forbid; nothing satisfied = **ask**, distinguished by the decision diagnostics (policy ids of the reasons) `[UNVERIFIED field names, spike S5]`. Hard-line list before Cedar. Dashboard form compiles to Cedar; raw tab for admins. **Why others lost:** Rego is more than a control plane needs and slower in the cited benchmark; YAML turns precedence into homemade logic; LLM checks are non-deterministic and may only raise risk [N§6.2]. **Consequences:** aux tool calls pay one local RPC to the core per call (target at most 1 ms added); experimental schema validation (ADR-001 consequence); policy changes are data, so they are T1-class and still human-published (E10-S03).

### ADR-004 Stores

**Context.** Per-node memory, ledger and search on Linux and Windows; a fleet store on an overlord that may be Windows (E24-S08). **Options:** SQLite + FTS5 + sqlite-vec per node with Postgres + pgvector on the overlord [M§1.1]; SQLite everywhere; LanceDB; DuckDB; Qdrant. **Decision:** **SQLite everywhere for MVP** (core files with the pure-Go driver; aux files with Node's built-in `node:sqlite` if its FTS5 and extension loading pass spike X2, else `better-sqlite3` in the platform pack), vectors through a `VectorIndex` interface backed by sqlite-vec. Re-decide the fleet vector index at R2 by benchmark (E13-S05): embedded HNSW file vs Postgres + pgvector. **Why:** a Windows overlord must not need a database server; one file per store means one backup story; Postgres stays the R2 candidate where its joins and HNSW pay off [M§1.1]. **Consequences:** sqlite-vec is pre-v1 with a breaking-change warning, hence the interface [M§8]; projections are rebuildable, so a store format change is a rebuild, not a migration.

### ADR-005 Context algorithm

**Context.** G4, G5, E08: nothing lost, small live context, cache-stable prefix. **Options:** Hermes-style compression (threshold, protected head and tail, iterative summary) [H§6]; Pi compaction entries over a tree log [P§3.2]; MemGPT paging [M§2.1]; **Ledger + Capsule** [M§2.3]. **Decision:** Ledger + Capsule, implemented in A4 on Pi's `transformContext` seam, with Hermes' lessons as rules: deterministic prune first, constraints verbatim, "tools remain active" frame, deterministic fallback summary [M§2.1]. View layout and triggers T0 to T6 as [M§2.3]; working budget `B = min(0.45 x window, 120k)` (target, tunable). **Consequences:** the needle-after-compaction (E08-S06) and prefix-stability (E08-S02) tests are CI gates, not reports; capsule prompts are T1 config, so agents can improve them through the normal pipeline.

### ADR-006 Update and rollback

**Context.** E15-S04, E25: agents must not ship a core; aux must roll back by itself; Hermes spends about 22k lines updating the code that runs the updater [H§17]; antivirus rules are keyed to the executable path [F§3]. **Options:** in-place self-update (Hermes); package manager only; A/B slots with a supervisor (chosen for aux); fixed-path core with a boot shim (chosen for core); TUF in full. **Decision:** three artifact kinds with separate signers: **core** (owner release key only), **platform pack** (Node runtime and native addons; owner release key only), **aux bundle** (realm key plus an approval record; owner co-signature for sensitive scopes). Aux: two slots, atomic pointer, last-known-good, probation, rollback within 60 s (target). Core: staged by the core, swapped by `trellis-boot` at the **same path**, `trellisd.lkg` kept, restored after 3 failed starts. Metadata is TUF-style (only-up versions, expiry, `min_core`, target hashes) without TUF's full role set in MVP [M§3.2]. **Consequences:** rollback is always "publish a higher version pointing at old content"; the boot shim is the one piece updated only by reinstall, so it must stay tiny; Windows replaces a running exe by renaming it first (`[UNVERIFIED with Defender on, spike W2]`).

### ADR-007 Embedded browser and App Canvas (R2)

**Context.** E16: drive third-party web apps, show them live, allow human takeover. v0.2 adds Cheng's App Canvas (2026-11-20): show the running app and the agent's actions on it, replay them, take over on the same surface, see all running apps on one board; "if too difficult, use something like a browser-use or computer-use display".

**Part 1, where the browser runs.** **Options:** Tauri webview; Electron; iframe; server-side Chromium with CDP; virtual desktop [M§4.1]. **Decision:** server-side Chromium per pane, launched by the core as the agent user with one profile per app, CDP over `--remote-debugging-pipe` held by the pane controller A10 (no debugging port at all), control lease in A10. **Why others lost:** webviews lack CDP or cannot embed as panes; iframes are refused by many sites and cannot host WebMCP; Electron implies a desktop shell, a PRD non-goal [M§4.1].

**Part 2, how the owner sees it (new in v0.2).** The canvas is the primary design, not the fallback: the browser is already server-side and CDP gives frames, coordinates and input, so a computer-use style desktop is needed only for apps that are not web pages.

| Criterion | A. CDP screencast to an HTML canvas (chosen) | B. Video stream (WebRTC or H.264 of a headed browser) | C. VNC/RFB of a headed browser on a virtual display | D. Screenshot polling |
|---|---|---|---|---|
| Runs with headless Chromium | Yes | No: needs a headed browser on a display, or tab capture through an extension | No: needs a display server per pane | Yes |
| Bandwidth at 1280 px | About 0.6 to 1 MB/s at 12 fps, JPEG per changed frame `[UNVERIFIED, spike B2]` | Lowest (inter-frame coding) | Medium (tile updates) | Highest per useful frame |
| Latency | Frame per repaint, acked; target at most 500 ms | Lowest | Low | Poll period |
| Overlay alignment | Exact: frame metadata gives viewport size, scale and scroll in the same CSS pixels as CDP boxes | Needs a separate clock and coordinate mapping | Screen pixels; needs CDP anyway for targets | As A |
| Secret masking | Per frame in A10 before it leaves (decode, paint, encode) | Must mask before the encoder; frame access is inside the encoder pipeline | Must mask inside the VNC server or proxy | As A |
| Replay and audit | Sampled JPEG frames, one per action moment, content addressed | Seekable video, but evidence per action needs frame extraction | Needs a recorder | As A |
| Extra processes and attack surface | None | Encoder, WebRTC stack | Display server and VNC server per pane | None |
| Linux and Windows parity | Same Chromium API on both | Encoders and capture differ per OS | Windows has no equivalent of a per-user virtual display | Same |
| Dashboard decoder | `createImageBitmap` on JPEG | WebRTC peer | noVNC-style RFB client | Same as A |

**Decision.** A. A10 reads `Page.startScreencast` frames, masks them, and streams them over non-durable `live` subjects and the existing aux WebSocket to an HTML `<canvas>`; a transparent second canvas draws the overlay from `pane_action` events; a sampled set of masked frames goes to the blob store for replay. Human takeover uses the same canvas, with input forwarded as CDP `Input.*` events. **B** stays the option if spike B2 shows bandwidth is the problem (R3, measured, not assumed). **C** is used only as the *source* for non-web apps (below), never for web panes. **D** is used for board tiles (about 1 fps), where it is cheaper than a second screencast.

**Fallback, one viewer and two sources.** For non-web or one-big-canvas apps (E16-S08), the frame source is a virtual desktop instead of Chromium, behind the same `FrameSource` interface. Linux: TigerVNC `Xvnc` per desktop pane as the agent user, RFB over the launch pipe (`-inetd`), A10 as the RFB client converting updates to the same JPEG frames and canvas input to RFB events; agent tools in the computer-use style (screenshot, click, type, key, scroll). Windows: a separate non-admin desktop for the agent user, mechanism open (hidden desktop with window capture, a loopback remote-desktop session, or a VM with VNC inside) `[UNVERIFIED approach, spike B3]`. Overlay, timeline, replay, lease and audit are unchanged.

**Security (unchanged rules plus canvas rules).** CDP and RFB over pipes only; frames and input pass only through A10; frames are masked before they leave A10 and withheld if a mask cannot be placed; display rides the aux WebSocket (low trust), control (lease, input) rides a core WebSocket on K9 with realm-signed messages, accepted only under a human lease; human keystrokes are never stored (section 9.4 rules 8 to 10).

**Consequences.** Passing the pipe from a launched process to A10 needs fd passing on Linux and handle duplication on Windows `[spike B1]`; Chromium, Xvnc and libjpeg-turbo are in the platform pack, not T2. The core grows by the K9 lease and input endpoint and the K8 live relay (estimate at most 800 lines, inside the section 4.3 budget). Every frame transits the overlord, so its bandwidth scales with viewers, not with panes (frames flow only while watched). Masking adds one decode and encode per frame with a secret field in view `[UNVERIFIED cost, spike B2]`. Agent processes must not reach the pane's display server or browser process: separate pid namespace and no X socket in the agent sandbox `[spike B4]`.

**Note, tier 0 API read (PRD v0.5, E16-S19 to S21, R3, 2026-11-23).** The driver may replay a read operation learned from the pane's own CDP `Network` events. Tier 0 never launches a browser and never holds session values: the request goes through K6 `net.request` (policy, audit, redaction), and the core attaches cookies from the pane profile, so they are never in aux, context or ledger. GET and GraphQL queries only; on drift or auth failure the step falls through to tier 1. Third-party tools that launch their own Chrome (for example api-anything) are not used (`docs/27-research-api-anything.md`).

### ADR-008 Plugin isolation

**Context.** Hermes plugins run in-process with full trust [H§4, H§21.8]; E02-S06, E02-S07 require isolation and capability declarations. **Options:** in-process with a permission API; worker threads; out-of-process over a protocol; WASM components. **Decision:** bundled first-party plugins run in-process (TypeScript `register(ctx)`); every other plugin runs **out of process** as the owning principal's OS user under the sandbox, speaking **JSON-RPC 2.0 over stdio**, one JSON object per line (Pi RPC framing) [P§3.5]. MCP servers use the same launcher. The manifest declares tools, hooks, providers, network endpoints and file scopes; undeclared use is denied by the sandbox and by egress policy, which identifies the plugin by its launch record. A plugin crash does not crash the agent. **Consequences:** plugins can be written in any language; per-call overhead is a local pipe round trip (target at most 2 ms); hook interceptors in plugins carry deadlines and declared fail modes (E07-S03).

### ADR-009 Tailnet attachment

**Context.** Identity must come from Tailscale, never a header [N§1]; a local process can use the machine's tailnet IP, and the Linux `tailscaled` socket is world-writable on this host [N§4.5, N§7.1]. **Options:** use the host `tailscaled` through LocalAPI; embed `tsnet` in the core. **Decision:** embed `tsnet`: each install is its own node with core-only state; overlord listeners exist only on that node; minions dial out through it. **Consequences:** no dependency on the host's Tailscale install or its LocalAPI permissions on Windows `[UNVERIFIED]`; one extra tailnet device per install; the install line carries a single-use, pre-tagged auth key for the tsnet node; discovery and tag checks of [N§2] apply unchanged to tsnet nodes; the host's own Tailscale stays as it is (E34-S01).

---

### ADR-009 addendum: measured footprint (spike T060, 2026-11-22)
tsnet (v1.104.7) plus in-process nats-server (v2.15.3) add about 25.6 MiB (Linux) and 22.9 MiB (Windows) to a
stripped binary, putting `trellisd` at about 39 MiB, under the 80 MB target. Start: NATS ready in 30 ms, tsnet
backend up in about 175 ms; idle RSS with both about 38 MiB. Using the host's own `tailscaled` through LocalAPI was
checked (8.2 MiB) and rejected: it shares the machine's node key and depends on the host's Tailscale setup. Both
ADRs stand. Detail: `specs/006-m2-the-fleet/spike-t060.md`.

## 13. Traceability: epics to components

| Epic | Core | Aux | Flows |
|---|---|---|---|
| E01 CLI and dashboard | K7, K9 | A1, A2, A12 | 6.2 |
| E02 Memory, skills, plugins | K1, K3 | A5, A6 | — |
| E03 External memory | K3 | A5 | 6.5 |
| E04 Tools | K4, K6 | A3 | 6.5 |
| E05 Profile, OS user, workspace | K1, K4, K5, K6 | A3 | 6.3 |
| E06 Chat, cron, models | K6 | A3, A7, A2 | — |
| E07 Always-on, hooks, workflows | K0, K1 | A7 | — |
| E08 Immutable context | K3 | A4, A5 | 6.5 |
| E09 Discovery | K8, K12 | — | 6.1 |
| E10 Guardrails | K4, K15, K8 | A9, A2 | 6.8 |
| E11 One overlord | K12, K8 | A2 | 6.1 |
| E12 Join and channel | K8, K13, K14 | — | 6.1, 6.2 |
| E13 Fleet memory | K8, K3 | A5, A8, A9 | 6.6 |
| E14 Self-modification | K2, K11, K15 | A8, A9 | 6.4 |
| E15 Agents, core/aux | K0-K11 | A3 | 6.4 |
| E16 Embedded web app and App Canvas | K1, K3, K6, K8, K9 | A1, A2, A10 | 6.7 |
| E17 UI/UX | K9 | A2, A12 | — |
| E18 Observability | K10 | A11 | — |
| E19 Secrets vault | K6 | — | — |
| E20 Failover, budgets, limits | K6 | A3 | — |
| E21 Eval gate | K11 | A8, A9 | 6.4 |
| E22 Audit ledger | K3, K5 | A9 | 6.3 |
| E23 Backup and restore | K12, K3 | A9 | — |
| E24 Install, doctor, multi-OS | K0, K1, K9 | A12 | 6.1 |
| E25 Release channel | K0, K2, K15 | A9 | 6.4 |
| E26 Offline and degraded | K4, K8 | A2 | — |
| E27 Kill switch | K10, K8 | A2, A12 | — |
| E28 Steering and takeover | — | A3, A10 | 6.7 |
| E29 Notifications, inbox | K15 | A13, A6 | 6.3 |
| E30 Multi-user access | K9, K15 | A2 | — |
| E31 Work queue | K8 | A8, A9 | 6.2 |
| E32 MCP | K1, K4 | A6 | — |
| E33 Extension catalog | K2 | A6, A9 | — |
| E34 Hermes coexistence/import | K1 | A5, A6 | — |

---

## 14. Spikes that gate build cards

Each runs on real Linux and Windows hosts with default antivirus on; a cross-build does not count [F§3]. N S1 to S8 are from [N§10].

| Spike | Question | Pass condition | Gates |
|---|---|---|---|
| N S1, S2 | Tag visibility and `WhoIs` correctness, now on tsnet nodes | Correct node, tags, login on both OSes | E09-S01, E12-S01 |
| N S3 | Revoke-and-kick with the in-process authenticator | Disconnected within 60 s | E12-S04 |
| N S4 | API retag pending to minion without re-auth | Connectivity kept, new grants apply | E12-S01 |
| N S5 | cedar-go permit, forbid and no-match via diagnostics; reference CLI validation in CI | 20 golden cases separate ask from deny | E10-S01, E10-S03 |
| N S6 | Epoch fencing against a clone | Older overlord demotes within 60 s | E11-S03 |
| N S7 / W1 | Windows broker pipe, WFP per-user fence, Job Objects with Defender and Bitdefender | Agent cannot connect out; core can | E05-S03, E05-S10 |
| N S8 | JetStream `sync_interval: always` under hard power cut, Linux and Windows | No acknowledged command lost | E12-S05 |
| W2 | Core self-replace at a fixed path on Windows with Defender on; AV rule survives | Boot shim swaps and restores LKG | E25-S01, E24-S03 |
| L1 | Footprint: core binary size, core RSS, idle agent RSS | Within section 3.5 targets or targets revised | E15-S03 |
| X1 | `pi-ai` providers with base URL on the core socket (Unix socket and named pipe) for Anthropic and OpenAI-compatible | Streaming and tool calls pass the shared suite | E06-S06, E19-S02 |
| X2 | `node:sqlite` FTS5, extension loading (sqlite-vec) on both OSes | Hybrid query works; else fall back to `better-sqlite3` | E03-S01 |
| M1 | Embedding model: recall@k on Trellis-like history and licence | Model chosen with licence recorded | E03-S02 |
| B1 (R2) | CDP pipe handed from launcher to pane controller on both OSes | Pane driven with no debugging port | E16-S01 |
| B2 (R2) | Screencast on headless Chromium, Linux and Windows: fps, latency, bandwidth per profile, mask cost, replay MB per busy hour, over a real tailnet and a phone | `full` at least 10 fps and at most 500 ms; mask at most 15 ms per frame; replay at most 100 MB per busy hour; else revisit option B | E16-S03, E16-S12, E16-S13 |
| B3 (R3) | Windows desktop source for a non-admin agent user: hidden desktop with capture, loopback remote-desktop session, or VM with VNC; with Defender and Bitdefender on | Frames and input work without admin rights at runtime; mechanism recorded | E16-S16 |
| B4 (R3) | Linux `Xvnc -inetd` launched as the agent user; agent sandbox cannot reach the X socket or the pane's processes | RFB over the pipe works; a direct XTest call from the agent sandbox fails | E16-S08 |

*End of architecture v0.2.*
