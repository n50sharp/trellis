---
title: Welcome keyless call keeps a pre-existing provider key
author: Heng
date: 2026-11-26
branch: demo-build
id: l-ff5ffc4d
scope: repo
status: active
src: agent
touches:
  - core/internal/fleetd/frontdoor_provider.go
---

decided: handleSetupProvider treats a node secret named '<provider>' (the name the install lines and the demo fleet used before the Welcome page) as a stored key: a keyless POST keeps the profile on that secret instead of rewriting it to the empty provider.<name>, and key_set (POST and GET) is true for it. A key typed on the page still goes to provider.<name> and moves the profile. Found live on ryzen: pressing Continue with an empty key rewrote egress.toml to secret provider.nous, every model call then failed 'vault: no secret node/provider.nous' and new missions sat in draft. watch out: the legacy secret is never rotated by the page; typing a key creates provider.<name> beside it.
