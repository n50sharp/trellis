# Spec 008, sprint 8: the agent drives one web app on a minion while the owner watches, takes over and approves

Milestone: inserted by the owner into MVP-M2 (Cheng, 2026-11-23: "Next sprint: build a small working slice of app
control first (about 1 sprint; the rest shifts back by one)"; reason: controlling and monitoring apps running in
Trellis is the main risk and must be reduced early). Plan: `plan.md`; M2 plan `specs/006-m2-the-fleet/plan.md`
(sprints renumbered: old 8, 9, 10 are now 9, 10, 11). 44 PRD points pulled forward from R2 (E16), all of them left
after the code audit (`current-state.md`). Release labels in the PRD are unchanged (decision G in `plan.md`).
Stories (slice part only): E16-S01, E16-S02, E16-S03, E16-S04, E16-S05, E16-S09, E16-S10, E16-S11, E16-S15, E16-S17.
Builds on: sprints 1-7 (sandboxed launch as the agent user, ledger, blob store, policy with `ask`, approvals,
network fence, realm and node keys, NATS fleet link, overlord front door :4443).

## Outcome
On a Linux minion, an agent calls `pane.open` with an app URL. The minion core launches a pinned headless Chromium
as that agent's OS user, inside the agent sandbox, with a fresh profile for that app and no debugging port: CDP runs
over a pipe that only the core holds and relays to the pane controller (A10) in aux. The browser reaches the network
only through a per-pane CONNECT tunnel in the core that checks Cedar for every host and port. The agent reads the
page as a compact accessibility snapshot with stable refs and acts with `pane.act` (click, type, key, scroll,
navigate, select, wait, batch). Every action is a `pane_action` ledger event written before the CDP call, with
before and after frames stored as blobs. A click the classifier calls irreversible (pay, delete, send, accept terms)
waits: an approval request bound to the exact action digest, a lock on the canvas, and the click runs once only
after the owner approves.

On the overlord, the owner opens `http://<overlord>:4443/canvas/` from one of his own tailnet devices. He sees the
pane live on an HTML canvas (screencast frames, 10 to 15 fps target), an overlay of what the agent does, and a side
panel with the numbered steps, the pending approval (approve, deny) and the lease buttons. He takes over, clicks and
types on the same canvas, and hands back with a note; the agent's next turn gets a fresh snapshot and the note. Frames
travel minion to overlord on non-durable signed NATS subjects; lease changes and input travel overlord to minion as
realm-signed messages bound to the lease id.

## Not in this sprint (stays in R2 or R3, points stay on the story)
- Windows minion panes (E16-S01, 2 points): sprint 10 (the Windows sprint). What it needs is in `current-state.md`.
- Page-provided tools tier (WebMCP) and snapshot diff plus the 3k-token median gate (E16-S02, 5).
- Phone profile and the adaptive quality step-down (E16-S03, 2); phone tap and on-screen keyboard (E16-S09, 1).
- Scroll arrow, navigation toast, dialog overlay items (E16-S10, 2); step-to-replay jump (E16-S11, 1).
- Viewer, approver and owner roles (E16-S15, 2): the slice admits only the tailnet owner's untagged devices (E30).
- Agent chat in the side panel and resizing (E16-S17, 2).
- Vault login fill (E16-S06), frame masking (E16-S12), replay (E16-S13), canvas board (E16-S14), extension (E16-S18),
  tier-0 API read (E16-S19..S21), virtual-desktop fallback (E16-S08, S16).
- The full dashboard, navigation and the :443 front door (E17, sprint 11). The canvas page is standalone.

## Environment
- Tailnet, tags, keys and the LXD pattern of e2e007, unchanged. Overlord core in a throwaway LXD container as root;
  the Linux minion is a second LXD container joined with the sprint-7 install line; the owner device is the host's
  own Tailscale (untagged, owner login), which reaches :4443 directly.
- The test app `testdata/apps/shop/` (static pages plus a tiny recorder) is served from a third container on the LXD
  bridge; the default policy for the suite allows exactly that host and port. No internet in the suite.
- Chromium: pinned `chrome-headless-shell` (Chrome for Testing) for linux64 in the platform pack, path and SHA-256
  in `core.toml` `[pane]` (decision A). The orchestrator fetches it once; builders never download it. Unit tests
  that need a real browser run only when `TRELLIS_TEST_CHROME` names a binary, and skip otherwise.

## Scenarios (acceptance, suite `e2e008`, privileged, orchestrator-run)
1. **Open, isolated.** The agent opens the shop app. Within 10 s: `pane_opened` in the minion ledger; the Chromium
   processes run as `trellis-a-<agent>` inside the agent's cgroup; `ss -ltnp` shows no listening socket owned by any
   of them; the profile dir is `<agent home>/panes/<app-slug>/`. A second app gets a second profile: a cookie set by
   app A is absent in app B (checked through the recorder).
2. **Egress by policy.** Navigation to the shop host succeeds. Navigation to any other host fails, with a `forbid`
   or `ask` decision ledgered (host and port, never the path or query). `169.254.169.254` in five spellings (decimal,
   hex, octal, IPv6-mapped, `metadata.google.internal`) is refused before any connect.
3. **Drive.** The agent searches for an order and opens it using snapshot refs. Each step is a `pane_action` with
   `tier: ax`, `step` 1..N, `before_hash`, `after_hash`, `actor: agent`, `summary`, and both hashes are blobs on the
   minion. A ref taken before a navigation fails with `stale_ref`; a snapshot is at most 15k characters.
4. **Watch live.** A stream from `/canvas/<node>/<pane>/stream` on the overlord gets frames while the test app
   animates: median at least 8 fps and frame age (capture to receipt) median at most 500 ms over 20 s (targets; the
   suite records the numbers and fails only below 5 fps or above 1,000 ms). Each overlay `action` item carries the
   same `event_id` as the ledger event. 20 s after the stream closes, the minion sends no frames.
5. **Irreversible click waits.** The agent clicks "Delete order". The `pane_action` has `result: waiting` and an
   `approval_request_id`; the stream carries a lock item; the recorder shows no DELETE. Approve through the canvas:
   the click runs once (one DELETE), and an `action_update` with `approval_state: approved` follows. Consuming the
   same approval again returns `E_CONFLICT`. A second irreversible click is denied: result `denied`, no request
   reaches the app. An approval expires after 120 s as `expired`, never as approved.
6. **Take over and hand back.** The owner takes over: `lease_change agent→human`; the agent's next `pane.act`
   returns `E_FORBIDDEN` naming the holder. The owner clicks and types "hello-takeover" through `/input`: the page
   changes; the ledger has a human click and `{kind: type, chars: 14}`, and the string `hello-takeover` appears in
   no ledger, blob manifest or log on either node. A batch with a stale `lease_id` and one older than 2 s are dropped
   and counted. Hand back with a note: the agent's next turn gets a fresh snapshot and the note. With no input for
   30 s while human-held, the lease goes to `paused`, never to `agent`.
7. **Trust boundaries.** `/canvas/` from a tagged node (the minion) gets 403. A `live.input` or `live.lease` message
   published on NATS without a realm signature is dropped and counted by the minion core; minion aux cannot publish
   `live.lease` or `live.input` (origin `core` only). A10 refuses an agent `type` into a password field (`BLOCKED`).
8. **Stop and verify.** Emergency stop on the minion kills the browser and writes `pane_closed {reason: stop}`.
   `ledger.verify` passes on both nodes; the sprint-4 to sprint-7 suites stay green.

## Design decisions
1. **CDP pipe stays in the core; A10 gets a relayed stream (no fd passing).** The core launches Chromium with the
   pipe on two fds it creates and keeps. A10 opens `pane.cdp {pane_id}`, an upgraded raw stream on the core API (the
   `api/takeover.go` pattern), carrying NUL-delimited CDP JSON both ways, unparsed by the core. Why: same code on
   Linux and Windows (no SCM_RIGHTS, no handle duplication across users), the core can cut the stream on stop or
   lease loss, and aux (`trellis-svc`) never holds a handle into the agent's process. Cost: one copy loop in the core
   (about 60 lines). fd numbering under bwrap (fd 3 is seccomp) is settled by spike O8a: `--remote-debugging-io-pipes`
   if available, else a remap in the sandbox launcher.
2. **`proc.launch` kind `pane`, argv built by the core.** Caller (aux) gives only `owner_agent`, `app_origin`
   (https or http origin, no path) and `viewport`. The core builds the argv from a fixed list (headless, pipe,
   user-data-dir, proxy, no first run, no extensions, no sync, no default apps, disabled background networking,
   `--host-resolver-rules` that map every host to NOTFOUND except through the proxy) and the binary from `[pane]`
   (SHA-256 checked at each launch). An aux bug cannot pass a flag.
3. **Pane egress: per-pane CONNECT tunnel in the core.** Chromium gets `--proxy-server=http://127.0.0.1:<port>`, a
   port in the owning agent's fence range, served by the core for that pane only. Each CONNECT (and plain-http
   request) is a Cedar `net.request` decision with `scheme: tunnel`, host and port; metadata and loopback stay
   forbidden; no TLS interception (the core sees host and port only). The proxy requires a per-pane token; A10
   answers Chromium's proxy auth challenge over CDP (`Fetch.authRequired`), so another process of the same agent
   cannot use the tunnel. Each tunnel is audited (host, port, bytes, duration, decision) through the existing egress
   audit path.
4. **Display goes through overlord aux, control through overlord core.** The front door :4443 gets `/canvas/`. Core
   checks `WhoIs`: only an untagged device of the tailnet owner passes (else 403). `GET` routes (page, pane list,
   stream) are reverse-proxied by the core to overlord aux on its local canvas socket, with the login in a header
   the core sets. `POST .../lease`, `POST .../input` and `POST /canvas/approvals/<id>` are handled by the core: lease
   and input become realm-signed `live.lease` and `live.input` (design 10.5, 10.6); approvals call the existing
   decide path as principal `human:<login>`. Aux can never grant a human lease or forge input.
5. **No WebSocket in the slice.** Design 10.7 names WebSockets; neither the core nor aux has a WebSocket server and
   no new dependency is allowed. The stream is one long `GET` with chunked transfer carrying the same binary framing
   as 10.7 (`[u32 big-endian header length][JSON header][body]`, body JPEG for frames, empty for overlay and lease
   items whose JSON is in the header), read with `fetch()` and a `ReadableStream`. Input is `POST` batches of 10.6
   (at most 64 events, sent every 50 ms while events exist; mouse moves coalesced to 30/s). Latency on the tailnet is
   the same order as a WebSocket; E17 may switch both to WebSockets later without changing 10.2, 10.3 or 10.6.
6. **Live relay.** Minion aux publishes with `live.publish` (HTTP POST, header of 10.1 without `realm`, `epoch`,
   `sender`, `seq`, `sig`); the core fills and signs with the node key and publishes on plain NATS
   `m.<id>.live.frame.<pane>` / `m.<id>.live.overlay.<pane>`, never JetStream, never the outbox; a full or offline
   link drops (`dropped: true`). Overlord core verifies per 10.1 and hands verified messages to overlord aux through
   `live.subscribe`. Overlord aux sends `live.watch` every 5 s per open stream (`until` 15 s). Minion core verifies
   realm-signed `live.lease` and `live.input` and delivers them to minion aux through `live.subscribe`; replies go
   back with `live.reply`.
7. **Lease.** A10 holds it, per architecture A10 lease table and design 10.5. Refs carry the lease id: taking over
   invalidates every agent ref and ends a running batch (`controller_paused`).
8. **Irreversible actions.** A10's classifier (ported from hermes-browser-extension `browser-control-safety.mjs`,
   MIT, with attribution) labels each action SAFE, APPROVAL or BLOCKED from the target's role, name, input type,
   autocomplete token, form action and button text. BLOCKED: agent typing into password, payment or one-time-code
   fields. APPROVAL: classes `pay`, `delete`, `send`, `accept_terms`, `submit_unknown_form` (Cedar action `app.act`,
   default `ask`). A10 computes `digest = sha256(JCS{pane_id, document_generation, ref, kind, text_sha256?,
   origin})`, calls `escalate {op: "app.act", args: {pane_id, step, digest, class, label, origin}}` (allowed for
   aux for this op only), shows the lock, waits at most 120 s (`escalation.status wait_ms`), and before the CDP call
   calls `escalation.consume {escalation_id, digest}`: single use, `E_CONFLICT` if used or digest differs, `E_EXPIRED`
   past expiry. The op has no helper executor; the broker never runs it.
9. **Ledger first, then CDP, then overlay.** `pane_action` (design 3 plus the 10.3 fields) is appended before the
   CDP call with `result: ok` for SAFE (a failure follows as `action_update`) or `waiting` for APPROVAL. Before and
   after frames: `Page.captureScreenshot` JPEG q60, stored with `blob.put` (new handler), hashes in the event.
   Human actions are ledgered as `actor: human:<login>`, clicks with point and box, typing as `chars: N`.
10. **Frames.** `Page.startScreencast {format: jpeg, quality: 70, maxWidth: 1280, maxHeight: 800}` only while a
    `full` watch is live; ack only after `live.publish` returns (back-pressure, newest wins). Keep-alive frame every
    5 s. Frame cap 512 KB (re-encode lower). No masking (no vault fill in the slice, decision 8 BLOCKED rule).
11. **Canvas page.** Plain ES modules, no build step, no framework, served by overlord aux from
    `aux/packages/canvas/static/`. Two stacked canvases (frames, overlay); side panel with numbered steps
    ("3. Typed 5 characters into Search", tier, result), pending approval card (what, class, label, origin, expiry,
    approve, deny) and lease buttons (take over, hand back with note, pause, resume). All page text drawn as text
    (`textContent`, `fillText`), never HTML.
12. **Points pulled forward keep their R2 label.** The PRD rows stay R2; the slice is recorded in the changelog and
    in the M2 plan. M2 grows by one sprint, not by 44 points of MVP scope.

## Result
(filled after e2e008)
