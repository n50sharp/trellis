---
title: "D94 rework: switch names need a separator, unseen end state is not confirmed, opener skipped without a closer"
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_7e195b44
cost: { minutes: 2, tokens: 65391 }
id: l-bbe6ebbd
scope: repo
status: active
replaces: l-6b899dec
src: agent
touches:
  - aux/packages/mission/src/learn/goal.ts
  - aux/packages/mission/src/learn/replay.ts
  - aux/packages/mission/src/learn/replay_state.test.ts
---

DECIDED (rework after review; supersedes l-6b899dec on these points): (1) goal.ts switchLabels() now needs a separator before ON/OFF (':' or dash, or a space with ON/OFF in capitals), so 'Session', 'Person', 'Icon', 'Turn on' are ordinary buttons and old skills that click them replay as before; the recorded on/off state (LearnTarget.on) still marks real switches without the label pattern. (2) replay.ts after a switch click: the start label vanishing no longer counts as the end state. showsEnd() is the only confirmation. If the toggle left the screen (panel closed on click) the step is ok with note 'could not see X afterwards', pendingEnd is looked at once more after the last step, and the done message says 'I could not see X on the page at the end, so I cannot confirm it' with no confirmed field. A start label still on screen and no end state is still needs_agent. (3) replay.ts openerSkip() replaces the closer-only rule: with a closer any visible next target skips the opener (as before); without a closer (skill recorded as [DATA LAYERS, Live Flights: OFF]) the opener is skipped only when the next step is a switch whose start or end state is visible. RULED OUT: skipping every click whose next target is visible with no closer (drops 'Help then DATA LAYERS' style real clicks; test kept), and treating a vanished start label as success. WATCH OUT: a recorded 'Wifi On' with a plain space and mixed case is not read as a switch from the name alone. Tests in replay_state.test.ts (fake page with closeOnFlip).
