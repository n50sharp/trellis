# Trellis Harness: Detailed Design (v0.2)

| Field | Value |
|---|---|
| Version | v0.2 |
| Date | 2026-11-20 |
| Status | Draft for Cheng review; follows `03-architecture.md` v0.1 (ADR-001 Accepted: Go core, TypeScript aux) |
| Author | ChiefEngineer (kanban `t_4af2ac00` for v0.1, `t_6699d192` for v0.2) |
| Changelog | v0.2 (2026-11-20): App Canvas (E16, R2): section 10 (live envelope, frame, overlay, watch, lease, input, dashboard sockets, replay storage); `live.*` core methods; `pane_*` event kinds; live fleet kinds; `retention.toml` pane keys. Follows `03-architecture.md` v0.2. v0.1: first draft |

**Scope.** The contracts builders code against: the core API that aux uses (section 2), the data model (section 3), fleet message types (section 4), errors (section 5), module interfaces (section 6), signing formats (section 7), config files (section 8), repository layout (section 9) and the App Canvas wire messages and replay format (section 10, R2). Component ids (K0 to K15, A1 to A13) are from architecture section 5. Every contract here is **v1**: changes are additive only (E15-S05); a breaking change is a new major version that runs beside v1 until no caller uses it.

---

## 1. Conventions

- **Ids.** `ULID` for message ids and task ids; `UUIDv7` for event ids; node ids `n-<ulid>`, minion ids `m-<ulid>`, agent ids `a-<slug>`. Hashes are lowercase hex SHA-256 with a `sha256:` prefix.
- **Canonical JSON.** RFC 8785 (JCS) wherever bytes are hashed or signed.
- **Time.** `ts` fields are RFC 3339 UTC with milliseconds. Ordering never depends on time; it depends on `seq` and epoch.
- **Sizes and caps.** Every list response is paged (`cursor`, `limit` at most 500). Every text field has a byte cap stated in its schema.
- **Schemas.** JSON Schema 2020-12 files under `schema/v1/`, the single source for both Go and TypeScript types (Go via code generation, TS via `pi-schema` builders or generated types). Contract tests run each side against the real peer, never a fake [F§3].

---

## 2. Core API (`core.v1`)

### 2.1 Transport and identity

| Item | Linux | Windows |
|---|---|---|
| Endpoint per caller | `/run/trellis/core/<principal>.sock` (mode 0600, owned by the principal's user) | `\\.\pipe\trellis-core-<principal>` (DACL: that user's SID and SYSTEM) |
| Caller identity | `SO_PEERCRED` uid and pid, pid checked against the launch record (pidfd) | Client token SID and `GetNamedPipeClientProcessId`, checked against the launch record (process handle) |
| Admin CLI | root, via `/run/trellis/core/admin.sock` (0600 root) | Administrators, via `\\.\pipe\trellis-core-admin` |

Framing: JSON-RPC 2.0, one JSON object per line, LF only (no `readline` splitting on U+2028 [P§3.5]). Three exceptions use HTTP/1.1 on the same endpoint: `net.request` (egress), `blob.get` / `blob.put` (streams) and `live.publish` (binary App Canvas messages, section 10). The server rejects any request whose method is not allowed for the caller's principal type with `E_FORBIDDEN`.

Principal types: `aux` (the `trellis-aux` process), `agent:<id>`, `plugin:<id>@<agent|node>`, `mcp:<id>@<agent>`, `gate`, `admin` (local root or Administrator), `human:<login>` (only via front-door core pages, never over a socket).

### 2.2 Methods

Permission column: **X** = aux, **G** = agent (own resources only), **P** = plugin or MCP (only what its manifest declares), **A** = admin. All methods are idempotent when called with the same `request_id`.

| Method | Params (main) | Result | Perm | Stories |
|---|---|---|---|---|
| `core.hello` | `client_version`, `api: ["core.v1"]` | `core_version`, `api_versions`, `node_id`, `role`, `principal` | X G P A | E15-S05 |
| `health.ping` | `loop_seq`, `status` | `ok` | X G | E07-S01 |
| `ledger.append` | `events[] {kind, session_id?, turn_id?, payload | blob_ref, sensitivity}` | `[{event_id, seq, hash}]` | X G | E08-S01 |
| `ledger.read` | `from_seq`, `limit`, `filter {kinds, session_id, agent_id}` | `events[]` (decrypted for the caller's scope) | X G(own) A | E08-S04 |
| `ledger.query` | `event_ids[]` | `events[]` | X G(own) A | E08-S04 |
| `ledger.subscribe` | `from_seq`, `filter` | stream of events | X | E01-S02 |
| `ledger.head` | — | `seq`, `hash` | X G A | E22-S03 |
| `ledger.verify` | `from_seq?` | `ok`, `first_bad_seq?` | X A | E08-S01 |
| `ledger.redact` | `event_id`, `reason` | `tombstone_event_id` | A, human via core page | E08-S08 |
| `blob.put` (HTTP PUT) | body, `Content-Type` | `sha256`, `size` | X G P | E04-S02 |
| `blob.get` (HTTP GET) | `sha256`, `range?` | body | X G(own) P(own) A | E04-S02 |
| `policy.decide` | `principal`, `action`, `resource {type, id, attrs}`, `context` | `decision: permit|forbid|ask`, `policy_ids[]`, `bundle_version` | X G | E10-S01 |
| `policy.status` | — | `bundle_version`, `bundle_hash`, `source: fleet|none`, `overrides` | X G A | E10-S03 |
| `escalate` | `op`, `args`, `cwd`, `justification`, `ttl_s` | `escalation_id`, `state: running|pending|denied`, `reason?` | G | E05-S06 |
| `escalation.status` | `escalation_id` | `state`, `result? {exit_code, stdout_ref, stderr_ref}`, `grant_id?` | G X | E05-S07 |
| `net.request` (HTTP) | Any method and path under `/egress/<profile>/...`; headers `X-Trellis-Secret`, `X-Trellis-Purpose` | Upstream response, streamed | G P X | E19-S02, E05-S05 |
| `secret.list` | `scope?` | `[{name, scope, created, rotated, last_used}]` (never values) | X G(own) A | E19-S03 |
| `secret.put`, `secret.rotate`, `secret.revoke` | `name`, `scope`, value via core page or admin socket only | `ok` | A, human | E19-S03 |
| `proc.launch` | `kind: agent|plugin|mcp|browser`, `owner_agent`, `manifest_ref`, `argv`, `caps` (no bus param; see `bus.attach`) | `launch_id`, `endpoint` | X | E05-S01, E02-S07 |
| `bus.attach` | `agent`, `launch_id` | `ok`; then the connection is a raw relay to that agent's `bus.connect` connection | X | E05-S01, E27-S01 |
| `bus.connect` | none (caller is `agent:<id>` on its own endpoint) | `ok`; then the connection is a raw relay to aux | G(own) | E05-S01, E27-S01 |
| `proc.signal` | `launch_id`, `signal: pause|resume|stop|kill` | `ok` | X A | E27-S01 |
| `proc.list` | `filter` | launch records | X A | E18-S03 |
| `profile.create` | `agent_id`, `template?` | `os_user`, `home`, `workspace` | X (after human or policy approval) | E05-S01 |
| `profile.delete` | `agent_id`, `purge: bool` | `archive_ref` | X (approval required) | E05-S08 |
| `fleet.send` | `to: overlord|<minion>|all`, `kind` (non-privileged only), `payload | payload_ref`, `ttl_s?` | `msg_id`, `queued: bool` | X | E12-S05 |
| `fleet.request` | `kind`, `payload`, `timeout_s` | reply payload | X | E12-S05 |
| `fleet.subscribe` | `kinds[]` | stream of verified envelopes (payload only, with sender and kind) | X | E12-S05 |
| `fleet.status` | — | `role`, `overlord {node, realm, epoch}`, `lease_expires`, `orphan: bool`, `outbox_depth` | X G A | E26-S01 |
| `release.status` | — | `core_version`, `platform_version`, `slots {a, b}`, `current`, `lkg`, `probation?` | X A | E25-S03 |
| `release.stage`, `release.activate`, `release.rollback`, `release.quarantine` | `release_ref` | `state` | A, overlord command | E15-S04, E15-S06 |
| `gate.run` | `kind: t1|t2`, `candidate_ref` | `run_id` | X | E21-S01 |
| `gate.report` | `run_id` | `result: pass|fail`, `checks[]`, `bound_hash` | X | E21-S01 |
| `stop.status` | — | `local`, `fleet`, `since`, `by` | X G A | E27-S02 |
| `stop.set` | `scope: node|fleet`, `kill_inflight` | `ok` | A, human, overlord agent for `node` scope on alert rules (decision Q8) | E27 |
| `stop.clear` | `scope` | `ok` | human (owner), A for `node` | E27-S02 |
| `telemetry.flight_recorder` | — | `blob_ref` | X A | E15-S07 |
| `identity.verify_assertion` | `assertion` | `login`, `roles`, `expires` | X | E30-S01 |
| `sign.verify` | `artifact_ref`, `kind` | `valid`, `signer`, `bound_hash` | X | E14-S07 |
| `live.publish` (HTTP POST, R2) | live header (section 10.1) without `sig`, binary body | `ok`, `dropped: bool` (cap or offline) | X | E16-S15 |
| `live.subscribe` (R2) | `kinds[]` from `watch`, `lease`, `input` (pane node) or `frame`, `overlay`, `withheld` (overlord) | stream of verified live messages | X | E16-S15 |
| `live.reply` (R2) | `corr_id`, `payload` | `ok` | X | E16-S09 |

Note: `blob.get` is served over JSON-RPC (`{ref}` -> `{size, data}` base64) up to 8 MiB for now; HTTP streaming is deferred.

**Overlord-only methods** (aux on the overlord):

| Method | Params | Result | Stories |
|---|---|---|---|
| `node.list` | `filter` | registry rows (no secrets) | E18-S04 |
| `node.revoke` | `node_id`, `reason` | `ok` (human or policy) | E12-S04 |
| `approval.list` | `filter {state, risk, node}` | requests | E29-S02 |
| `approval.decide` | `request_id`, `decision`, `reason` | `grant_id?` (agent principal only; human decisions go through core pages) | E05-S07 |
| `approval.page_url` | `request_id` | core page URL for a human decision | E17-S04 |
| `policy.publish_request` | `draft_ref` | `publish_id`, page URL for owner confirmation | E10-S03 |
| `change.approval_request` | `proposal_ref`, `tier`, `scopes[]` | `approval_id`, page URL if a co-signature is needed | E14-S05 |
| `release.plan` | `release_ref`, `rings[]` | `rollout_id` | E14-S06 |
| `realm.status` | — | `realm_id`, `epoch`, `state: active|standby|refused`, `peers[]` | E11-S03 |

### 2.3 Egress profiles

`net.request` paths are `/egress/<profile>/<path>`. A profile (in `egress.toml`, section 8) maps to an upstream base URL, allowed methods, a secret injection rule and a policy resource. Example: `/egress/anthropic/v1/messages` goes to `https://api.anthropic.com/v1/messages` with `x-api-key` from the secret named by `X-Trellis-Secret` (or the profile default). The Cedar action is `NetConnect` with resource `NetEndpoint::"api.anthropic.com:443"`. Generic fetches (`web.fetch` tool) use the `web` profile with the target URL in a header, subject to the domain policy. Responses are streamed; the proxy never buffers a whole SSE stream. The secret value is never echoed, logged or returned; responses pass the redaction filter (E19-S04).

---

## 3. Data model

### 3.1 Core: `ledger.db`

```sql
CREATE TABLE events (
  seq           INTEGER PRIMARY KEY,           -- monotonic per node
  event_id      TEXT NOT NULL UNIQUE,          -- UUIDv7
  node_id       TEXT NOT NULL,
  ts            TEXT NOT NULL,
  agent_id      TEXT,                          -- NULL for node/core events
  session_id    TEXT,
  turn_id       TEXT,
  kind          TEXT NOT NULL,                 -- section 3.2
  principal     TEXT NOT NULL,                 -- who appended (section 2.1)
  sensitivity   TEXT NOT NULL CHECK (sensitivity IN ('public','internal','secret')),
  key_id        TEXT,                          -- session data key; NULL = plaintext public
  payload_ct    BLOB,                          -- encrypted JCS payload, NULL if blob_ref
  blob_ref      TEXT,                          -- sha256:... for large payloads
  payload_hash  TEXT NOT NULL,                 -- sha256 of payload_ct or blob bytes
  prev_hash     TEXT NOT NULL,
  hash          TEXT NOT NULL,                 -- sha256(prev_hash || JCS(header) || payload_hash)
  imported      INTEGER NOT NULL DEFAULT 0     -- E34-S03
);
CREATE TABLE session_keys (key_id TEXT PRIMARY KEY, wrapped BLOB, erased_at TEXT);
CREATE TABLE blobs (sha256 TEXT PRIMARY KEY, size INTEGER, mime TEXT, created_at TEXT, owner TEXT);
CREATE TABLE outbox (seq INTEGER PRIMARY KEY, msg_id TEXT UNIQUE, stream TEXT, subject TEXT,
                     envelope BLOB, created_at TEXT, attempts INTEGER DEFAULT 0, expires_at TEXT);
CREATE TABLE launches (launch_id TEXT PRIMARY KEY, principal TEXT, os_user TEXT, pid INTEGER,
                       kind TEXT, manifest_hash TEXT, started_at TEXT, ended_at TEXT, exit_code INTEGER);
CREATE TABLE repl_cursor (stream TEXT PRIMARY KEY, last_acked_seq INTEGER);
```

`header` for hashing is every column except `payload_ct`, `blob_ref` contents and `hash`; `seq` and `prev_hash` are included. Genesis `prev_hash` is `sha256:` of the node id. Writes run in one transaction per `ledger.append` call with `synchronous=FULL`.

### 3.2 Event kinds (v1)

| Kind | Payload fields (main) | Producer | Stories |
|---|---|---|---|
| `user_msg`, `assistant_msg` | `content[]` (Pi content blocks), `model`, `usage?` | A3 | E06-S01 |
| `tool_call` | `tool_call_id`, `tool`, `args` | A3 | E04 |
| `tool_result` | `tool_call_id`, `ok`, `content` or `blob_ref`, `truncated`, `duration_ms` | A3 | E04 |
| `steer`, `follow_up` | `text`, `by` | A3 | E28-S01 |
| `model_change` | `scope: agent|session|job|task`, `from`, `to` | A3 | E06-S05 |
| `usage` | `provider`, `model`, `lane`, `input`, `output`, `cache_read`, `cache_write`, `cost`, `billed: bool` | A3 | E20-S04 |
| `compaction` | `covers [first_event_id, last_event_id]`, `capsule_id`, `trigger`, `tokens_before`, `tokens_after`, `coverage_ok` | A4 | E08-S03 |
| `capsule_created` | `capsule_id`, `level: segment|session|day|week`, `covers`, `fields`, `model`, `prompt_version` | A4 | E08-S05 |
| `memory_write` | `item_id`, `op: add|update|close|forget`, `scope`, `sensitivity`, `text`, `valid_from`, `valid_to?`, `source_event_ids[]` | A5 | E03-S03 |
| `skill_write` | `skill`, `op: create|patch|write_file|archive`, `diff_ref`, `version` | A6 | E02-S03 |
| `policy_decision` | `action`, `resource`, `decision`, `policy_ids`, `bundle_version` (sampled for permits, always for forbid and ask) | K4 | E10-S01 |
| `escalation` | `escalation_id`, `op`, `digest`, `justification`, `state` | K5 | E05-S06 |
| `grant_used` | `grant_id`, `digest`, `os_user`, `pid`, `exe`, `exit_code`, `transcript_ref` | K5 | E22-S01 |
| `approval_requested`, `approval_decided`, `approval_expired` | `request_id`, `digest`, `risk`, `approver?`, `reason` | K15 | E29-S02 |
| `join`, `revoke`, `scope_change` | `node_id`, `outcome`, `reason`, `by` | K13 | E12 |
| `policy_published`, `policy_applied` | `version`, `hash`, `by`, `parent` | K15, K4 | E10-S03 |
| `change_proposed`, `change_decided`, `release_stage`, `rollback` | `proposal_id`, `tier`, `hash`, `ring?`, `metrics?`, `reason` | A8, A9, K2 | E14 |
| `task_*` (`assigned`, `claimed`, `progress`, `result`, `blocked`) | `task_id`, `run_id`, `lease_expires?`, `result_ref?`, `block_reason?` | A8, A9 | E31 |
| `cron_job`, `cron_run` | `job_id`, `spec`, `next_run_at`, `outcome` | A7 | E06-S02 |
| `hook_rule`, `rule_fired` | `rule_id`, `pattern`, `action`, `event_id` | A7 | E07-S05 |
| `pane_action` | `pane_id`, `tier`, `target_ref`, `before_hash`, `after_hash`, `actor: agent\|human:<login>`, `screenshot_ref?`; v0.2 adds the overlay fields of section 10.3 (`step`, `t_ms`, `kind`, `point?`, `box?`, `label?`, `summary`, `text_preview?`, `chars?`, `secret`, `irreversible`, `approval_request_id?`, `result`, `frame_refs?`) | A10 | E16-S04, E16-S10 |
| `pane_opened`, `pane_closed` | `pane_id`, `agent_id`, `app` (origin or desktop app name), `source: cdp\|desktop`, `reason?` | A10 | E16-S01, E16-S14 |
| `pane_reel` | `pane_id`, `segment`, `from_t_ms`, `to_t_ms`, `manifest_ref`, `frames`, `bytes`, `retain_until` | A10 | E16-S13 |
| `blob_expired` | `sha256s[]`, `reason: retention\|cap`, `manifest_refs[]` | K3 | E16-S13 |
| `lease_change` | `pane_id | session_id`, `from`, `to`, `by` | A10, A3 | E16-S03, E28-S02 |
| `degraded`, `recovered` | `what`, `since`, `detail` | K8, K10 | E26-S03 |
| `stop_set`, `stop_cleared` | `scope`, `by`, `kill_inflight` | K10 | E27 |
| `guard_notice` | `kind: loop|cap|budget|denial_breaker`, `detail` | A3, K4 | E04-S04, E20-S03 |
| `tombstone` | `target_event_id`, `reason`, `by` | K3 | E08-S08 |
| `config_change` | `file`, `key`, `old_hash`, `new_hash`, `by` | K2, A1 | E22-S01 |

Payload JSON Schemas live in `schema/v1/events/<kind>.json`, each with `"schema_version": 1`. Unknown kinds are stored (forward compatibility) but never acted on.

### 3.3 Core: `state.db`, `vault.db`, `registry.db`

| Table | Key fields |
|---|---|
| `state.release_slots` | `slot (a|b)`, `release_id`, `bundle_hash`, `platform_version`, `activated_at`, `state (idle|probation|current|failed)` |
| `state.release_pointer` | `current`, `lkg`, `probation_until`, `probation_tasks_left` |
| `state.policy_bundles` | `version`, `hash`, `signed_by`, `received_at`, `active` |
| `state.realm_pin` | `realm_id`, `realm_pubkey`, `highest_epoch`, `overlord_node`, `last_addr` |
| `state.credentials` | `kind (cert|jwt|nodekey)`, `not_after`, `fingerprint` (material in core-only files) |
| `state.stop` | `scope`, `set_by`, `set_at`, `kill_inflight` |
| `vault.secrets` | `name`, `scope (node|agent:<id>|plugin:<id>)`, `ciphertext`, `nonce`, `created`, `rotated`, `revoked` |
| `vault.secret_uses` | `name`, `principal`, `purpose`, `ts` (also a ledger event) |
| `registry.realm` | `realm_id`, `pubkey`, `epoch`, `created_at`, `state` |
| `registry.nodes` | `node_id`, `role`, `hostname`, `os`, `arch`, `ts_node_key`, `pubkey`, `scopes[]`, `state (pending|active|quarantined|revoked)`, `joined_at`, `last_seen`, `versions` |
| `registry.revocations` | `node_id`, `ts_node_key`, `pubkey`, `reason`, `at` |
| `registry.principals` | `login`, `roles[] (owner|admin|approver|viewer)`, `added_by`, `revoked_at` |
| `registry.approvals` | `request_id`, `node_id`, `digest`, `risk`, `kind (escalation|scope|change|policy|release)`, `state (pending|approved|denied|expired)`, `expires_at`, `decided_by[]`, `grant_id` |
| `registry.grants` | `grant_id`, `request_id`, `digest`, `expires_at`, `single_use`, `used_at` |
| `registry.policy_versions` | `version`, `hash`, `parent`, `published_by`, `published_at`, `bundle_ref` |
| `registry.releases` | `release_id`, `kind (core|platform|aux|t1)`, `version`, `hashes`, `signers[]`, `rollout_id?` |

### 3.4 Aux: `node.db`

| Table | Key fields | Stories |
|---|---|---|
| `memory_items` | `item_id`, `agent_id?`, `scope (node|project|fleet)`, `project?`, `sensitivity`, `text`, `confidence`, `importance`, `valid_from`, `valid_to`, `supersedes?`, `source_event_ids[]`, `fleet_version?` | E03-S03 |
| `chunks` | `chunk_id`, `source (event|capsule|item|skill)`, `source_id`, `text`, `tokens` | E03-S01 |
| `fts_chunks` | FTS5 over `chunks.text` (porter + trigram tables) | E03-S01, E08-S04 |
| `vec_chunks` | `chunk_id`, `generation`, vector (int8, dim per model) | E03-S01 |
| `embedding_generations` | `generation`, `model_id`, `dim`, `quantizer`, `state (building|complete)`, `licence` | E03-S02 |
| `capsules` | `capsule_id`, `level`, `agent_id`, `session_id?`, `covers_first`, `covers_last`, `children[]`, `text`, `fields_json`, `model`, `prompt_version` | E08-S03 |
| `sessions` | `session_id`, `agent_id`, `title`, `origin (human|automation)`, `started_at`, `last_event_seq` | E08-S04 |
| `cron_jobs` | `job_id`, `agent_id`, `spec`, `tz`, `model?`, `skills[]`, `next_run_at`, `grace_s`, `catch_up`, `enabled` | E06-S02 |
| `rules` | `rule_id`, `pattern_json`, `action_json`, `version`, `enabled` | E07-S05 |
| `skills_index` | `agent_id`, `skill`, `version`, `pinned`, `state`, `uses`, `views`, `patches`, `last_activity` | E02-S04 |
| `plugins` | `plugin_id`, `version`, `manifest_hash`, `tier (bundled|fleet|community)`, `state`, `last_report` | E02-S08 |
| `tasks_local` | `task_id`, `run_id`, `lease_expires`, `state`, `request_id` | E31-S02, E07-S02 |
| `telemetry_spool` | `seq`, `kind (span|metric)`, `body`, `created_at` | E18-S07 |
| `projection_cursor` | `projection`, `last_seq` | rebuild |

### 3.5 Aux: `fleet.db` (overlord)

| Table | Key fields | Stories |
|---|---|---|
| `fleet_events` | `node_id`, `seq`, `event_id`, header columns, `payload_ct?` (absent for withheld), `payload_hash`, `hash`, `verified_at` | E13-S01 |
| `node_heads` | `node_id`, `seq`, `hash`, `anchored_at` | E22-S03 |
| `tasks` | `task_id`, `idempotency_key UNIQUE`, `title`, `body`, `assignee (node|agent|capability)`, `state (todo|ready|claimed|running|returned|review|accepted|blocked|done)`, `priority`, `model?`, `skills[]`, `failures`, `block_reason?` | E31-S01 |
| `task_links`, `task_runs`, `task_comments`, `task_attachments` | parent/child; run lease and outcome; comments; blob refs | E31 |
| `fleet_memory` | as `memory_items` plus `source_node`, `proposal_id`, `approved_by`, `version` | E13 |
| `fleet_vec`, `fleet_fts` | index over `fleet_memory` | E13-S05 |
| `proposals` | `proposal_id`, `tier (T0|T1|T2)`, `node_id`, `diff_ref`, `rationale`, `source_event_ids[]`, `build_hash?`, `gate_report_ref`, `scopes[]`, `state`, `decided_by`, `reason` | E14 |
| `rollouts` | `rollout_id`, `release_id`, `ring`, `nodes[]`, `state`, `metrics_json`, `halt_reason?` | E14-S06 |
| `policy_drafts` | `draft_id`, `form_json`, `cedar_text`, `author`, `parent_version`, `dry_run_ref?` | E10-S02 |
| `notifications` | `id`, `event_id`, `severity`, `channel`, `state`, `sent_at` | E29 |
| `telemetry` | spans and metrics by node and time bucket | E18 |
| `missions` | `mission_id`, `text`, `objective`, `success_criteria[]`, `scope`, `area_asset?`, `apps[]` (app records: `app_id`, `source web\|desktop`, `origin` or `command`), `time_window`, `constraints[]`, `interests[]`, `state (draft\|planned\|running\|blocked\|judging\|done\|failed)`, `plan_revision`, `planned_by`, `created_at`, `report_ref?`; projection of `mission_created`, `mission_planned`, `mission_state_change` (spec 009 design decision 1) | E36-S01, E36-S02 |
| `mission_tasks` | `mission_id`, `task_id` (an E31 `tasks` row), `step_no`, `app_id`, `assignee (minion:<id>\|capability:<c>)`, `instruction`, `role_expectation?`; minions carry only the task, never mission state | E36-S02 |

---

## 4. Fleet message types

Envelope as architecture 8.3. `origin` says which may send it: **C** = core only (privileged), **X** = aux through `fleet.send`. Subjects are relative to `trellis.v1.`.

| Kind | Subject | Dir | Origin | Payload (main) | Stories |
|---|---|---|---|---|---|
| `hello` | `m.<id>.evt.hello` | M→O | C | `versions`, `os`, `arch`, `agents[]`, `policy_version`, `ledger_head` | E12-S01 |
| `heartbeat` | `m.<id>.evt.heartbeat` | M→O | C | `versions`, `restarts`, `probation`, `policy_version`, `ledger_head`, `outbox_depth`, `stop` | E18-S02 |
| `heartbeat.reply` | inbox | O→M | C | `lease {realm, epoch, holder, ttl_s}` | E26-S01 |
| `ledger.batch` | `m.<id>.mem.ledger` | M→O | C | `from_seq`, `events[]` (withheld = header + `payload_hash`) | E13-S01 |
| `ledger.ack` | inbox | O→M | C | `acked_seq` | E13-S01 |
| `approval.request` | `m.<id>.req.approval` | M→O | C | `request_id`, `digest`, `op_summary`, `risk`, `justification`, `expires_at` | E05-S07 |
| `approval.grant` | `m.<id>.cmd.approval.grant` | O→M | C | `ApprovalGrant` (section 7.3) | E05-S07 |
| `approval.denied` | `m.<id>.cmd.approval.denied` | O→M | C | `request_id`, `reason` | E05-S07 |
| `policy.push` | `all.policy.push` | O→all | C | `version`, `hash`, `kv_key` | E10-S03 |
| `policy.ack` | `m.<id>.evt.policy.ack` | M→O | C | `version`, `hash` | E10-S03 |
| `scope.set` | `m.<id>.cmd.scope.set` | O→M | C | `scopes[]` | E12-S02 |
| `cred.renew` | `m.<id>.req.cred.renew` | M→O | C | `csr`, `nodekey_sig` | E12-S03 |
| `sys.revoke` | `all.sys.revoke` | O→all | C | `node_id`, `reason` | E12-S04 |
| `sys.estop` | `all.sys.estop` | O→all | C | `set|clear`, `kill_inflight`, `by` | E27-S02 |
| `realm.announce` | `sys.realm` | O→all | C | `realm_id`, `epoch`, `holder` | E11-S03 |
| `release.stage` | `m.<id>.cmd.release.stage` | O→M | C | `release_id`, `kind`, `obj refs`, `metadata` (signed) | E15-S06, E25-S01 |
| `release.activate`, `release.rollback`, `release.quarantine` | `m.<id>.cmd.release.*` | O→M | C | `release_id` | E15-S06 |
| `release.status` | `m.<id>.evt.release.status` | M→O | C | slots, probation metrics | E14-S06 |
| `node.pause`, `node.kill` | `m.<id>.cmd.node.*` | O→M | C | `agent_id?`, `reason` | E27-S01 |
| `task.assign` | `m.<id>.cmd.task.assign` | O→M | X | `task_id`, `run_id`, `agent?`, `body`, `model?`, `skills[]`, `caps`, `request_id` | E31 |
| `task.cancel` | `m.<id>.cmd.task.cancel` | O→M | X | `task_id`, `reason` | E31 |
| `task.claim`, `task.progress`, `task.result`, `task.blocked` | `m.<id>.evt.task.*` | M→O | X | `task_id`, `run_id`, `lease_expires`, `result_ref`, `block_reason` | E31-S02 |
| `memory.propose` | `m.<id>.req.memory.propose` | M→O | X | redacted item, `source_event_ids` | E13-S02 |
| `memory.pull` | `m.<id>.req.memory.pull` | M→O | X | `since_version` → items | E13-S03 |
| `change.propose` | `m.<id>.req.change.propose` | M→O | X | proposal (section 3.5), `bundle_ref` | E14-S02, E14-S03 |
| `t1.pull` | `m.<id>.req.t1.pull` | M→O | X | `since_version` → signed T1 objects | E14-S07 |
| `cli.exec` | `m.<id>.cmd.cli.exec` | O→M | X | `argv` (read-only and allowlisted verbs only), `request_id` | E01-S04 |
| `cli.result` | `m.<id>.evt.cli.result` | M→O | X | `request_id`, `exit_code`, `stdout_ref` | E01-S04 |
| `telemetry.batch` | `m.<id>.evt.telemetry` | M→O | X | spans and metrics | E18-S01 |
| `log.tail` | `m.<id>.req.log.tail` | O→M (req) | X | `since`, `level` → lines | E18-S06 |
| `view.request` | `m.<id>.cmd.view` (reply to inbox) | O→M | X | `view`, `params` → data for minion dashboard pages | E01-S03 |
| `live.frame` (R2) | `m.<id>.live.frame.<pane>` | M→O | X | section 10.2 | E16-S03, E16-S15 |
| `live.overlay`, `live.withheld` (R2) | `m.<id>.live.overlay.<pane>` | M→O | X | section 10.3 | E16-S10, E16-S12 |
| `live.watch` (R2) | `m.<id>.live.watch` | O→M | X | section 10.4 | E16-S03, E16-S14 |
| `live.lease` (R2) | `m.<id>.live.lease` (reply to inbox) | O→M | C | section 10.5 | E16-S09 |
| `live.input` (R2) | `m.<id>.live.input` | O→M | C | section 10.6 | E16-S09 |

A minion's K8 rejects any O→M kind of origin C that is not signed by the realm key at the current epoch, and any kind whose `origin` field does not match this table.

---

## 5. Error handling

### 5.1 Shared error enum (`schema/v1/errors.json`)

One enum for core API, aux API and fleet replies, used by both languages [F§3].

| Code | Meaning | Retry |
|---|---|---|
| `E_BAD_REQUEST` | Schema validation failed; `details` has JSON Pointer paths | No |
| `E_UNAUTHENTICATED` | Caller identity not established | No |
| `E_FORBIDDEN` | Principal may not call this method or touch this resource | No |
| `E_POLICY_FORBID` | Cedar forbid; `policy_ids` included | No |
| `E_POLICY_ASK` | Needs approval; `request_id` included | Wait for decision |
| `E_HARDLINE` | Hard-line list match | No |
| `E_NOT_FOUND` | Id unknown | No |
| `E_CONFLICT` | Idempotency key or version conflict; existing id returned | No |
| `E_EXPIRED` | Grant, lease, token or request past expiry | No |
| `E_STALE_EPOCH` | Lower epoch or foreign realm | No; log and alert |
| `E_BAD_SIGNATURE` | Signature or hash mismatch | No; log and alert |
| `E_UNAVAILABLE` | Peer or overlord unreachable; queued if `queued: true` | Yes, backoff |
| `E_TIMEOUT` | Deadline passed | Yes, if the call is replay-safe |
| `E_RATE_LIMITED` | Local or provider rate limit; `retry_after_s` | Yes, after the delay |
| `E_CAP_REACHED` | Task or budget cap; task paused | No; ask the owner |
| `E_STOPPED` | Emergency stop or pause in force | No |
| `E_DEGRADED` | Orphan mode or no policy bundle prevents this action | Wait |
| `E_PROVIDER` | Model provider error; `class` is one of `retry`, `compress`, `rotate_credential`, `fallback`, `abort` (E20-S01) | Per class |
| `E_INTERNAL` | Bug; full error chain logged; never shown as success | No; alert |
| `E_UNKNOWN` | Peer returned a code this version does not know | No; fail loud, park the task |

### 5.2 Rules

1. **No silent drops.** Any unknown code, unknown message kind or unsigned message is logged with the full error chain, counted and surfaced; a task that hits one is parked with `block_reason: unknown_error`, not retried forever [F§3].
2. **Retries carry the same `request_id`**; servers return the stored result for a repeat (E07-S02).
3. **Tools declare `replay: safe|unsafe`**; after a crash only safe calls are replayed, unsafe ones are reported to the agent as interrupted [P§8].
4. **Errors to the model** are short, factual and carry one next step; full chains go to logs, never to the prompt.
5. **Network errors log the whole cause chain** (on Windows the `os error` number, so `doctor` can map 10013) [F§3].

---

## 6. Main module interfaces

### 6.1 Aux TypeScript interfaces (package `@trellis/aux-sdk`, versioned `/v1`)

```ts
// Tool registry (E04-S01). Registered by built-ins and plugins.
export interface ToolSpec<A = unknown, R = unknown> {
  name: string;                       // [a-z0-9_]{1,64}
  description: string;                // never names tools of other toolsets [H§2]
  params: JsonSchema;                 // pi-schema builder output
  toolset: string;
  exposure: "direct" | "deferred" | "hidden";   // E04-S06
  executionMode?: "parallel" | "sequential";    // E04-S03
  replay: "safe" | "unsafe";                    // section 5.2
  resultCapTokens?: number;           // default 8000, larger -> blob (E04-S02)
  timeoutMs?: number;
  annotations?: { readOnly?: boolean; destructive?: boolean };  // E32-S02
  available(ctx: ToolCtx): Promise<boolean>;    // hidden when false
  run(args: A, ctx: ToolCtx, signal: AbortSignal): Promise<R>;
}
export interface ToolCtx {
  agentId: string; sessionId: string; turnId: string; toolCallId: string;
  workspace: string;                  // absolute path; tools may not leave it
  core: CoreClient;                   // core.v1 client bound to this principal
  emit(e: TrellisEvent): void;        // progress events to the event stream
}

// Memory provider (E02-S09, M§1.2).
export interface MemoryProvider {
  id: string;
  retain(items: MemoryInput[], ctx: MemCtx): Promise<MemoryItemRef[]>;
  recall(q: RecallQuery, ctx: MemCtx): Promise<RecallHit[]>;   // hits carry provenance
  reflect?(window: EventRange, ctx: MemCtx): Promise<MemoryInput[]>;
  forget(ref: MemoryItemRef, reason: string, ctx: MemCtx): Promise<void>;
  export(filter: ExportFilter, ctx: MemCtx): AsyncIterable<MemoryItem>;
}
export interface RecallQuery { text: string; scopes: Scope[]; k: number; since?: string; until?: string; }

// Vector index (ADR-004).
export interface VectorIndex {
  generation(): Promise<GenerationInfo>;
  upsert(rows: { id: string; vector: Int8Array | Float32Array }[]): Promise<void>;
  search(vector: Float32Array, k: number, filter?: { ids?: string[] }): Promise<{ id: string; score: number }[]>;
  delete(ids: string[]): Promise<void>;
}

// Context compiler (ADR-005). Wraps pi-agent-core's transformContext seam.
export interface ContextCompiler {
  build(session: SessionRef, turn: TurnInput): Promise<LlmRequestView>;  // prefix stable between epochs
  maybeCompact(session: SessionRef, trigger: CompactionTrigger): Promise<CompactionResult | null>;
  handover(agentId: string, level: "day" | "week"): Promise<CapsuleRef>;
}

// Hooks (E07-S03).
export type Observer = (e: HookEvent) => void | Promise<void>;           // async, cannot block
export interface Interceptor {
  event: "pre_tool_use" | "pre_compact" | "pre_promote";
  deadlineMs: number; failMode: "open" | "closed";
  handle(e: HookEvent): Promise<{ action: "allow" | "deny" | "modify"; patch?: unknown; reason?: string }>;
}

// Subagent spawn (E15-S01).
export interface SpawnSpec {
  goal: string; context?: string; toolsets: string[];
  role: "leaf" | "orchestrator"; maxDepth?: number; budget?: Caps;
  outputSchema?: JsonSchema; target?: { minion: string };   // target is R2 (E15-S08)
}
```

### 6.2 Plugin manifest and protocol (ADR-008)

`plugin.json`:

```json
{
  "id": "telegram-channel", "version": "1.2.0", "api": "trellis.plugin.v1",
  "kind": ["channel"], "entry": { "command": ["node", "dist/main.js"] },
  "runs_as": "node",
  "capabilities": {
    "tools": [], "hooks": ["observer:approval_requested"],
    "network": ["egress:telegram"], "secrets": ["telegram_bot_token"],
    "files": { "read": [], "write": [] }
  },
  "licence": "MIT", "sha256": "sha256:..."
}
```

Protocol: JSON-RPC 2.0 over stdio, one object per line. Host to plugin: `plugin.init {api, config, granted_capabilities}`, `tool.call`, `hook.observe`, `hook.intercept {deadline_ms}`, `provider.<method>`, `shutdown`. Plugin to host: `register {tools[], hooks[], providers[]}`, `core.request` (proxied to the core under the plugin's own principal), `event.emit`, `log`. Unknown major `api` fails load with `E_BAD_REQUEST` naming the version (E02-S06). The host restarts a crashed plugin with backoff and marks its tools unavailable meanwhile (E02-S07).

### 6.3 Core Go packages (internal)

| Package | Main type or function | Notes |
|---|---|---|
| `boot` | `Run(cfg) error` | Separate binary `trellis-boot` |
| `supervisor` | `Launcher.Launch(spec) (*Launch, error)`, `Watch(launchID)` | OS-specific files `launch_linux.go`, `launch_windows.go` |
| `ledger` | `Writer.Append(ctx, []Event) ([]Receipt, error)`, `Verify(from)` | Only package that opens `ledger.db` read-write |
| `blob` | `Store.Put(io.Reader) (Hash, error)`, `Get(Hash)` | |
| `policy` | `Engine.Decide(Request) Decision`, `Engine.Swap(Bundle) error` | cedar-go behind this interface |
| `broker` | `Broker.Escalate(ctx, Op) (Ticket, error)`, `Broker.Apply(Grant) error` | Typed ops in `broker/ops/` |
| `vault` | `Vault.Use(name, principal) (Injector, error)` | No method returns a value to a non-admin caller |
| `egress` | `Proxy.ServeHTTP` | Profiles from `egress.toml` |
| `fleet` | `Link.Send`, `Link.Request`, `Link.Subscribe`, `Outbox.Drain` | tsnet + nats.go |
| `envelope` | `Seal(kind, payload, key) Envelope`, `Open(raw, pins) (Envelope, error)` | JCS + Ed25519 |
| `frontdoor` | `Server` | tsnet `ListenTLS`, `WhoIs` |
| `release` | `Manager.Stage`, `Activate`, `Rollback`, `Probation` | |
| `realm`, `registry`, `natsx`, `approvals` | overlord-only | built into the same binary; enabled by role |
| `api` | `core.v1` server | method table generated from `schema/v1/core-api.json` |

---

## 7. Keys and signing formats

### 7.1 Signature envelope for artifacts

Detached signature file `<artifact>.sig.json`:

```json
{ "v": 1, "kind": "core|platform|aux|t1|policy|gatepack",
  "name": "trellisd-windows-amd64", "version": "0.3.1",
  "sha256": "sha256:...", "size": 61234567,
  "min_core": "0.3.0", "expires": "2027-02-20T00:00:00Z",
  "signers": [{ "key_id": "owner-release-2026", "sig": "base64..." }] }
```

The core accepts `core` and `platform` only with the owner release key; `aux` with the realm key plus an approval record (section 7.3), and additionally the owner release key when the approval lists a sensitive scope; `t1` and `policy` with the realm key; `gatepack` with the owner release key or the realm key, never a minion key (E21-S02).

### 7.2 Release metadata

`releases/<channel>/metadata.json`, signed like 7.1 with `kind: "metadata"`: `{version (only up), expires, targets: [{name, kind, sha256, size}], rollout?}`. Older or expired metadata is refused (E25-S02).

### 7.3 Approval grant and approval record

```json
{ "v": 1, "type": "ApprovalGrant", "grant_id": "...", "request_id": "...",
  "action_digest": "sha256:...", "node_id": "m-...", "expires": "...",
  "single_use": true, "realm": "...", "epoch": 7,
  "approved_by": [{ "principal": "human:owner@example.com", "at": "..." }],
  "sig": "base64 (realm key over JCS of all other fields)" }
```

An `ApprovalRecord` for changes has the same shape with `bundle_hash`, `tier`, `scopes[]` instead of `action_digest`, and a second signature by the owner release key for sensitive scopes.

### 7.4 Owner key ceremony (summary)

1. Generate the owner root key offline; print its fingerprint; store it offline in two places.
2. Generate the owner release key on a hardware key or encrypted file; sign it with the root key; the signed key goes into the trust store at build time.
3. Realm creation (first overlord start) generates the realm key; `trellis realm backup` exports it encrypted to an owner-held key (E23-S01).
4. Rotation of either owner key: a new key signed by root, shipped in a core release.

---

## 8. Config files

TOML, one file per concern, each with `schema_version = 1`. Location: Linux `/etc/trellis/`, Windows `C:\ProgramData\Trellis\config\`. Files the agent could use to widen its rights are core-owned and read-only to aux; every change is a `config_change` ledger event (E22-S01). Agent-editable config (T1) lives in the aux config layer and only within its JSON Schema (E14-S02).

| File | Owner | Main keys | Stories |
|---|---|---|---|
| `node.toml` | core, written by installer | `role (overlord|minion)`, `node_name`, `data_dir`, `overlord.node`, `realm.id`, `realm.pubkey_fingerprint`, `install.version` | E11-S01, E24-S01 |
| `sandbox.toml` | core | `linux.mode (bwrap|landlock|auto)`, `linux.loopback_port_base`, `windows.fence (wfp)`, `caps.default {memory_mb, procs, cpu_pct}` | E05-S05, E05-S10 |
| `egress.toml` | core | `[profile.<name>] base_url`, `methods`, `secret_header`, `default_secret`, `stream = true` | E19-S02 |
| `hardline.toml` | core (shipped, owner-signed) | patterns for hard-line actions | E10-S05 |
| `owners.toml` | core (overlord) | `owner_logins[]`, initial roles | E30-S01 |
| `retention.toml` | core | `ledger.cold_after_days`, `backup.target`, `backup.schedule`, `pane.replay_days = 30`, `pane.replay_irreversible_days = 365`, `pane.replay_max_gb = 20` | E08-S09, E23-S01, E16-S13 |
| `aux.toml` | aux | `api.socket`, `dashboard.enabled`, `scheduler.tz`, `notify.quiet_hours`, `lanes.<name>.model`, `budgets.daily_usd.<agent>`, `fleet_budget.monthly_usd` | E06-S07, E20-S05, E29-S01 |
| `agents/<agent>.toml` | aux (owner edits; agent may propose T1 changes) | `persona`, `role`, `model`, `fallback[]`, `toolsets[]`, `skills[]`, `caps {turns, tool_calls, input_tokens, wall_s}`, `subagents {max_depth, max_concurrency}` | E05-S01, E06-S05, E15-S01, E20-S03 |
| `context.toml` | aux (T1) | `budget_ratio = 0.45`, `budget_cap = 120000`, `tail_floor = 20000`, `retrieval.k = 5`, `retrieval.max_tokens = 3000`, `tool_result_blob_tokens = 8000`, `handover.daily = "03:00"` | E08 |
| `plugins.toml` | aux | enabled plugins, tiers, per-plugin config | E02-S06 |
| `mcp.toml` | aux (servers need approval before first use) | `[server.<id>] transport`, `command` or `url`, `agents[]` | E32-S01 |

Defaults are documented in the schema file next to each key; `trellis config explain <key>` prints the default, the current value and who last changed it.

---

## 9. Repository layout and build

```
trellis/
  core/                 Go module: cmd/trellisd, cmd/trellis-boot, internal/<packages from 6.3>
  aux/                  TypeScript workspace (pnpm): packages/aux-sdk, agent-runtime, node-service,
                        context, memory, plugins-host, scheduler, fleet, overlord, dashboard, cli
  schema/v1/            JSON Schemas: core-api, aux-api, events, envelope, errors, configs
  gatepacks/            signed gate packs (T1 gate in MVP)
  policy/               Cedar schema, default bundle, golden tests
  packaging/            linux (deb, systemd units), windows (installer, service), install.sh, install.ps1
  scripts/              build, sign, release, prd_totals.py
  THIRD_PARTY_NOTICES
```

- **Builds.** Core: `CGO_ENABLED=0 go build` for `linux/amd64`, `linux/arm64`, `windows/amd64`; versions baked by `-ldflags`, never read from git at startup (E24-S06) [F§3]. Aux: `esbuild` bundle with a locked dependency tree; reproducible (same inputs give the same hash, E14-S04). Platform pack: pinned Node binary plus native addons per OS and arch.
- **Signing.** Authenticode for Windows executables; Ed25519 detached signatures (7.1) for every artifact.
- **CI gates.** Core size ratchet (architecture 4.3); core API compatibility test (E15-S05); prompt and tool-list snapshot test (E08-S02) [H§19]; needle-after-compaction (E08-S06); contract tests against the real peer for every fleet kind (E12-S06); log lint (E18-S06); end-to-end on a real Linux host and a real Windows host with Defender on (PRD 4.5).
- **Dependencies from Pi.** `@earendil-works/pi-ai`, `pi-agent-core`, `pi-mcp`, `pi-schema`, `pi-telemetry`, `pi-codemode` pinned to an exact version (1.5.2 at `edfe6b2`), vendored as tarballs with their MIT notice; upgrades are a deliberate card reviewed quarterly (E25-S05). Not used: `pi-durable`, `chord`, `pi-env`, `pi-coding-agent`, `pi-tui` [P§3, P§4, P§7, P§8].

---

## 10. App Canvas wire messages and replay format (R2)

Architecture: ADR-007, flow 6.7, A10, section 8.2 `live` subjects. Coordinates are **viewport CSS pixels**, origin top-left of the page viewport, the same space as CDP `DOM.getBoxModel` and `Input.dispatchMouseEvent`. The dashboard maps canvas pixels to CSS pixels with the frame's `css_w` and `css_h`. Times: `t_ms` is the **pane clock**, milliseconds since `pane_opened`, monotonic, set by A10; every frame, overlay item and reel entry uses it, so overlay and frames line up live and in replay. Ids: `pane_id` = `p-<ulid>`, `viewer_id` = ULID per open canvas, `lease_id` = ULID per lease.

### 10.1 Live envelope

Live messages travel as NATS messages with a signed JSON header and a raw body, so JPEG frames are not base64-inflated inside the standard envelope (architecture 8.3).

| NATS header | Value |
|---|---|
| `Trellis-Live` | base64url of the JCS header below |
| `Trellis-Sig` | base64 Ed25519 over the JCS header bytes: node key (origin `aux`, minion to overlord) or realm key (origin `core`, overlord to minion) |

```json
{ "v": 1, "realm": "...", "epoch": 7, "sender": "m-...", "kind": "live.frame",
  "origin": "aux", "pane_id": "p-...", "seq": 1842, "ts": "2026-11-20T09:12:03.120Z",
  "corr_id": null, "body_type": "image/jpeg", "body_len": 61234, "body_sha256": "sha256:..." }
```

Receivers check, in order: `v`, realm, epoch not lower than pinned, signature, `origin` allowed for the kind (section 4), `body_sha256`, `body_len` at most 512 KB, `seq` higher than the last seen for `(sender, pane_id, kind)`. A failed check drops the message and counts it; it is never acted on. JSON bodies (`application/json`) are JCS. `live.publish` callers send this header without `realm`, `epoch`, `sender`, `seq` and `sig`; the core fills and signs them.

### 10.2 `live.frame`

| Field | Type | Meaning |
|---|---|---|
| `pane_id`, `seq` | string, int | Monotonic per pane (these frame fields ride in the signed live header of 10.1, next to the common fields; the body is the JPEG) |
| `t_ms` | int | Pane clock at capture |
| `cdp_ts` | number? | Chromium `ScreencastFrameMetadata.timestamp` (absent for desktop and thumbs) |
| `profile` | `full`\|`phone`\|`thumb` | Which watch profile this frame is for |
| `source` | `cdp`\|`desktop` | Frame source (ADR-007) |
| `w`, `h` | int | JPEG pixel size |
| `css_w`, `css_h` | number | Viewport size in CSS px (CDP `deviceWidth`, `deviceHeight`) |
| `scale` | number | Frame px per CSS px |
| `scroll_x`, `scroll_y` | number | Page scroll offset at capture |
| `quality` | int | JPEG quality used |
| `step` | int | Last `pane_action.step` applied before capture (0 if none) |
| `masked` | int | Number of mask regions painted |
| `lease` | `{state, holder}` | Current lease, so tiles need no extra call |
| body | JPEG | Masked image |

`live.withheld` replaces a frame when masking could not be done: `{pane_id, seq, t_ms, reason: "mask_unknown"|"mask_scroll_race"|"secret_desktop"}`, no body. The canvas keeps the last good frame greyed with "secret on screen".

### 10.3 `live.overlay`

One message per item; body JSON. `item` selects the shape.

| `item` | Fields | Ledgered |
|---|---|---|
| `action` | `event_id`, `step`, `t_ms`, `actor: agent\|human:<login>`, `kind: click\|type\|key\|scroll\|navigate\|select\|page_tool\|wait\|screenshot`, `tier: page_tool\|ax\|raw\|vision`, `point? {x,y}`, `box? {x,y,w,h}`, `label?` (accessible role and name, at most 120 chars, untrusted), `summary` (at most 160 chars), `text_preview?` (at most 80 chars; `••••` when `secret`), `chars?` (human typing: count only), `secret: bool`, `irreversible: bool`, `approval_request_id?`, `result: ok\|failed\|waiting\|denied`, `scroll? {dx,dy}` | yes, the same fields are the `pane_action` payload |
| `action_update` | `event_id`, `step`, `t_ms`, `result`, `approval_state?: pending\|approved\|denied\|expired`, `after_hash?` | yes, as a follow-up `pane_action` with `update_of: event_id` |
| `nav` | `t_ms`, `origin`, `path` (at most 200 chars; query and fragment dropped), `title` (at most 120 chars, untrusted) | no |
| `dialog` | `t_ms`, `type: alert\|confirm\|prompt\|beforeunload`, `message` (at most 200 chars, untrusted) | no (the agent's response to it is a `pane_action`) |
| `lease` | `t_ms`, `state: agent\|human\|paused`, `holder`, `lease_id?`, `event_id` | yes (`lease_change`) |

Drawing rules for the canvas: draw an item on the first frame with `t_ms` at or after the item's `t_ms`; click ripple 600 ms, type bubble until the next action, scroll arrow 800 ms, nav toast 3 s, lock badge while `result: waiting`; agent cursor eases from the previous `point` to the new one over 250 ms. All text is rendered as text, never as HTML. Clicking an item selects its `step` in the timeline.

### 10.4 `live.watch`

Body: `{viewer_id, pane_id | "*", profile: full|phone|thumb, until, stats? {last_seq, behind, decode_ms, rtt_ms}}`. Sent by overlord aux every 5 s while a canvas or board is visible; `until` at most 15 s ahead. `pane_id: "*"` with `thumb` asks for tiles of every pane on that node (canvas board). A10 runs the screencast while any `full` or `phone` watch is live, and thumbs at about 1 fps while any `thumb` watch is live; no watch, no frames. `stats` drives the adaptive step (architecture A10).

### 10.5 `live.lease` (request-reply, origin core)

Request body: `{pane_id, op: take_over|hand_back|pause|resume_agent|resume_human, login, role, note? (at most 2000 chars, hand_back only), lease_id? (current, for hand_back and pause)}`. `ttl_s` in the header is 10.

Reply body (via `live.reply`): `{ok: true, state, holder, lease_id, since, event_id}` or `{ok: false, error: E_CONFLICT (held by another human; holder named) | E_EXPIRED (stale lease_id) | E_FORBIDDEN (role) | E_NOT_FOUND}`. K9 shows the reply on the canvas; no reply in 5 s shows "not taken" and changes nothing. A10 may also change the lease on its own only to `paused` (architecture A10 lease table) and announces it with an overlay `lease` item.

### 10.6 `live.input` (origin core)

Body: `{pane_id, lease_id, login, seq, sent_at, events[]}`, at most 64 events and 8 KB per batch. A10 drops the whole batch if `lease_id` is not the current human lease, `seq` is not higher than the last, or `sent_at` is older than 2 s (allowing the clock-skew window of architecture section 11).

| `type` | Fields | CDP call |
|---|---|---|
| `move` | `x`, `y`, `mods` | `Input.dispatchMouseEvent {type: mouseMoved}` (coalesced to 30/s) |
| `down`, `up` | `x`, `y`, `button: left\|middle\|right`, `clicks`, `mods` | `mousePressed`, `mouseReleased` |
| `wheel` | `x`, `y`, `dx`, `dy`, `mods` | `mouseWheel {deltaX, deltaY}` |
| `key_down`, `key_up` | `key`, `code`, `mods`, `text?` | `Input.dispatchKeyEvent {type: keyDown\|keyUp}` |
| `text` | `text` (at most 4 KB: paste, IME result, phone keyboard) | `Input.insertText` |
| `tap` | `x`, `y` | `mousePressed` then `mouseReleased`, left, `clicks: 1` |

`mods` is the CDP bitmask: Alt 1, Ctrl 2, Meta 4, Shift 8. For a desktop source the same events map to RFB `PointerEvent` and `KeyEvent` (keysym from `key`). Ledger records per batch: clicks as `pane_action {actor: human:<login>, kind: click, point, box?, label?}`; key and text runs as `{kind: type, chars: N}` with no characters (architecture 9.4 rule 10).

### 10.7 Dashboard sockets

| Socket | Served by | Carries | Opened when |
|---|---|---|---|
| Aux WebSocket (`aux.v1`, existing) | A1 behind K9 | `pane.list`, `pane.watch {pane_id\|*, profile}` and `pane.unwatch`, `pane.timeline {pane_id, from_step?}`, `pane.replay {pane_id, from_t_ms?}`; server pushes overlay items as JSON text messages `{"m":"pane.overlay", ...10.3}` and frames as binary messages `[u32 big-endian header length][JSON header of 10.2][JPEG]` | Any canvas, tile or replay is visible |
| Core lease endpoint | K9 | `POST /core/pane/<node>/<pane>/lease {op, note?}` → reply of 10.5 | Take over, hand back, pause, resume buttons |
| Core input WebSocket | K9 | `WS /core/pane/<node>/<pane>/input?lease_id=...`; client sends 10.6 batches without `login` and `seq` (K9 adds them from `WhoIs` and its counter) and an empty heartbeat every 5 s | Only while this login holds the human lease; K9 closes it on any lease change |

### 10.8 Replay storage format

**Frames.** Each sampled frame is one masked JPEG blob (`image/jpeg`) in the pane node's blob store via `blob.put`; content addressing stores an identical frame once. Unmasked frames are never written.

**Reel manifest** (blob, `application/json`, JCS), one per 60 s segment and one at pane close:

```json
{ "v": 1, "type": "PaneReel", "pane_id": "p-...", "node_id": "m-...", "segment": 12,
  "pane_opened_at": "2026-11-20T09:00:00.000Z", "source": "cdp",
  "from_t_ms": 720000, "to_t_ms": 780000,
  "events": { "from_seq": 50211, "to_seq": 50263 },
  "prev_manifest": "sha256:...",
  "frames": [
    { "t_ms": 720004, "sha256": "sha256:...", "reason": "key",
      "w": 1280, "h": 800, "css_w": 1280, "css_h": 800, "scale": 1,
      "scroll_x": 0, "scroll_y": 340, "step": 41 },
    { "t_ms": 721530, "sha256": "sha256:...", "reason": "before", "step": 42, "...": "..." },
    { "t_ms": 721810, "sha256": "sha256:...", "reason": "after", "step": 42, "...": "..." },
    { "t_ms": 722400, "sha256": "sha256:...", "reason": "settled", "step": 42,
      "retain_until": "2027-11-20T00:00:00Z", "...": "..." } ] }
```

`reason` is `key` (every 10 s while changing), `before`, `after`, `settled` (per action), `withheld` (no `sha256`; marks a gap) or `end`. `prev_manifest` chains the segments of one pane; each manifest is also bound by the `pane_reel` ledger event, so the reel is as tamper-evident as the ledger. A frame entry carries its own `retain_until` when it belongs to an irreversible action (`pane.replay_irreversible_days`); otherwise the manifest's `pane_reel.retain_until` applies (`pane.replay_days`).

**Replay.** `pane.replay` returns the manifests and the `pane_action`, `lease_change` and `pane_opened`/`pane_closed` events between `events.from_seq` and `to_seq`; the canvas shows, for any time T, the latest frame with `t_ms` at or before T and redraws the overlay with the live rules of 10.3. The timeline (E16-S11) is the `pane_action` list; jumping to a step seeks to that step's `before` frame.

**Retention and GC.** K3 runs a daily job: a frame blob is deleted when every manifest entry that references it is past its retention, or, past `pane.replay_max_gb`, oldest first except entries with their own `retain_until`. Each run writes one `blob_expired` event. Manifests are kept (a few KB each), so the timeline still lists every step and shows "expired" where a frame is gone; the ledger chain is unaffected because events hold hashes, not frames.

**Across the fleet.** Reels stay on the pane's node. The overlord dashboard asks for them with `view.request {view: "pane.replay"}`; frames come through the object store on demand (`OBJ TRELLIS_REELS`, 24 h TTL cache on the overlord). Frames bound to an irreversible action are pushed to the overlord when the approval is decided, so audit evidence survives the loss of the minion (E22-S02).

### 10.9 Aux interfaces

```ts
// Frame source behind the App Canvas (ADR-007: one viewer, two sources).
export interface FrameSource {
  kind: "cdp" | "desktop";
  start(profile: WatchProfile, onFrame: (f: RawFrame) => Promise<void>): Promise<void>; // onFrame resolves = ack
  stop(): Promise<void>;
  thumb(widthPx: number): Promise<RawFrame>;
  input(ev: InputEvent[]): Promise<void>;           // called only by PaneLease holder checks
  maskBoxes(): Promise<Box[] | "unknown">;           // CSS px; "unknown" withholds the frame
}
export interface RawFrame { jpeg: Uint8Array; w: number; h: number; cssW: number; cssH: number;
  scale: number; scrollX: number; scrollY: number; tMs: number; cdpTs?: number; }
export type WatchProfile = "full" | "phone" | "thumb";
export interface PaneLease {
  state(): { state: "agent" | "human" | "paused"; holder: string; leaseId?: string };
  apply(req: LeaseRequest /* 10.5, core-verified */): Promise<LeaseReply>;
  yieldToPaused(by: "agent" | "a10", reason: string): Promise<void>;
}
```

*End of detailed design v0.2.*
