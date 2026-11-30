---
title: "Desktop UIA source: scratch-only writes, helper in the user session, recorder drops tab-swap values"
author: Heng
date: 2026-11-30
branch: sf/trellis-harness/t_cf0a8997
cost: { minutes: 38, tokens: 444973 }
id: l-2ea32465
scope: repo
status: active
src: agent
touches:
  - THIRD_PARTY_NOTICES.md
  - aux/packages/skills/src/ops.ts
  - aux/packages/tools/src/app_op.ts
  - aux/packages/pane/src/driver/op_call.ts
  - aux/packages/mission/src/learn/types.ts
  - aux/packages/mission/src/learn/recorder.ts
  - aux/packages/mission/src/learn/apilearn.ts
  - aux/packages/mission/src/learn/index.ts
---

Decided: the desktop source (aux/packages/pane/src/desktop) sits on a UiaLayer seam; the real layer is helper/uia-helper.ps1 running in the owner's session 1 and connecting OUT to a loopback UiaHelperHub with a one-use token (helper.ts), because trellisd/aux run as SYSTEM in session 0 where UIA sees no windows. startHelper(mode task) registers a one-off Interactive RunLevel Limited task and always unregisters it; it never touches TrellisAux/TrellisBoot. A uia op (ops.ts checkUiaSteps) may only use UIA patterns (no click/type/sendkeys verbs), may not invoke controls named like Save/Delete/Send, and may setvalue/close_created ONLY on a scratch element the op opened itself (uia.scratch + a creates step; RuntimeId not in the pre-op snapshot) and only into an empty value (replay.ts: uia_scratch_failed, uia_target_not_empty); a scratch tab left open on failure is closed in a finally. Elevated apps: the helper reads TokenElevation (works from medium integrity, verified on regedit), looksElevated() on a tree of nameless panes is only the fallback. Ruled out: new allow-lists of apps (Cheng: prototype, open by default); input injection for steps; changing op_call.ts/pane.ts (not in owns), so DesktopOpRunner is a twin of OpRunner and app_op.ts composes hosts (composeAppOpHosts) by the desktop: app prefix. No API-Anything code was ported (it is about HTTP capture and op JSON), so THIRD_PARTY_NOTICES.md is unchanged. Watch out: on real Notepad the Value event arrives with the OWNER's text when a tab swap changes the editor content, and the tab title text (ContentTextBlock) follows what is typed: uia_record.ts drops value events within 800 ms of a select/creating invoke, keys value bursts by control (id or type|class|name) not RuntimeId (a new tab has a new Document element), and never takes owner content or typed text as the result read. Node strip-only TypeScript forbids constructor parameter properties (electron.ts CdpPipe). aux-node wire_learn.test.ts 'a denied card records nothing' is flaky on a clean HEAD too (1 of 10), not caused by this card. Real run: pane/src/desktop/live-check.ts on effibit01 (docs 65-r75-8-desktop-uia.md).
