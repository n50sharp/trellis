---
title: release.apply signature kept
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_3a8134d5
cost: { minutes: 5, tokens: 63739 }
id: l-f24b9263
scope: repo
status: active
src: agent
---

Apply keeps the T169 stub signature (Manager, blobs, owner keys, targets) because tail.go calls it and is not ours. Core path: owner keys carry no key ids, so verifyCore tries each key under the signer key_id from the sig. release.BinDir (default: dir of os.Executable) is overridable so tests write trellisd.next in a temp dir; version.Version is the running core version. Aux tar is untarred to a temp dir then Stage+Activate.
