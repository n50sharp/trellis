---
title: "wire_learn split 1: explore port, add-on recording, repair hooks and step learning are factories with one disposer list"
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_f8ac00d2
cost: { minutes: 18, tokens: 242000 }
id: l-c5064c62
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_learn.test.ts
  - aux/packages/aux-node/src/learn_repair.ts
  - aux/packages/aux-node/src/learn_step.ts
  - aux/packages/aux-node/src/wire_learn_stepsave.test.ts
  - aux/packages/aux-node/src/wire_learn.ts
---

Decided: createLearnWiring (aux-node/src/wire_learn.ts) builds four subsystems through factories that take what they use and return {api, dispose}: createExplorePort (learn_explore_port.ts, also owns the ctl.open guard that refuses an exploring agent a second pane), createExtRecording (learn_ext_recording.ts, the add-on Watch me + Learn API handler; api.stop/holds/sessions replace the extRec map that unSessions and free() read), createRepairHooks (learn_repair.ts, api.hook/releaseAll; normRequestRefs moved here and is imported back for hookExtPane) and createStepLearning (learn_step.ts, api = LearnWiring.stepLearn, busy() replaces stepRecs.size). close() runs one disposers array with splice(0), so each dispose runs exactly once and a second close() does nothing. AgentWatch moved to module level (exported) so learn_step/learn_explore_port can type it. The explore port takes a reach(objectives, w, isExt, seed) callback that wraps wireExploreReach, so the tool client, api snapshot, approved hosts and egress fetch stay in wire_learn. Behaviour change, deliberate and small: stepLearning.dispose now restores the pane act of a mission step still followed at close (before, close() left that wrap on the actor); test 'N16a: close() disposes every module exactly once' pins it. Ruled out: one shared state object passed to every module (hides what each uses); moving setCapped/ENDED_CAP/RAN_OUT_MESSAGE/watchLearnApprovalText into the new files (wrong home). Watch out: learn_explore_port.ts and learn_ext_recording.ts import those four values back from wire_learn.ts, an ESM cycle that is safe only because they are read at call time, never while the modules load; do not use them at module top level. Disposer order follows the old close() (watches restored before repair hooks, as before). Part 2 (n16b) still owns the actor/ctl.open monkey-patching and the rest of the closure.
