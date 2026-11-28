---
title: "Admin helper trellis-priv: accounts and ACL half"
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_50cded55
cost: { minutes: 17, tokens: 208125 }
id: l-4c505914
scope: repo
status: active
src: agent
touches:
  - scripts/ci.sh
---

Decided: new package core/internal/priv + cmd/trellis-priv (not trellisd helper, which is the broker typed-op child and a different thing). Wire: one JSON line per connection, ops hello/account.create/account.delete/acl.apply, strict decode (unknown field refused), 4 KB cap, name must match trellis-a-[a-z0-9-]{1,32} (the OS user name, so accounts.OSUserName is applied before calling), acl.apply path must be under the owner state dir (Layout.DataRoot, the folder holding core/ agents/ ws/, NOT Layout.StateDir which is only core/), lexically and again after EvalSymlinks in SystemOps. launch.as is answered not_implemented: card 4b adds it; priv.Client.LaunchAs is the reserved hook. Linux: root systemd socket unit per uid with Accept=yes (one trellis-priv serve --stdio per request, SO_PEERCRED uid must equal --owner-uid) and the exe copied to a ROOT-owned path (/usr/local/libexec/trellis) because root runs it. Windows: LocalSystem service TrellisPriv, pipe SDDL = owner SID + SY, peer SID read by ImpersonateNamedPipeClient (vet-only here, not run). accounts.Config.Helper (accounts/helper.go): create = helper makes account, core makes home+ws as owner, helper grants ACL (read on the parent dirs for traversal, write on home/ws); every call writes priv.request then priv.answer to the ledger and a request that cannot be recorded is not sent. Tried and ruled out: helper creating the home dirs (it would need path rules per name and Windows names are hashed); net.Pipe in tests (unbuffered, deadlocks when the server answers before reading, so Handle reads the bounded line first and checks the peer before parsing). Watch out: trellis-boot install --isolation is NOT wired (cmd/trellis-boot is outside this card): install.sh and install.ps1 call trellis-priv install directly, and serve_proc.go must call privHelperForServe (cmd/trellisd/helper_priv.go) and feed accounts.Config.Helper plus resolveAgentMode(isolation, helper != nil); scripts/ci.sh builds only trellisd and trellis-boot, so trellis-priv must be added there and to the release SHA256SUMS. Windows account.create sets a random password that is thrown away: 4b must decide how the agent logs on. Agent files created by the agent account are owned by it; Linux ACLs add the owner uid as a default ACL entry so Remove can still archive and delete. Parents above the Trellis folder (home dir mode) are not touched, so a 0700 HOME blocks the agent account from walking down.
