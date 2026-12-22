---
title: "Desktop acts run without asking the owner; only refusals, passwords and the trust gate stop one"
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_a2525532
cost: { minutes: 9, tokens: 143216 }
id: l-73cca2e9
scope: repo
status: active
replaces: l-b76e48e5
src: agent
touches:
  - aux/packages/pane/src/desktop/consent.ts
  - aux/packages/pane/src/desktop/driver.ts
  - aux/packages/aux-node/src/panes.ts
---

## Decided
Owner (Cheng, 22 Dec 2026): "Yes when i using there is no need to ask for permission." This is for desktop control only; it was not asked or given for terminal commands, web pages, trust modes or password fields.
In the code: the ask is removed, not answered with an automatic yes. DesktopConsent and the `consent` dep are gone, and route foreground needs nothing extra. What stops an act before the gate is windowRefusal(layer, win) in pane/src/desktop/consent.ts: elevated app, UAC prompt, shells and system tools (launch.ts list through isShellOrSystemTool), Kheira's own windows. DesktopDriver.act and DesktopOpRunner.call run it always, with no option to leave it out. allow() in driver.ts asks only when the trust gate answers "confirm".
App identity is still appIdentity(): package AUMID, else the full .exe path; never a name or title. The audit row uses it.
## Tried and ruled out
Keeping DesktopConsent with an ask that says yes: the owner card asked for the asks to be removed, and hidden code would be switched back on by mistake.
Deleting fileConsentStore: aux-node/src/desktop_apps_http.ts and minion_pages.test.ts still import it.
## Watch out
In production the desktop never confirms or drafts: the node's gate (aux-node/src/wire_trust_minion.ts) answers allow for every mode. The draft and confirm paths are proven only at driver level.
The desktop has no one-time-code check (only node.password); the web panes have one. A `type` with no ref and no point goes to the focused control, and the driver does not look whether that is a password field. Both were so before cu40; not fixed.
NOT done: a run on a real Windows desktop.
