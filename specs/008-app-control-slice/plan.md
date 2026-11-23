# Plan 008, sprint 8: app control slice (APPROVED by owner 2026-11-23: "start the next sprint"; decisions A-J on the defaults)

Why this sprint exists: Cheng, 2026-11-23 (Trellis topic): "Next sprint: build a small working slice of app control
first (about 1 sprint; the rest shifts back by one)". Controlling and monitoring apps running in Trellis is the main
risk, so it is reduced now instead of in R2. M2 plan: `specs/006-m2-the-fleet/plan.md` (old sprints 8, 9, 10 are
now 9, 10, 11). Spec: `spec.md`. Tasks: `tasks.md`. Code audit: `current-state.md`. Card draft (dry-run only):
`../../scripts/s8_app_control_cards.py` in the harness workspace. All numbers below come from its `--totals`.

**Size: 44 PRD points** (aim was 35 to 48), all pulled from R2 stories of E16, all left after the audit (no browser
code exists). 12 cards: 11 builder cards plus the e2e008 suite. Core estimate 1,190 first-party lines (caps 1,480;
2,142 at the sprint-6 overrun) against 3,881 lines of headroom under the 40,000 ceiling.

| Story | Slice | What the slice takes | Deferred (stays in R2) |
|---|---|---|---|
| E16-S01 isolated browser | 6 of 8 | Linux: pinned headless Chromium as the agent user, profile per app, CDP pipe only, egress tunnel by policy | Windows minion (2) |
| E16-S02 tiered driver | 8 of 13 | Accessibility tier with stable refs and budgets, raw tier, 20 actions plus batch, error codes, untrusted page text | Page-provided tools tier and its untrusted descriptions (3); snapshot diff and the 3k-token median gate (2) |
| E16-S03 live canvas, lease | 6 of 8 | Screencast to canvas, full profile 10-15 fps target, frames only while watched, lease agent/human/paused, hand back with fresh snapshot, latency measured | Phone profile and adaptive step-down (2) |
| E16-S04 actions recorded | 3 of 3 | Ledger-first `pane_action` with overlay fields, before and after frames as blobs | — |
| E16-S05 irreversible approval | 3 of 3 | Classifier, Cedar `app.act` default ask, approval bound to the action digest, single use | — |
| E16-S09 owner drives | 4 of 5 | Take over through the core, mouse, wheel, keys, paste, paused on silence, count-only typing records | Phone tap and on-screen keyboard (1) |
| E16-S10 overlay | 3 of 5 | Cursor, click ripple, target box and label, typed bubble, lock badge, linked to steps | Scroll arrow, nav toast, dialog item (2) |
| E16-S11 numbered steps | 2 of 3 | Live numbered list, tier and result, click highlights | Jump to replay (1, with E16-S13) |
| E16-S15 across the fleet | 6 of 8 | Signed live subjects minion to overlord, realm-signed lease and input | Viewer, approver, owner roles (2, with E30) |
| E16-S17 side panel | 3 of 5 | Panel beside the canvas: steps, approval card, take over and hand back | Agent chat in the panel, resize (2) |

**Minimal page the slice needs** (E17 full dashboard is sprint 11): one standalone page at
`http://<overlord>:4443/canvas/`, owner devices only: a pane picker, the canvas (frames plus overlay layer), and the
side panel (numbered steps, pending approval card with approve and deny, lease bar with take over, hand back with
note, pause, resume). No navigation, no login page (identity is Tailscale `WhoIs`), no other screens. E17 later wraps
it in the dashboard shell and may switch its transport to WebSockets without changing the message formats.

**Windows minion.** Needs: Chromium in the Windows platform pack; launch from LocalSystem with
`CreateProcessAsUser` and an explicit inherited-handle list for the two CDP pipe handles
(`--remote-debugging-io-pipes`); the WFP loopback exception for the tunnel port (same rule as the Linux fence);
Chromium's own sandbox under the restricted agent token with Defender and Bitdefender on (`[UNVERIFIED]`); an
e2e008 Windows lane on ryzen. **Does not fit** in sprint 8: the fleet lessons of 2026-11-23 show a Windows remote
lane costs days on its own (SYSTEM-only `CreateProcessAsUser`, handle inheritance, ACLs). Recommended: one card in
sprint 10 (the Windows sprint), after the SCM service, carrying the 2 points of E16-S01 (decision H).

## Shape of the sprint
- Wave 0 (orchestrator): spike O8a first (Chromium as the agent user inside bwrap, pipe fds, nested sandbox, fps
  and CPU), then the shared contracts: live fleet kinds and natsx subjects, `pane_*`/`lease_change` payload schemas
  (no new event kind), core API entries (`proc.launch` kind `pane`, `pane.cdp`, `escalation.consume`, `escalate` op
  `app.act` for aux, `blob.put`), Cedar `app.act` and `scheme: tunnel`, core and aux extension points, the pinned
  browser in the platform pack.
- Wave 1: 6 parallel cards, 22 points, about 830 core lines: pane launch and CDP relay, pane tunnel, live relay,
  approvals and blob.put (core); CDP driver and canvas logic plus the test app (aux).
- Wave 2: 4 parallel cards, 21 points, about 220 core lines: overlord canvas front door (core); A10 controller, A10
  live loop, canvas server and page (aux).
- Wave 3: 2 cards, 1 point, about 80 core lines: wiring and config; the e2e008 suite.
- Then the orchestrator runs e2e008 on the real tailnet and the owner watches one live session (O8k).

## Exit test
Suite `e2e008`, privileged, orchestrator-run, in `scripts/e2e008.sh` (same pattern as e2e007: overlord core as root
in a throwaway LXD container, the Linux minion joined by the sprint-7 install line in a second container, the shop
test app in a third, the host's own Tailscale as the owner device). Scenarios 1 to 8 of `spec.md`: open isolated,
egress by policy, drive with refs, watch live (fps and frame age recorded), irreversible click waits for approval and
runs once, take over and hand back with no typed characters stored anywhere, trust boundaries (non-owner 403, unsigned
lease or input dropped, aux cannot forge origin core), stop and ledger verify. Builders never run it (fleet lesson
2026-11-22: no root-only test in an accept line); their accept lines run unit and `--dry` checks only.

## Owner decisions (DECIDED (owner 2026-11-23): all on the recommended defaults; J: e2e008 uses the shop test app; for O8k the owner chose a LOCAL install of God's Eye View (github.com/bilawalsidhu/gods-eye-view @d9d79eb, keyless, vite on :4173) in LXD container trellis-gev on the Linux box, not the public godseye.watch; only its host and the map-data hosts it needs are allowed in policy for that session)

Builders (owner 2026-11-23): mostly t3-claude, some t3-agy. t3-agy: T091, T094, T095 (aux, no trust boundary of their own); every core, security and trust-boundary card, wave 0 and the e2e008 suite on t3-claude.

**A. Which browser binary.** *Recommended:* the pinned `chrome-headless-shell` build of Chrome for Testing (linux64),
SHA-256 in `core.toml` `[pane]` and in the platform pack, checked at every launch, updated by the orchestrator only.
Ubuntu ships Chromium only as a snap, which cannot run as another user with a profile outside its confinement; Debian's
deb would work on Debian only; full Chrome brings auto-update and more surface. Cost: we track Chromium security
releases ourselves (one checksum bump per release).

**B. Chromium's own sandbox inside the Trellis sandbox. DECIDED (owner 2026-11-23, "ignore all the risk at this point, too much safeguards"): `--no-sandbox` for the slice, repo seccomp unchanged (spike O8a: Chromium's sandbox needs CLONE_NEWUSER, which the repo filter denies); revisit in R2.** *Recommended:* keep Chromium's sandbox on if spike O8a
shows it starts inside bwrap (nested user namespace). If it does not, run with `--no-sandbox` for the slice, with
the Trellis sandbox (agent uid, bwrap, seccomp, cgroup, nftables fence, tunnel-only egress) as the boundary, and
revisit before E16 ships in R2 (option: a seccomp profile that allows Chromium's namespace sandbox). Accepted risk if
taken: a renderer exploit reaches the agent user's files (the agent's own workspace and pane profiles), not the
core, the vault or other agents.

**C. Where the canvas page is served.** *Recommended:* `/canvas/` on the overlord's existing tsnet front door
**:4443**, plain HTTP inside WireGuard, the same trust choice as sprint-7 decision C. No new port anywhere; the
minion still has no listener. Alternative: wait for the :443 front door of E17 (sprint 11), which delays the risk
reduction this sprint exists for.

**D. Who may watch and take over.** *Recommended:* only untagged devices of the tailnet owner login
(`fleet.owner_login`, checked by `WhoIs` on every request); everyone else 403. Roles (viewer, approver) come with
E30. A shared or borrowed owner device can therefore drive panes; acceptable while Cheng is the only user.

**E. Pane egress.** *Recommended:* a per-pane CONNECT tunnel in the core with a Cedar decision per host and port,
no TLS interception, metadata and loopback refused, `ask` treated as refuse (no egress approval flow in the slice).
The default policy allows no app host: the owner names each app host in policy (one rule per app). Alternative:
open the nftables fence for the browser's uid; rejected, because the fence works by address and cannot say "this
app's host only".

**F. Irreversible classes and approval rules.** *Recommended:* classes `pay`, `delete`, `send`, `accept_terms`,
`submit_unknown_form`; approval waits at most 120 s, then `expired` (the agent gets `approval_denied` and must
snapshot before repeating); approve and deny from the canvas only (phone and notification approvals are E29 and
E17-S07). Agent typing into password, payment and one-time-code fields is BLOCKED outright until vault fill (E16-S06)
lands, so no secret can reach a frame without masking (E16-S12 is deferred).

**G. PRD release labels.** *Recommended:* keep the R2 labels on all E16 rows; record the slice in the PRD changelog
and in the M2 plan. MVP stays 629 points, M2 stays 283 points over sprints 6, 7, 9, 10 and 11, and the M2 exit test
moves one sprint later. Alternative: relabel the 44 slice points to MVP (MVP 673); it changes no work, only reporting,
and splits stories across releases.

**H. Windows minion panes.** *Recommended:* not in sprint 8; one card in sprint 10 (Windows sprint, after the SCM
service) for the Windows launch and an e2e008 Windows lane, carrying E16-S01's 2 remaining points.

**I. Core line budget.** The headroom of 3,881 lines must also carry sprints 9 to 11 (fleet work and memory, Windows
service and overlord, dashboard). This sprint's estimate is 1,190 (2,142 at the sprint-6 overrun). *Recommended:*
cards stop at their caps (total 1,480); if the size gate fails after wave 2, the orchestrator moves the plain-http
path of the tunnel and `trellisd pane list` out before anything else, and the owner decides before sprint 9 between
raising the 40,000 ceiling and moving more of old sprint 8 (fleet work) into aux.

**J. First real app.** *Recommended:* e2e008 uses only the shop test app. For the owner look (O8k) the owner names
one real web app that needs no login (logins wait for vault fill, E16-S06); its host is added to policy for that
session only.

## Risks
- **Chromium as the agent user on a minion.** Snap Chromium is unusable (decision A). Inside bwrap Chromium needs a
  writable `/dev/shm` sized for the compositor, fonts (a minimal container renders blank text without
  `fonts-dejavu-core` or similar), and a nested user namespace for its own sandbox (decision B). Memory is about
  150 to 300 MB per pane `[UNVERIFIED, O8a]`; the cgroup cap of the agent must allow it. A crashed browser must end
  the pane with `pane_closed {reason: crashed}`, never leave a zombie lease.
- **CDP over the pipe only.** fd 3 is the seccomp program under bwrap, and `--remote-debugging-pipe` expects fds 3
  and 4: O8a decides between `--remote-debugging-io-pipes` and an fd remap. The core relays the stream (decision 1),
  so no fd or handle ever crosses into aux. A browser flag that opens a port (`--remote-debugging-port`) can never be
  passed: the argv is built by the core from a fixed list and golden-tested.
- **No tailnet port.** Chromium never listens; the tunnel listens on 127.0.0.1 in the agent's own fence range and
  needs a per-pane token; the canvas rides the existing :4443. e2e008 scenario 1 checks `ss -ltnp` for every
  browser process.
- **Frame rate and bandwidth.** Headless screencast sends frames only on repaint and its rate falls under CPU
  pressure; JPEG q70 at 1280x800 is about 40 to 90 KB per frame, about 0.6 to 1 MB/s at 12 fps per watched pane
  through the overlord `[UNVERIFIED, O8a and e2e008 scenario 4]`. NATS default max payload is 1 MB, above the 512 KB
  frame cap. Ack-after-publish keeps a slow viewer from building a backlog. The suite fails only below 5 fps or
  above 1,000 ms; the 10-15 fps and 500 ms targets are recorded, not gated.
- **Untrusted page content.** Snapshot text, labels and titles come from the web page and may carry prompt
  injection; they are tagged untrusted (E10-S06), drawn as text only, and every irreversible step needs the owner.
  The approval digest includes the document generation, so a page that changes under the agent invalidates the
  approval (`stale_document`) instead of approving a different click.
- **New contracts in four core packages at once** (proc, egress, live, broker): wave 0 lands every schema and hook
  first so wave-1 files stay disjoint; `core/internal/api` gets three new files from three cards (no shared file).
- **Shifted M2.** The M2 exit test moves from sprint 10 to sprint 11; the postponed 7-day M1 soak stays after M2.

## Carried
- Sprint 4 to 7 suites stay green; e2e007 must pass on main after wave 3.
- Deferred parts listed per story above and in `spec.md` "Not in this sprint" stay in R2 with their points.
