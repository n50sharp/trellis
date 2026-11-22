# natsx: the overlord's in-process NATS JetStream (K14)

Spec 006 design decisions 3 and 4, scenarios 7 and 8; architecture K14, ADR-002, 8.2 to 8.4; story E12-S05.

## How clients get in

```
minion --tsnet--> injected listener (tsnet :4222) --splice--> 127.0.0.1:<random> nats-server
overlord core ---- net.Pipe (nats.InProcessServer) --------------------------> nats-server
```

- nats-server v2.15.3 has no option that takes a `net.Listener`. It binds `127.0.0.1:0`, and `Start`
  runs an accept loop on the injected listener that splices each connection to it. Each splice records
  `loopback source address -> original remote address` before any byte is copied.
- The authenticator (`server.Authentication`) maps the address the server sees back through that table,
  calls `WhoIs(original)` and then `Lookup(nodeKey)`. It admits only `tag:trellis-minion` or
  `tag:trellis-pending` nodes with an active registry row. A direct loopback connection has no row in
  the table and is refused (`not_spliced`).
- The overlord's own client (`Server.Connect`, `Server.JetStream`) is an in-process pipe with a random
  token made fresh on each start. A wrong token is refused (`bad_token`).
- No HTTP monitor, cluster, leafnodes, gateways or websockets. Signals are off, and logs go through a
  bounded slog logger (512 bytes per line, 20 lines/s, burst 100, drops counted).
- `Config.OnReject(addr, reason)` sees every refusal (reasons are the `Reject*` constants), so the caller
  can append `peer_rejected`.

## Subjects (relative layout, architecture 8.2)

| Subject | Direction | Carrier |
|---|---|---|
| `trellis.v1.m.<id>.cmd.<kind>` | overlord -> minion | stream `CMD_<id>`, durable consumer `<id>` |
| `trellis.v1.m.<id>.evt.<kind>` | minion -> overlord | plain or stream (EVT, later card) |
| `trellis.v1.m.<id>.req.<kind>` | minion -> overlord | request-reply, reply in `_INBOX.<id>.>` |
| `trellis.v1.all.<kind>` | overlord -> all | broadcast |
| `trellis.v1.sys.<kind>` | overlord -> all | realm announcements (`sys.realm`) |

## Per-node permissions (`NodePermissions(id)`)

- Publish: `trellis.v1.m.<id>.evt.>`, `trellis.v1.m.<id>.req.>`, `$JS.API.CONSUMER.INFO.CMD_<id>.<id>`,
  `$JS.API.CONSUMER.MSG.NEXT.CMD_<id>.<id>`, `$JS.ACK.CMD_<id>.<id>.>`. It may also reply to a request it
  received (response permission, one reply each).
- Subscribe: `trellis.v1.m.<id>.cmd.>`, `trellis.v1.all.>`, `trellis.v1.sys.>`, `_INBOX.<id>.>`.
- The client must use `nats.CustomInboxPrefix(natsx.InboxPrefix(id))`.
- The overlord's internal client has no restrictions.

## Command streams (`EnsureMinionStream`)

`CMD_<id>` on `trellis.v1.m.<id>.cmd.>` uses file storage under `<state>/nats` and work-queue retention.
It keeps messages for 7 days and has a 2-minute duplicate window. Every message is fsynced before its ack
because the server option `SyncAlways: true` is set, which is the same as `sync_interval: always`. The
consumer is the durable pull consumer `<id>`, with explicit ack and AckWait 30 s.
`PublishEnvelope`/`Server.PublishCommand` publish the envelope JSON with `Nats-Msg-Id = msg_id`. A
republish inside the window comes back with `PubAck.Duplicate = true`. The minion's 24 h `msg_id` table is
not in this package; it covers redeliveries after the window.
