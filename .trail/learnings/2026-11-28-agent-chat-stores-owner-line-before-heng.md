---
title: Agent Chat stores owner line before the turn (D24)
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_12bc4749
cost: { minutes: 25, tokens: 66860 }
id: l-ca41f373
scope: repo
status: active
src: agent
---

Decided: createAssist.ask() now writes the owner message (msg_id <am_id>o) into the shared history before the agent turn runs, and tracks in-flight turns per session; history API (GET /mission/api/assist) returns working:true while a turn runs, and assist-panel.mjs shows a Thinking line from that flag (remoteWorking) and keeps polling. The reply is appended later; the sending panel dedupes its local- row by text in pollApprovals. Ruled out: a client-only fix (other screens have no way to know). The earlier/carried prompt memory must exclude the current owner row or the prompt repeats the question. Watch out: the idle poll is idlePollMs 2000 in operate.mjs, so worst case ~2 s + latency; a failed turn leaves the owner line without a reply. The new test uses real createAssist + handleAssist on an HTTP server; the suite is load-sensitive (other node tests flake at load avg 40), re-run alone before blaming.
