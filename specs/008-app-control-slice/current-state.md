# Spec 008 input: what the code already does for each slice story

Checked on main at `86826c8` (2026-11-23). trellisd is 36,119 first-party lines (Windows count; Linux 33,620;
`bash scripts/core_size.sh`), budget 40,000 = ceiling 40,000, so **3,881 lines of headroom for sprint 8 and all of
the remaining M2 sprints together**. Evidence is `file:line` on that commit. Status per acceptance criterion:
**done**, **partial** or **missing**. "Slice" is the PRD points this sprint takes from the story (the rest of the
story stays in R2, see `spec.md` "Not in this sprint"). "Left" is slice points still to earn
(`scripts/s8_app_control_cards.py --totals`).

There is no browser code in the repo: no CDP client, no Chromium launch, no pane controller, no live relay, no
dashboard and no WebSocket or HTTP server in aux. What exists is the platform the slice stands on (sandboxed launch
as the agent user, ledger, blob store, policy with `ask`, approvals, network fence, a front door on the overlord).
Platform pieces earn no story points by themselves: no acceptance criterion below is met by them alone, so no
point is deducted. Left = slice for every story.

Summary

| Story | PRD pts | Slice | Status | Left |
|---|---|---|---|---|
| E16-S01 isolated browser per app | 8 | 6 (Linux) | missing (sandboxed launch, fence and policy exist) | 6 |
| E16-S02 tiered driver | 13 | 8 (ax + raw tiers) | missing | 8 |
| E16-S03 live canvas, control lease | 8 | 6 (full profile) | missing (event kind `lease_change` exists) | 6 |
| E16-S04 every action recorded | 3 | 3 | partial (event kinds, `ledger.append`, blob store library; no `blob.put` handler) | 3 |
| E16-S05 irreversible actions need approval | 3 | 3 | partial (Cedar `ask`, approvals store and decide; no app action, no aux request path) | 3 |
| E16-S09 owner drives on the canvas | 5 | 4 (desktop input) | missing (raw-stream upgrade pattern exists) | 4 |
| E16-S10 action overlay | 5 | 3 (click, box, typed bubble, lock) | missing | 3 |
| E16-S11 numbered steps | 3 | 2 (live list) | missing | 2 |
| E16-S15 canvas across the fleet | 8 | 6 (owner only, no roles) | missing (front door :4443, NATS link exist) | 6 |
| E16-S17 agent side panel | 5 | 3 (steps, approvals, take over) | missing | 3 |
| **Total** | **61** | **44** | | **44** |

---

## E16-S01 isolated browser per app (slice 6 of 8; Windows 2 stays)

| Criterion | Status | Evidence |
|---|---|---|
| One browser profile per app; no shared cookies | missing | `proc.launch` accepts only kind `agent` (`core/internal/proc/proc.go:46`, rejected at `proc.go:290-291`); `LaunchParams` has no app or profile field (`proc.go:156-163`). No Chromium binary in any platform pack; the host has only `/snap/bin/chromium` (snap, cannot run as another user with an outside profile dir) and `/usr/bin/google-chrome`; the LXD minion images have none. |
| Control port loopback only, never the tailnet | missing (better target: no port at all) | ADR-007 wants `--remote-debugging-pipe` (fds 3 and 4). `supervisor.Spec` has no extra-files field (`core/internal/supervisor/supervisor.go:88-100`). Inside bwrap fd 3 is already the seccomp program (`core/internal/sandbox/sandbox_linux.go:277`, `:399`), so the pipe cannot sit on fd 3/4 unchanged: spike O8a. Launch as the agent uid exists (`core/internal/supervisor/launch_linux.go:107`). |
| Egress limited by policy (E10) | partial | Fence drops all agent-uid output except loopback to the agent's own port range (`core/internal/fence/fence.go:19-34`, architecture 3.3). Core egress is a profile-based HTTP request proxy with a Cedar `net.request` check (`core/internal/egress/egress.go:148-158`), not a forward proxy: a browser cannot use it. Cedar has `permit-agent-core-net` (`policy/default.cedar:20`) and `forbid-net-metadata-and-loopback` (`policy/default.cedar:127`). Missing: a CONNECT tunnel the pane's Chromium can use. |

Windows (2 points, not in this sprint): Chromium in the Windows platform pack; launch from LocalSystem with
`CreateProcessAsUser` and an explicit inherited-handle list for the two CDP pipe handles
(`--remote-debugging-io-pipes`); WFP loopback exception for the tunnel port (the same exception as the Linux fence,
`core/internal/fence/wfp_windows.go`); Chromium's own sandbox under the agent token, with Defender and Bitdefender on.

## E16-S02 tiered driver (slice 8 of 13)

| Criterion | Status | Evidence |
|---|---|---|
| Snapshot = interactive elements in the viewport; diff between actions | missing (diff deferred) | No CDP client in aux (`aux/packages/*` has no pane package; `aux/packages/tools/src/web.ts:1-3` is a text fetch through egress only). |
| Median snapshot at most 3k tokens on the test app set | missing (deferred: measured target, needs a test app set) | No test app set exists. |
| Tier 0 tried first for reads | not in scope (E16-S19, R3) | — |
| Page-provided tool descriptions are untrusted | missing (page tools tier deferred) | Untrusted tagging exists for tool output (E10-S06, sprint 7) and is reused for snapshot text. |

Slice takes: accessibility tier with stable refs bound to (pane, lease, frame, document generation), raw tier
(coordinates, keys, scroll, navigate), the 20-action vocabulary with `batch` (max 20), the model-actionable error
codes, snapshot budgets 6k/12k/15k/60k chars, untrusted tagging of all page text. Deferred (5): page-provided tools
tier (WebMCP) and its untrusted descriptions (3); snapshot diff and the 3k-token median gate on a test app set (2).

## E16-S03 live canvas and control lease (slice 6 of 8)

| Criterion | Status | Evidence |
|---|---|---|
| Screencast frames on an HTML canvas, no iframe | missing | No dashboard exists (E17 was sprint 10). Aux serves only a JSON-RPC socket (`aux/packages/aux-node/src/api.ts:482`). |
| Adaptive quality: full 10-15 fps; phone 2-5 fps; frames only while watched | missing (phone profile and adaptive step-down deferred) | `live.publish`, `live.subscribe`, `live.reply` have permission rows only (`core/internal/api/api.go:170-171`); `schema/v1/core-api.json` marks them not implemented; no live subjects in fleetd (only `evt` subjects, `core/internal/fleetd/overlord.go:238`). |
| Lease agent, human, paused; input from non-holder refused; holder always shown | missing | Event kind `lease_change` exists (`core/internal/events/events.go:52`). |
| Hand back gives the agent a fresh snapshot | missing | — |
| Frame latency at most 500 ms on the tailnet | missing (measured in e2e008) | — |

## E16-S04 every pane action recorded (slice 3 of 3)

| Criterion | Status | Evidence |
|---|---|---|
| Each action is a ledger event; screenshots stored as blobs | partial | Kinds `pane_action`, `pane_opened`, `pane_closed`, `pane_reel` (`core/internal/events/events.go:47-50`; `schema/v1/events.json:149-152`); `ledger.append` open to aux (`core/internal/api/api.go:116`). Blob store `Put` exists (`core/internal/blob/blob.go:151`) and `blob.put` has a permission row (`api.go:124`) but no handler (`core/internal/api/blob.go` serves `blob.get` only; core-api.json says not implemented). No payload schema for `pane_action` yet. |
| Event carries overlay and timeline fields | missing | Fields are specified in design 10.3, not in any schema. |

## E16-S05 irreversible actions need approval (slice 3 of 3)

| Criterion | Status | Evidence |
|---|---|---|
| Policy classes for irreversible actions; default ask | partial | Cedar `ask` effect exists (`core/internal/policy/policy.go:43-44`); no `app.act` action in `policy/schema.cedarschema` (actions at line 40 and 46 only). No classifier. |
| Approval bound to the exact action | partial | Approvals store, ticket, expiry and decide exist (`core/internal/broker/service.go:121-130`, `core/internal/api/broker.go:24`), but every op is an OS operation run by the helper (`core/internal/broker/ops.go:22-25`), `escalate` is agent-only (`api.go:128`) and nothing makes an approval single-use for a caller that executes it itself. |

## E16-S09 owner drives on the canvas (slice 4 of 5; phone tap and on-screen keyboard stay)

| Criterion | Status | Evidence |
|---|---|---|
| Take over through a core-served endpoint | missing | Overlord front door is tsnet :4443 (`core/internal/fleetd/fleetd.go:55`, `overlord.go:249`), with a plain-file handler pattern (`core/internal/fleetd/join_server.go:114`). No pane routes. |
| Mouse, wheel, keys, paste as CDP input; phone tap and keyboard | missing (phone deferred) | A raw-stream upgrade on the core API exists for takeover of agent sessions (`core/internal/api/takeover.go:37`): the pattern for the `pane.cdp` stream. |
| Input only under my lease; dropped connection goes to paused | missing | — |
| Keystrokes recorded as a count, never the characters | missing | — |

## E16-S10 overlay (slice 3 of 5)

| Criterion | Status | Evidence |
|---|---|---|
| Items drawn in step with frames | missing | — |
| Typed secrets show as •••• | missing | — |
| Each item links to its timeline step | missing | — |

Slice takes click ripple, target box with label, typed-text bubble (masked when the target is a sensitive field),
lock badge while waiting, agent cursor easing. Deferred (2): scroll arrow, navigation toast, dialog item.

## E16-S11 numbered steps (slice 2 of 3)

| Criterion | Status | Evidence |
|---|---|---|
| One step per action, tier and result shown | missing | — |
| Click a step: replay jump (E16-S13) or live highlight | missing (replay jump deferred with E16-S13) | — |

## E16-S15 canvas across the fleet (slice 6 of 8)

| Criterion | Status | Evidence |
|---|---|---|
| Frames minion to overlord on non-durable signed live subjects | missing | NATS link and node-key signing exist for `evt` (sprint 6); no `m.<id>.live.*` subject or permission. |
| Human input and lease overlord to minion as core-signed messages bound to the lease | missing | Realm key signing exists (sprint 6 `realm`); no `live.lease` or `live.input` kind. |
| Watching needs viewer, take over needs approver or owner (E30) | missing (deferred: roles are E30; the slice admits only the tailnet owner's untagged devices, by `WhoIs`) | — |

## E16-S17 agent side panel (slice 3 of 5)

| Criterion | Status | Evidence |
|---|---|---|
| Canvas plus resizable side panel with chat, steps and approvals | missing (chat and resize deferred) | No dashboard. |
| Take over and hand back from the panel | missing | — |
| Works for a pane on any minion | missing (comes with E16-S15) | — |

## Not touched by the slice (named because the stories depend on them)
- E16-S06 vault login fill and E16-S12 masking: deferred together. The slice never fills a secret, and the
  classifier refuses agent typing into password, payment and one-time-code fields (BLOCKED), so no vault value can
  reach a frame. A human typing a password while holding the lease sees the page's own dots; keystrokes are never
  recorded. Vault `Put` exists (`core/internal/vault/vault.go:258`).
- E16-S13 replay and E16-S14 board: deferred. Before and after frames of each action are stored as blobs (E16-S04),
  so the replay card later finds its frames.
