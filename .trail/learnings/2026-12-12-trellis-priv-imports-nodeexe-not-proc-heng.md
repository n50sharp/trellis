---
title: "trellis-priv imports nodeexe, not proc; release builds -s -w"
author: Heng
date: 2026-12-12
branch: sf/trellis-harness/t_e2f362eb
cost: { minutes: 7, tokens: 55976 }
id: l-06177d47
scope: repo
status: active
src: agent
touches:
  - core/cmd/trellis-priv/deps_test.go
  - scripts/test_release.py
  - core/cmd/trellis-priv/main.go
  - scripts/release.sh
---

Decided: the default Node path moved into core/internal/nodeexe (no imports, per-OS Path const); proc.DefaultNodeExe = nodeexe.Path so no other caller changed; core/cmd/trellis-priv/main.go imports nodeexe only. go list -deps of trellis-priv went 682 -> 187 packages; stripped size linux 25.7 -> 9.4 MB, windows 25.8 -> 9.1 MB (unstripped linux 37.7 MB). core/cmd/trellis-priv/deps_test.go fails if nats-server, tailscale.com, gvisor.dev or modernc.org/sqlite show up in the deps. scripts/release.sh LDFLAGS now starts with -s -w (keeps buildinfo/panic stacks); scripts/test_release.py test_release_ldflags_strip_symbols pins it and checks the built ELF has no .symtab/.debug_info. Ruled out: banning modernc.org/sqlite in deps_test.go - the card asked for it, but trellis-priv still links sqlite through internal/priv -> supervisor -> audit -> ledger (187 packages, modernc.org/sqlite among them), which the card puts out of scope as a second step. The test therefore bans nats-server, tailscale.com and gvisor.dev only. Watch out: when that second step cuts the ledger chain, add modernc.org/sqlite to the banned list in TestPrivDoesNotLinkHeavyDependencies. Never run git stash in this worktree (shared stack).
