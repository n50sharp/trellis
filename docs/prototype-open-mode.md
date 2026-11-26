# Prototype open mode

**For demos only.** Owner order, 26 Nov 2026: "Disable all rules, it is a prototype. I should be able to open any apps or website."
Default is off; a real install never sets it.

## Turn it on

In `core.toml` (the file passed as `--core-config`), then restart `trellisd`:

```toml
[prototype]
open = true            # default false

[egress]
upstream_proxy = "http://10.33.93.1:3128"   # optional, works in any mode
```

For Open app on the overlord, the aux process also needs `TRELLIS_PROTOTYPE_OPEN=1` in its environment so the form drops the allow box.

## What open mode turns off

- **No egress host rules.** Every host that a browser pane or an egress profile asks for is permitted (no allow step, no ask, no forbid by host).
  Each decision is still written to the ledger as a `policy_decision` with policy id `prototype_open`, never sampled away, so nothing is invisible.
- **Loopback and private addresses open.** Local apps (127.0.0.1, 10.x, 100.x, `localhost`) can be reached. Cloud metadata is still refused
  (169.254.0.0/16 including 169.254.169.254, `fd00:ec2::/32`, 100.100.100.200, `metadata.google.internal`), as are link-local, unspecified and multicast addresses.
- **Open app has no allow step.** No "Allow host" checkbox, no permit stored. Any `http://` or `https://` address opens; `javascript:`, `file:` and `data:` are still rejected.

Credentials, redaction, budgets and the per-pane tunnel token are not affected.

## Upstream proxy

`[egress] upstream_proxy` sends every upstream request and CONNECT (pane tunnels and egress profiles) through that HTTP proxy. The proxy resolves
the names, so a minion whose own network cannot resolve tailnet names (an LXD container) still reaches them. The proxy address itself is the
operator's choice and is not checked against the address guard.
