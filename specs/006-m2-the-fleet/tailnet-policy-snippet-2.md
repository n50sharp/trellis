# Tailnet additions for the sprint-6 real-network test (e2e006)

Two small steps in the Tailscale admin console (login.tailscale.com). Nothing here changes access for existing devices.

## 1. One extra grant line (Access controls)

Add this line inside the existing `"grants": [ ... ]` list, next to the Trellis lines added earlier:

```jsonc
  // overlords check on each other (second-overlord detection, front door only)
  { "src": ["tag:trellis-overlord"], "dst": ["tag:trellis-overlord"], "ip": ["tcp:4443"] },
```

## 2. One more test key (Settings > Keys > Generate auth key)

Reusable, ephemeral, pre-approved, tag `tag:trellis-overlord`, expiry 90 days.

The key is a secret: do not paste it in chat. Save it on the Linux box with:

```
install -m 600 /dev/stdin ~/.config/trellis-e2e/authkey-overlord
```

(paste the key, press Enter, then Ctrl-D).
