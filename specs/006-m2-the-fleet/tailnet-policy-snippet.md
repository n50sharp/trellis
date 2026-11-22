# Tailnet policy additions for Trellis M2 tests (owner pastes into the Tailscale admin console)

Merge these into the existing policy file (Access controls). Nothing here changes access for existing devices.

```jsonc
"tagOwners": {
  "tag:trellis-overlord": ["autogroup:admin"],
  "tag:trellis-minion":   ["autogroup:admin", "tag:trellis-overlord"],
  "tag:trellis-pending":  ["autogroup:admin"]
},
"grants": [
  // pending and minion nodes reach only the overlord's three ports (architecture section 3)
  { "src": ["tag:trellis-pending", "tag:trellis-minion"], "dst": ["tag:trellis-overlord"],
    "ip": ["tcp:443", "tcp:4443", "tcp:4222"] },
  // the owner reaches the overlord dashboard
  { "src": ["autogroup:member"], "dst": ["tag:trellis-overlord"], "ip": ["tcp:443"] }
]
```

No grant lets minions reach each other, and the overlord gets no grant to dial minions (by design).

Then create one auth key (Settings > Keys > Generate auth key): reusable, ephemeral, pre-approved, tag
`tag:trellis-pending`, expiry 90 days. Later sprints (retag pending to minion, E12-S01) also need an OAuth client
with the `devices:core` write scope and the same tags; not needed for sprint 6.

The key is a secret: do not paste it in chat. Save it on the Linux box with
`install -m 600 /dev/stdin ~/.config/trellis-e2e/authkey` (paste, then Ctrl-D).
