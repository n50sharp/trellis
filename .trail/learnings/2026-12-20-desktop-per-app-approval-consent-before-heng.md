---
title: "Desktop per-app approval: consent before every act, Always in a file, foreground a separate yes"
author: Heng
date: 2026-12-20
branch: sf/trellis-harness/t_bf15c0db
cost: { minutes: 38, tokens: 274994 }
id: l-b76e48e5
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/panes.test.ts
  - aux/packages/aux-node/src/panes.ts
  - aux/packages/pane/src/desktop/consent.ts
  - aux/packages/pane/src/desktop/driver.ts
  - aux/packages/pane/src/desktop/consent.test.ts
  - aux/packages/pane/src/desktop/driver.test.ts
  - docs/v1.4.0/cu8d-allowed-apps-list.md
  - aux/packages/tools/src/owner_ask.ts
  - aux/packages/aux-node/src/main.ts
  - aux/packages/pane/src/desktop/fake.ts
---

## Decided
- aux/packages/pane/src/desktop/consent.ts DesktopConsent.check runs before every DesktopDriver.act and DesktopOpRunner.call (driver.ts, after pick()), only when deps.consent is set. Order: fixed refusals with no ask (isElevated -> uia_elevated; inputDesktop secure_desktop; launch.ts shell list via isShellOrSystemTool, which calls resolveDesktopApp(name, []) so the list is not copied; Kheira's own windows = process trellisd/trellis-boot/trellis-aux/kheira or a title starting 'Kheira'), then the app's yes (once per mission, scope mission:<id> or agent:<id> outside a mission), then for route foreground a second yes per mission per app that Always never covers.
- App identity = appIdentity(): package AUMID (Name_13charid!App) else a full .exe path, lower-cased, as app_id 'aumid:...'/'exe:...'. Never the name or title.
- Always is in <aux config dir>/desktop-apps.json {v:1, apps:[{app_id,name,kind,since,by}]} (fileConsentStore: list/has/allow/forget, read on every call, broken file = empty = asks again). This is the shape cu8e's page needs (docs/v1.4.0/cu8d-allowed-apps-list.md). A No is never stored.
- panes.ts desktopConsent() asks through askOwnerToRun (broker's fixed 15 min ticket) and agentControl.onApprovalNotice(agentId, notice + mission_id); startPanes uses resolveAuxConfigDir(ctx.configDir).
- A snapshot is not an act and does not ask (card wording; design 6.3 also lists 'picture' - not done here).

## Tried and ruled out
- Keying a window by name or process name: two programs named Notepad would share a yes.
- Making consent mandatory in DesktopDeps: breaks every existing driver/node test; production always passes it (panes.ts productionDesktop), absent consent keeps foreground refused (foreground_needs_consent).

## Watch out (NOT done, outside cu8's files)
- The helper does not report the program yet: consent reads an optional layer.appInfo(win) {aumid, exePath, name} that types.ts/helper.ts/uia-helper.ps1 do not have. Until then every window falls back to key pid:<pid> for the mission, Always is not offered, and the question says so. pid reuse within a mission is the known gap.
- The chat card answers Approve/Deny only (owner_ask.ts, agent_control.ts, mission/src/assist/approvals.ts): Approve = 'Allow for this mission'. 'Always allow' cannot be given from the chat until those files offer a third answer; the store and the code path for 'always' exist and are tested.
- approvals.ts keeps mission_id only for card asks, and agent_control.ts onApprovalNotice ignores the agentId, so which chat shows the desktop ask is decided outside cu8.
- main.ts does not pass configDir to startPanes: the Always file follows TRELLIS_AUX_CONFIG or the platform default, not --aux-config.
- The yeses for a mission live in memory for the node's life (no mission-end hook).
