# E16 input: what Trellis takes from hermes-browser-extension

Owner decision (Cheng, 2026-11-22): do not run the extension in the fleet; keep its ideas and concepts for
Trellis, and reuse its code where it fits.

- Source: https://github.com/abundantbeing/hermes-browser-extension, commit
  `d6ba3223da762b262cfe403fcf17fd8376244748` (2026-11-21), MIT (vendored libs Apache-2.0 / MPL-2.0 / BSD).
- Reference copy (outside this repo, not built): `~/fleet-workspaces/trellis-harness/vendor/hermes-browser-extension/`.
- Audit: crew wiki `processed/research/hermes-browser-extension-audit.md` (clean: no exfiltration, no remote exec).

Third-party material. These are the author's designs; adopting one is a Trellis decision recorded here.

## Owner direction (2026-11-22)

Cheng likes the side-panel concept (an agent panel docked beside the web app it works on). Decision: **both,
in order**: first the side panel inside the Trellis dashboard next to the isolated pane (E16-S17, R2), later an
optional Trellis Chrome extension with a side panel that works on tabs the owner attaches in their own browser
(E16-S18, R3). The extension mode reuses this note's broker, ticket, ref and safety contracts unchanged.

**Update 2026-11-23:** Cheng moved the extension (E16-S18) to **R2** (PRD v0.5), next to the dashboard side panel, after trying hermes-browser-extension and finding its app control very useful for Trellis. Order inside R2 stays side panel first, extension after.

## Fit

Trellis E16 (PRD section E16, ADR-007) runs an isolated server-side Chromium per app pane, driven over a CDP pipe
held by the core, shown to the owner on a canvas with a control lease. The extension is the opposite deployment
(an MV3 extension driving the user's own logged-in Chrome through `chrome.debugger`). Its *contracts* transfer;
its browser adapter does not.

## Adopt (design), mapped to E16 stories

| Idea (extension file) | Trellis story | How |
|---|---|---|
| Action vocabulary: 20 actions, each with `tab_id`, plus `batch` (max 20 steps, one closing snapshot) (`browser-control-executor.mjs`) | E16-S02 | Use as the starting action list of the tier-2 (accessibility) driver; `batch` with the same limits. |
| Model-actionable error codes: `stale_ref`, `approval_denied`, `domain_changed`, `stale_document`, `focus_changed`, `timeout` ("may still have run, snapshot before repeating") | E16-S02, E16-S04 | Same codes in the aux tool results and the pane action record. |
| Element refs bound to (controller, lease, tab, frame, document generation); a stale ref fails closed (`browser-control-refs.mjs`) | E16-S02, E16-S09 | Refs carry the lease id; a human taking the lease invalidates every agent ref. |
| Snapshot budgets 6k / 12k / 15k / 60k chars (turn, post-action, snapshot, full), interactive-first, redacted (`browser-control-snapshot-view.mjs`) | E16-S02, E16-S12 | Default budgets for the snapshot tool; redaction shares the vault masker. |
| Risk classifier SAFE / APPROVAL / BLOCKED; refuses password, payment and one-time-code fields by input type, autocomplete token and label regex; approval wait (28 s) shorter than broker deadline (`browser-control-safety.mjs`) | E16-S05, E16-S06 | Classifier feeds the existing approval path; sensitive fields are filled only from the vault, never typed by the model. |
| Broker: 30-second single-use ticket in the WebSocket subprotocol, never in the URL; one principal per session; fail closed on zero or more than one controller (`control_broker.py`, `control_routes.py`) | E16-S03, E16-S15 | Pattern for the dashboard-to-pane control channel and the lease handover. |
| URL guard: cloud-metadata addresses in every IP spelling, secrets in URLs | E16-S01 | Navigation guard in the pane launcher; reuse its test cases as fixtures. |
| Screenshots saved to a file, not sent into the model context | E16-S08, E16-S13 | Vision fallback reads files by reference; replay uses the same files. |
| `controller_paused` and `focus_changed` end a running batch | E16-S09 | Taking the lease ends the agent's batch at once. |

## Code reuse (allowed under MIT with attribution)

Lift only small, self-contained pieces, ported to TypeScript in aux (not the Go core budget):
- the sensitive-field tables and regexes of the risk classifier;
- the URL-guard IP-spelling table and its test cases (as test fixtures);
- the snapshot budget constants and the error-code list.

Each lifted piece keeps a header comment: `Adapted from abundantbeing/hermes-browser-extension@d6ba322 (MIT)`, and
the MIT notice goes into `THIRD_PARTY_NOTICES.md` when the first piece lands.

## Do not take

- Coupling to Hermes internals (private adapter auth, gateway routes).
- Any dependency on a Chrome extension or the Chrome Web Store.
- Driving the owner's real browser profile: Trellis uses one isolated profile per app (E16-S01).
- The 2.6k-line `chrome.debugger` adapters and the 1.5 MB side panel.

E16 is release R2 (PRD release plan); this note is input for its spec, not a sprint commitment.
