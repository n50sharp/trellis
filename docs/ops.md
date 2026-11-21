# Trellis Core Operations

## Audit Query and Export (`ledger.query`, `audit.export`)

Reference: `docs/spec/05-design.md` section 2.2, `docs/spec/01-prd.md` story E22-S02, `schema/v1/core-api.json`.

### Permissions

| Method | Allowed Principals | Notes |
|---|---|---|
| `ledger.query` | `aux` (`X`), `agent:<id>` (`G`), `admin` (`A`) | Agent callers may only query their own `agent_id` / principal; requesting another agent returns `E_FORBIDDEN`. |
| `audit.export` | `admin` (`A`) | Admin-only export; other principals receive `E_FORBIDDEN`. |

### Filter and Paging Parameters

Both `ledger.query` and `audit.export` return events ordered ascending by `seq` and accept the following filters:

| Field | Type | Description |
|---|---|---|
| `actor` | `string` | Filter by ledger `principal` (e.g. `"agent:coder"`, `"aux"`, `"admin"`, `"core"`). |
| `types` | `string[]` | Filter by one or more v1 event kinds (e.g. `["escalation", "approval_decided", "grant_used"]`). |
| `agent_id` | `string` | Filter by agent ID (normalized across `<slug>` and `agent:<slug>`). |
| `session_id` | `string` | Filter by session ID. |
| `since` | `string` | Inclusive lower timestamp bound in **RFC 3339** / RFC 3339Nano UTC (e.g. `"2026-11-21T12:00:00Z"`). |
| `until` | `string` | Inclusive upper timestamp bound in **RFC 3339** / RFC 3339Nano UTC. Must not precede `since`. |
| `after_seq` | `int64` | Paging cursor: return only events with `seq > after_seq`. |
| `limit` | `int` | `ledger.query`: page size, defaults to and capped at `500` (`MaxReadLimit`). `audit.export`: maximum records to export (`0` exports all matching records). |
| `event_ids` | `string[]` | (`ledger.query` only) Exact match on event UUIDv7 identifiers. |

`ledger.query` returns `{ events, next_after_seq, has_more }`.

### `audit.export` Formats and Output Fields

`audit.export` accepts `format`:
- `"json"` (default, also accepts `"jsonl"`): newline-delimited JSON objects (JSON lines).
- `"csv"`: RFC 4180 CSV with a header row.

Every exported record uses the fixed column set:

| Column | Source | Description |
|---|---|---|
| `seq` | `events.seq` | Monotonic per-node sequence number. |
| `ts` | `events.ts` | UTC event timestamp (RFC 3339Nano). |
| `kind` | `events.kind` | Event kind (`schema/v1/events.json`). |
| `actor` | `events.principal` / `payload.audit.actor` | Principal that triggered or appended the event. |
| `os_user` | `payload.audit.os_user` / `payload.os_user` | OS account name associated with the action, if recorded. |
| `agent_id` | `events.agent_id` / `payload.agent_id` | Agent identifier, if any. |
| `session_id` | `events.session_id` / `payload.session_id` | Session identifier, if any. |
| `digest` | `payload.audit.action_digest` / `payload.digest` | Canonical SHA-256 action digest (`sha256:...`), if any. |
| `summary` | derived | Single-line summary of key event fields (redacted). |

In `"json"` (JSON lines) format, each line also includes `payload` as a JSON value (`"[encrypted]"` when `key_id` is set, omitted if the event has no inline payload).

`audit.export` returns `{ format, count, blob_ref?, data? }`:
- `blob_ref`: content-addressed `sha256:...` reference in the core blob store (populated whenever `Server.Blobs` is configured).
- `data`: inline export payload when the output is at most 1 MiB.

### Redaction and Filter Index

- **Redaction**: `ledger.query` and `audit.export` pass payloads, summaries, and serialized output through `Server.Redact` (vault secret filter), keeping secret values redacted as `[redacted:<name>]`. Encrypted payloads (`key_id` set) are never emitted as plaintext.
- **Filter Index**: Queries use a rebuildable sidecar SQLite index (`<ledger>.index.db`) indexed by `(kind, principal, seq)`, `(kind, seq)`, `(principal, seq)`, `(ts_ns, seq)`, `(agent_id, seq)`, and `(session_id, seq)`. If the index file is missing, stale, or corrupt, it is automatically rebuilt from `ledger.db` without modifying `ledger.db` or affecting `ledger.verify`.

## Core endpoints (aux and admin)

`trellisd serve` opens two endpoints on the same core.v1 server (docs/spec/05-design.md section 2.1):

| Endpoint | Flag | Default | Who may connect | Principal |
|---|---|---|---|---|
| aux | `--socket <path>` (Linux) / `--pipe <name>` (Windows) | required | Linux: the daemon's own uid (socket mode 0600). Windows: the daemon's SID and SYSTEM (pipe DACL). | `aux` |
| admin | `--admin-socket <path>` (Linux) / `--admin-pipe <name>` (Windows) | `/run/trellis/core/admin.sock` / `\\.\pipe\trellis-core-admin`, opened by default only when serve runs as root / Administrator | Linux: peer uid 0 only (socket mode 0600; any other uid gets `E_FORBIDDEN` before a method runs). Windows: Administrators (elevated token) and SYSTEM only, DACL `D:P(A;;GA;;;SY)(A;;GA;;;BA)`. | `admin` |

Give one admin flag, not both. An explicit admin endpoint that cannot be opened stops serve; the default one is
logged and skipped. Admin-only methods (`approvals.*`, `audit.export`, `budget.set`, `secret.put|rotate|revoke`,
`stop.set|clear`, `release.stage|activate|rollback|quarantine`, `ledger.redact`) answer `E_FORBIDDEN` on the aux endpoint, so a compromised aux or
agent cannot approve its own escalation. The admin endpoint can also read `blob.get` (blob_refs in an audit
export) and `budget.status`. A client that must act as admin (approvals, audit export, budget set) connects
to the admin endpoint directly, as root / elevated; the same calls relayed through the aux arrive as `aux` and
are refused.

## Escalations and budgets

Spec: `specs/005-m1-agent-works-unattended/plan.md` decisions 2 to 4 and 6; architecture K5 and K6.

### Escalations (`escalate`, `approvals.*`)

An agent asks for one of four typed operations; it never sends a shell string.

| op | what the helper runs (Linux) | risk |
|----|------------------------------|------|
| `fs.write_outside` | built-in: writes `content` to the absolute `path` (temp file + atomic rename, mode 0600). Refused under the agent homes (`--homes-dir`) and workspaces (`--workspaces-dir`), through any symlink, or onto a non-regular file. | medium |
| `service.restart` | `/usr/bin/systemctl restart <name>` | medium |
| `pkg.install` | `/usr/bin/apt-get install -y --no-install-recommends -- <name>[=<version>]` with `DEBIAN_FRONTEND=noninteractive` | high |
| `exec.raw` | `argv` as given; `argv[0]` must be an absolute path (no PATH search) | critical |

Policy decides each request: `forbid` refuses it, `permit` runs it at once, `ask` parks it for the owner.
`exec.raw` **always asks**: the broker never self-approves it, whatever the policy says, because an arbitrary
binary cannot be bounded by a pattern. Parked requests expire after `ttl_s` (default 15 minutes, max 24 hours);
silence never approves.

Approved actions run in `trellisd helper`, a child process the core starts from its own executable (root on
Linux; LocalSystem on Windows once T043b lands, until then every op on Windows fails with `E_UNAVAILABLE`). The
helper reads the grant over stdin, re-verifies its signature, node, expiry and single use against the trust
store, re-resolves and re-hashes the binary, recomputes the action digest and only then runs argv with a fixed
environment (`PATH`, `LANG=C`, `LC_ALL=C`; nothing inherited), a timeout (60 s by default, 90 s for
`service.restart`, 300 s for `pkg.install`) and stdout and stderr capped at 64 KiB each (a truncated stream
ends with `[trellis: output truncated at 65536 bytes]`). The transcript (OS user, pid, exe, exit code, output)
is stored as blobs and recorded in `grant_used`.

State (all under `--state-dir`, default the directory holding the ledger):

| path | contents |
|------|----------|
| `approval.key` | node approval key (Ed25519 seed; vault directory permissions, owner only) |
| `broker/requests.json` | parked and finished requests (survive a restart; a run cut by a crash is marked failed) |
| `broker/used_grants.json` | grants the broker consumed (replays refused after restart) |
| `broker/trust.json` | public approver keys the helper verifies grants with (rewritten at start) |
| `broker/helper_used_grants.json` | the helper's own single-use table |

Approving: the owner calls `approvals.list`, `approvals.show <id>` and `approvals.decide {id, decision:
approve|deny, reason}` on the admin endpoint. Once the T047 CLI exists this is `trellis approvals list` /
`trellis approvals approve <id>` / `trellis approvals deny <id> --reason ...`; until then use the core API
directly. Agents can neither decide nor see other agents' requests.

### Budgets

`trellisd serve --core-config <file>` (default `/etc/trellis/core.toml`, Windows
`C:\ProgramData\Trellis\config\core.toml`; a missing file means no limits, a malformed `[budget]` table stops
the core from starting):

```toml
[budget]
timezone = "Europe/Paris"   # IANA name; default UTC
agent_daily_usd = 5.0       # default daily limit per agent; 0 or absent = unlimited
node_monthly_usd = 100.0    # node limit per local month; 0 or absent = unlimited

[budget.agents]             # per-agent daily limits
coder = 2.5
```

Totals are summed from `usage` events in the ledger. At 80 percent the core records `budget_state warning`
once; at 100 percent it records `stopped` and the egress proxy answers new model `net.request` calls with
`E_CAP_REACHED`. In-flight calls, parked approvals and the helper are never cancelled by a budget. Limits
changed with `budget.set` are kept in `<state-dir>/budget.json` and win over the config file; `budget.status`
shows the totals and states.
