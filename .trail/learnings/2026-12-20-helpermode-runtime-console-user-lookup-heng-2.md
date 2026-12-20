---
title: helperMode runtime console user lookup
author: Heng
date: 2026-12-20
branch: sf/trellis-harness/t_2a5269b5
cost: { minutes: 5, tokens: 52939 }
id: l-3366ef2c
scope: repo
status: active
replaces: l-1ea45687
src: agent
touches:
  - aux/packages/aux-node/src/panes.test.ts
  - aux/packages/pane/src/desktop/node.ts
---

Decided: aux/packages/pane/src/desktop/node.ts:196 helperMode(env, lookup) checks the injected runtime console-user lookup before falling back to TRELLIS_UIA_USER in task mode, and now ALWAYS returns an object: { reason: 'nobody is signed in on this machine' } when nobody is found (it used to return undefined), so the layer can say why there is no desktop. helperLayer lazily calls o.consoleUser or queryConsoleUser(exec) (quser via the existing exec.powershell, no new binary) only when task mode needs a user, so nothing starts a process the old code did not start. Ruled out: keeping undefined, because no plain reason could be told. Watch out: the changed return value broke aux/packages/aux-node/src/panes.test.ts (R75-8b, 'only a Windows node has a desktop...') on the merge check; that test now expects the reason object and a new case covers run-time user found => helper starts for that user, none found and no env => layer undefined with the reason told once. Any other caller testing helperMode(...) === undefined must change too. ryzen-test.sh archives committed HEAD and takes bare package names like 'pane' and 'aux-node'. Not done: nothing is installed or restarted; real quser output on Ryzen/a live SYSTEM node was not run, only the injected lookup is tested.
