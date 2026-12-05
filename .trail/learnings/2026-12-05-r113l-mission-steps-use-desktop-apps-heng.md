---
title: "R113l: mission steps use desktop apps and attached tabs through paneAppHost"
author: Heng
date: 2026-12-05
branch: sf/trellis-harness/t_47771e07
cost: { minutes: 10, tokens: 162744 }
id: l-6193c11f
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_services.ts
  - aux/packages/aux-node/src/wire_services_apps.test.ts
  - aux/packages/mission/src/plan/plan_desktop.test.ts
  - aux/packages/mission/src/plan/turn.ts
  - aux/packages/mission/src/runner/run.ts
  - aux/packages/mission/src/runner/types.ts
  - docs/69-mission-apps.md
---

Decided: the app host (aux-node/src/wire_services.ts paneAppHost(panes, {desktop, attachedTabs})) does the work, the runner (mission/src/runner/run.ts) only passes on what open() answers. open() may now return window_query (desktop window for desktop_snapshot/desktop_act) and attached:true (owner's tab). A web step first looks for an attached tab with the same origin (BrowserExtService.list via startServices) and uses it; those ids are tracked in attachedUsed and are never closed by close(), closeMission() or the task end, even when the add-on stamped the tab with the mission. A desktop step uses startDesktopApp (openapp/minion.ts), one window per app per mission (desktopOf), finds an Open-app window of the same app first but never another mission's. A node with no desktop says NOT_WINDOWS_MESSAGE. The plan check is desktopRefusal() in mission/src/plan/turn.ts, called from parsePlanReply: a desktop app on a minion whose capabilities are non-empty and lack 'desktop' is refused with a plain line (plainPlanFailure keeps the part before ' | '; the planner gets the rest in the repair prompt). Ruled out: a new 'attached' app kind the owner has to write (the add-on already knows the tabs; same origin is enough), and listing attached tabs in the plan (the overlord cannot see a minion's add-on; the minion decides at run time, after plan approval, which already precedes host.open). Watch out: Kheira cannot close desktop windows yet, so closeMission and close() leave desktop:* panes open on purpose (docs/69-mission-apps.md). A machine that lists no capabilities at all counts as unknown and is let through, like lackReason. aux-node tests cannot import @trellis/fleet; use ../../fleet/src/minion/index.ts. Do not run kheira-accept in a card that forbids Ryzen: it ssh-es there; run node --test per package under nice instead.
