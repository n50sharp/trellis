---
title: "D108d exploring starts on the start view, uses the given time, one row per add-on tab, no leading popover click"
author: Heng
date: 2026-12-05
branch: sf/trellis-harness/t_d0a988a0
cost: { minutes: 38, tokens: 202172 }
id: l-e6ec6378
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/mission/src/assist/explore_chat.ts
  - aux/packages/mission/src/learn/explore.ts
  - aux/packages/mission/src/learn/idle_opener.ts
  - aux/packages/mission/src/learn/recorder.ts
  - aux/packages/mission/src/learn/service.ts
  - aux/packages/mission/src/learn/types.ts
  - aux/packages/aux-node/src/wire_learn_d108.test.ts
  - aux/packages/mission/src/learn/objective.ts
  - aux/packages/aux-node/src/wire_learn.test.ts
---

Decided: (1) explorePort.start (aux-node/src/wire_learn.ts) loads the app's start address fresh through the pane's guarded act right after the session starts (loadStartView/startAddress: the address the pane was opened on if same origin, hash dropped, else origin + '/'), and then REPLACES w.features with a new FeatureList: startWatch/readShippedApp already looked at the left-over overlay and put its controls into the list as top-level features, which do not exist on the start view (pass then skipped them as 'could not find it again'). The navigate makes no recorder step (agentEvents ignores navigate). (2) createExploreChat (assist/explore_chat.ts) runs ROUNDS: agent turns, then the pass (sweep(id, limit, pass)); when the pass ended without timeUp and >= minRoundMs (45 s) remain before the test reserve, port.resume clears the agent's wrapUp and another round runs; it stops when a round finds nothing new (no steps, nothing saved/skipped/covered), on maxRounds (6) or on failure. Later rounds use stallTurns 1. Pass>1 has no seed list and does not overwrite the seed coverage. mergeSweeps joins passes; the closing ends with usedMessage ('I used N of the M minutes you gave me'). (3) explorePort.panes drops ctl rows whose pane_id is an add-on tab, and start() treats an id in ext.list() as an add-on tab even when ctl.list() also holds it. (4) Recorder marks a click on a control the page showed closed (aria-expanded false) as LearnTarget.idleOpener when the very next click is a control already on the page before it (hint.seen carries the role|name keys; agentEvents adds expanded/seen only for such a control); service.saveSteps calls dropIdleOpeners (learn/idle_opener.ts) to drop such LEADING steps and shifts the direct/vocab step index by the dropped count. Ruled out: judging by the popover's geometry or names (no structure to go on); dropping any leading click (the panel path of D108 must stay: its next step is revealed by it, so not in seen). Watch out: a popover with no aria-expanded is not detected; the idle mark of a non-leading step is stripped, the step kept; the D73 'denied -> E_DENIED' test in wire_learn.test.ts (150 ms cap) fails on this box also with the start-view navigate disabled, so it is the known flake, not this change; explore_chat_d108/skilltest tests were adapted because a pass that does not report timeUp now gets a second round; aux has no node_modules in a fresh worktree: aux-node tests need symlinks of the @trellis/* packages (untracked, gitignored).
Decided: explorePort.finish (aux-node/src/wire_learn.ts) now awaits endingNow (endWatch wraps endWatchNow and remembers its promise per session): the watch leaves watches at the START of its end but ended.set happens after the save, and status() says active:false in between, so a caller that waited for active:false and then called finish got saved:[] (wire_learn.test 'D73 denied -> E_DENIED' failed on Ryzen after D108d, because the start-view navigate adds a navigate step and the save takes longer). Test wire_learn_d93 'D93b' now accepts the agent being asked more than once: with rounds (explore_chat.ts) an agent that stops at once gets a new round while the given time is not used. Watch out: that D73 test also failed on this box on the base commit, so a local fail is not proof of a regression; Ryzen is the reference.
