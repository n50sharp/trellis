---
title: helperMode runtime console user lookup
author: Heng
date: 2026-12-20
branch: sf/trellis-harness/t_2a5269b5
id: l-1ea45687
scope: repo
status: active
src: agent
touches:
  - aux/packages/pane/src/desktop/node.test.ts
  - aux/packages/pane/src/desktop/node.ts
---

Decided: aux/packages/pane/src/desktop/node.ts:196 helperMode(env, lookup) checks the injected runtime console-user lookup before falling back to TRELLIS_UIA_USER in task mode, and returns { reason: 'nobody is signed in on this machine' } when neither finds a user because a node without TRELLIS_UIA_USER previously had no desktop at all and callers could not log why desktop was unavailable. helperLayer lazily calls o.consoleUser or queryConsoleUser(exec) (using quser via existing exec.powershell, no new binary) only when task mode needs a user because nothing should start a process the old code did not start. Ruled out: returning undefined with no reason because helperLayer could not report the plain reason. Watch out: ryzen-test.sh archives committed HEAD and takes bare package names like 'pane' (not '@trellis/pane').
