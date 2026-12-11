---
title: "R205-E MissionSession warm, rollover, compaction meter, and live wiring"
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_e5083736
id: l-4e230e69
scope: repo
status: active
replaces: l-741ace22
src: agent
---

Decided: MissionSession (mission/src/runner/mission_session.ts) warms the active segment once on task arrival via warm(agent?) (reusing assist/assist.ts warmedSessions/triggerWarm dedup pattern), rolls over at brief() when used/window > 0.6 or compactions >= 3 to mission:<id>:<n+1> seeded with brief + <= 40-line resultsDigest() from recordResult(), and end(id) marks the instance ended to refuse step/talk/steer/brief/warm while deleting from active map for R122 reruns. ContextMeter (mission/src/web/context_meter.ts) keeps usage() shape unchanged and adds sessionUsage(sid) (exact lookup, no node-wide fallback), compactions(sid), and compaction bus event counting in feed(). run.ts warms in #openRun on arrival, awaits session.brief() in #runSteps, uses session.id in #openRun/#runMission/#turnOf/steer/#talkTurn, and records step results/owner decisions via session.recordResult(). aux-node/src/wire_turns.ts missionAgentPort exposes warmSession (falling back to lastListWarmer behind wire_services lazy wrapper and ignoring unsupported session.warm RPC errors in legacy test mocks). aux-node/src/missions.ts passes nodeContextMeter().sessionUsage/compactions to createMissionRunner, resolves rolled session_id in running map for stepTabs.hold, and cancels ses.segment > 1 ? ses.id : entry.session_id in cancelTask. Ruled out: adding compactions to ContextMeter.usage() (breaks strict deepEqual tests in context_meter.test.ts and api.test.ts); cancelling runner.missionSession(id).id unconditionally in cancelTask (breaks missions.test.ts:429 where tctx.session_id is sess-local-1); bubbling unexpected session.warm errors from mock AuxRpc in main_wiring.test.ts. Watch out: #bySession in run.ts must stay keyed by ctx.session_id because TaskRunner invokes agents().runTurn with req.session_id.
