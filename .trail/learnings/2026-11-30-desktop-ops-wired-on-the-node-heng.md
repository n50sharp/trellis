---
title: "Desktop ops wired on the node side, offered by a status probe"
author: Heng
date: 2026-11-30
branch: sf/trellis-harness/t_a33d49c7
cost: { minutes: 16, tokens: 224587 }
id: l-316e1f48
scope: repo
status: active
src: agent
touches:
  - aux/packages/pane/src/desktop/helper.ts
  - aux/packages/aux-node/src/wire_services.ts
---

Decided: the desktop is composed in aux-node panes.ts, not in the agent process. The agent's CorePaneHost only sends pane.act {kind:app_op|desktop}; appOpRpc builds composeAppOpHosts(webOpHost(ctl), desktopOpHost(NodeDesktop)) per call so desktop:<name> goes to DesktopOpRunner.asAppOpHost() and everything else to PaneController.appOp. desktop_snapshot/desktop_act ride pane.act {kind:desktop, action:status|snapshot|act} (desktopRpc); snapshot is always redacted, redact is never sent. Offer rule: probePaneHost asks action:status once and sets CorePaneHost.desktop only on available:true, so paneTools() registers desktopTools() but the registry hides them on Linux (a desktop:<app> app_op there answers op_unavailable, a forged desktop request E_UNAVAILABLE). NodeDesktop (pane/src/desktop/node.ts) = one DesktopOpRunner + one DesktopDriver over one lazy helperLayer(); default only when desktopSupported() (win32); PanesContext.desktop overrides (tests pass a FakeUia). Gate: LivePaneController.onModeGate mirrors setModeGate (wireTrustMinion sets it on the controller) so desktop runs the same trust gate. Approval: askOwnerToRun (the terminal's owner-card wire) with the notice rewritten to kind desktop. Ops: desktopOpsFromSkills reads kind uia read_ops by app_origins desktop:<name>; learnedOpsFromSkills keeps http only. Ruled out: a new pane.desktop core method (the core forwards only fixed pane.* methods; pane.act carries any kind, like app_learn); putting desktop on the agent side (UIA must run in the owner's session next to aux). Watch out: (1) the extra status probe is a pane.act call, so tests that index core.calls pane.act must skip kind desktop (actCalls in pane-host.test.ts); (2) recordOpEvents is best effort and writes op_called with tier UIA from a DesktopStep cast to OpStep; the core ledger schema for tier UIA was not checked against a real core, so a missing ledger row is possible; (3) SYSTEM aux needs TRELLIS_UIA_USER or helperMode() is undefined and every desktop call says no desktop; (4) not run on a real Windows box in this card (no ssh by order), only FakeUia; (5) wire_learn.test.ts 'Learn API: a denied card records nothing' failed once under load and passes alone (timing flake, unrelated).
