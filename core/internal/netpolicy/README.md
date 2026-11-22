# netpolicy

Tailnet ACL policy template, static policy checker, and live minion reachability probe for `trellisd doctor` (`E09-S03`, `specs/006-m2-the-fleet/spec.md` scenario 11).

## What `trellisd doctor` reports

`trellisd doctor` uses two complementary checks from this package; every mismatch is returned as a `Finding` with a machine-readable `code`, a plain-English `message`, and the exact `fix` snippet:

### 1. Static policy checks (`Check(policyJSON)`)
- **`missing_tag_owner`**: `tagOwners` is missing (or empty for) `tag:trellis-overlord`, `tag:trellis-minion`, or `tag:trellis-pending`.
- **`wildcard_src_grant`**: A grant uses `"src": ["*"]` (or `"autogroup:tagged"`), which lets tagged minions and pending nodes reach every device and port on the tailnet. Fix: replace with `{"src": ["autogroup:member"], "dst": ["*"], "ip": ["*"]}`.
- **`minion_excess_destination`**: A grant lets `tag:trellis-minion` or `tag:trellis-pending` reach a destination other than `tag:trellis-overlord`.
- **`minion_excess_port`**: A grant lets `tag:trellis-minion` or `tag:trellis-pending` reach any port/protocol outside `tcp:443`, `tcp:4443`, and `tcp:4222`.
- **`overlord_dials_minion`**: A grant lets `tag:trellis-overlord` initiate connections to `tag:trellis-minion`, `tag:trellis-pending`, `"*"`, or `"autogroup:tagged"`.

### 2. Live reachability probe on a minion (`Probe(ctx, dialer, targets)`)
From a minion's `tsnet` dialer, `Probe` verifies the tailnet ACL enforcement in practice:
- Dials the overlord on **TCP 443, 4443, 4222** — expected to succeed (`open`) or fail promptly with `connection refused` (not timeout-blocked). Reports **`overlord_port_blocked`** if timed out or unreachable.
- Dials the overlord on a non-Trellis port (default **TCP 22**) — expected to time out (dropped by tailnet ACL). Reports **`overlord_unexpected_port_open`** if open or refused.
- Dials other tailnet peers (other minions, pending nodes, or owner devices) on **TCP 22 and 4222** — expected to time out. Reports **`peer_reachable`** if open or refused.

When all checks pass, `Check` and `Probe` return zero findings.

## How the owner applies the template

1. Print or copy the shipped template from `Template()` (stored in [`policy-template.hujson`](./policy-template.hujson)).
2. Open the Tailscale Admin Console -> **Access Controls** -> **Policy file** (HuJSON editor).
3. Merge the `tagOwners` and `grants` blocks from `policy-template.hujson` into your tailnet policy:
   - Keep `"autogroup:member"` (not `"*"`) for your own devices so they retain full access while tagged Trellis nodes do not inherit wildcard access.
   - Ensure `tag:trellis-pending` and `tag:trellis-minion` only have `dst: ["tag:trellis-overlord"]` on `ip: ["tcp:443", "tcp:4443", "tcp:4222"]`.
4. Save the policy in the Tailscale console, then re-run `trellisd doctor` on a minion to confirm zero findings.
