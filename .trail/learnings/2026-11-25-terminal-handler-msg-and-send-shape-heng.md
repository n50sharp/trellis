---
title: terminal handler msg and send shape
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_b00b18e6
cost: { minutes: 1, tokens: 39110 }
id: l-1fb639ef
scope: repo
status: active
src: agent
---

createTerminalHandler({core,send,agentName,onError}).handle(msg) in fleet/src/minion/terminal.ts accepts {kind,payload} or a bare terminal.run payload (T212 wiring may pass either); send is send('terminal.out', payload) like FleetSender. Dedup by request_id in memory (a command runs at most once, core errors answered exit -1, never retried). Renamed stub's call/onRun to core/handle; index.ts still re-exports the same type names. Watch out: no child_process import (test greps it).
