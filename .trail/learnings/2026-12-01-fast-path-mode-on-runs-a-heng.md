---
title: "Fast path mode on runs a confident skill through run_skill; redo, misses and the 95%/50 rule"
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_7df146e6
cost: { minutes: 12, tokens: 183403 }
id: l-9796fe74
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/fast/api.test.ts
  - aux/packages/mission/src/fast/api.ts
  - aux/packages/aux-node/src/fast_act.test.ts
---

Decided: in aux-node/src/fast_route.ts createFastRoute.wrap, mode on with act deps awaits the router (routeDetailed) before the turn, and for a kind=skill pick whose app has an open pane it calls the REAL runSkillTool(...).run with the machine agent id (overlord, or the minion's agent), so approvals and trust mode are the pane controller's own; the approval text is the tool's intent ('skill: <name> (picked by fast path, 0.3 s)'). Reply is the template line; a failed run hands the big model one line 'fast path ran X and step n failed: reason'; an approval_denied/expired/timeout is NOT retried on the big model (it would ask the owner twice) and just says stopped. 'redo'/'重做' only counts right after a fast reply of the same session (lastFast map, cleared by any other message), reruns the original prompt on the big model and adds a miss in fast-shadow.json skills[name].misses; 2 misses set off:true. updateShadow keeps misses/off when the jev version changes (the per-version counts reset, the owner's verdicts must not). A JEV pick (not the exact-name rung) acts only while agreementGate (mission/src/fast/api.ts: >=95% over >=50 cases, same jev version) passes at run time too, not only when the setting was saved. POST /mission/api/fast/settings refuses mode on by saving shadow and answering refused.why; one config_change row (file, key names, sha256 hashes, human:login), no values. Ruled out: acting on kind=op picks (read ops have slots; fillSlots needs a decide call and an app_op path, so they fall back to the big model); adding 'considered' to the shape route() returns (router.test.ts deepEquals not_exact, not an owned file), so createRouter gets a separate routeDetailed(). Watch out: the pane for a skill is found by RouteCandidate.app (the skill's app origin) matching the controller list row app; a skill with no open pane falls back silently with the 'considered' hint. fast.json is re-read through a reader with a 5 s cache; the settings route drops wireUiOverlord's fastReader after a write. The flaky D52 headless Chrome test (mission d52.static.test.ts) failed once in the accept run and passed on rerun.
