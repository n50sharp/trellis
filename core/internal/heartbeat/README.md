# heartbeat: core-only minion sender and overlord tracker (K10, K12)

Spec 006 scenario 10 and design decision 7; architecture K10 and K12; design 3.2 (`node_health`) and 4 (`heartbeat`, `heartbeat.reply`); story E18-S02.

## Minion side (`Sender`)

`Sender` runs inside the minion core with no dependency on `aux` (`AuxVersion` is `""` when aux is stopped).

- `NewSender(SenderConfig{Link, NodeID, Interval, Timeout, Info, Now, OnReply}) (*Sender, error)`
  - `Link *fleet.Link` and `NodeID string` are required.
  - Defaults: `Interval = 15s`, `Timeout = 5s`, `Now = time.Now`, `Info = zero Info`.
  - Records start time for `uptime_s`.
- `SendOnce() error` sends one `heartbeat` request via `Link.Request("heartbeat", NodeID, payload, Timeout)` with `node_id`, `core_version`, `aux_version`, `restarts`, `probation`, `uptime_s`, and `ts`.
  - Decodes `heartbeat.reply` into `Lease{Realm, Epoch, Until}` and passes it to `OnReply`.
  - Failed or timed-out requests increment `Failures() uint64` and are never queued in the outbox.
- `Run(ctx context.Context)` sends one beat immediately, then beats every `Interval` on schedule until `ctx` is canceled.

## Overlord side (`Tracker`)

`Tracker` tracks minion health on the overlord and appends `node_health` to the ledger only on state changes.

- `NewTracker(TrackerConfig{Link, Interval, Missed, Appender, Lease, Known, Now}) *Tracker`
  - Defaults: `Interval = 15s`, `Missed = 3`, `Now = time.Now`.
  - `Appender` is `Append(ctx, []ledger.Event) ([]ledger.Receipt, error)` (`*ledger.Writer` satisfies it).
  - `Known(ctx)` returns registered active node IDs; nodes never seen since tracker start count from tracker start time (`45s` with defaults).
- `Handler() fleet.KindHandler` for `Link.OnKind("heartbeat", tr.Handler())`:
  - Requires `env.Sender != "" && payload.NodeID == env.Sender`, else returns an error without recording or replying.
  - First beat of a never-unhealthy node sets `healthy` silently (no event).
  - Recovery from `unhealthy` appends `node_health {node_id, state: "healthy"}`.
  - When `m.Reply != ""`, replies via `Link.Reply(env, m, "heartbeat.reply", ...)` with `Lease()` and `ts`.
- `Check(ctx context.Context) error` evaluates all known and seen nodes; `elapsed >= Missed*Interval` transitions `healthy -> unhealthy` and appends `node_health {node_id, state: "unhealthy", missed, last_seen}` once per transition.
- `Run(ctx context.Context)` calls `Check(ctx)` immediately and every `Interval/3` until `ctx` is canceled.
- `State(nodeID string) (NodeState, bool)` and `Snapshot() []NodeState` (sorted by `NodeID`) return `{NodeID, State, LastSeen, Missed, Info}` for `fleet.status`.
