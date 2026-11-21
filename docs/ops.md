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
