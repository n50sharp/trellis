---
title: same-user agent mode
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_ced5643c
cost: { minutes: 5, tokens: 96438 }
id: l-3c6b1bee
scope: repo
status: active
src: agent
---

R33 card 2. accounts.Config.SameUser makes Create/List/Remove skip OS accounts (sameuser.go: home=HomesDir/<name>, Agent.UID=os.Getuid). supervisor.Spec.SameUser / WithSameUser skip syscall.Credential (launch_linux.go buildLinuxCmd) and force useCurrent on Windows (Job Object kept). proc.Service.SameUser: no socket chown, no Windows credential, and with sandbox ModeNone Linux launches unwrapped and logs once, while isolated mode stays fail-closed. DetectMode picks isolated only if root/elevated/helper and not owner-off; serve_accounts_mode.go resolveAgentMode implements --isolation auto|on|off. Ruled out: reusing Spec.OSUser==current user as the signal (Linux still set Credential and needed a passwd lookup). Watch out: serve_proc.go (not owned here) still must wire SameUser into accounts.Config, supervisor.WithSameUser, proc.Service and call Manager.RecordMode; Windows paths are vet-checked only, not run.
