---
title: Settings has the mission rows again
author: Heng
date: 2026-12-14
branch: sf/trellis-harness/t_6b94f96d
cost: { minutes: 27, tokens: 179798 }
id: l-96f95be1
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/operate-mission-menu.mjs
  - aux/packages/mission/static/operate.css
  - aux/packages/mission/static/operate.html
  - aux/packages/mission/static/operate.mjs
  - aux/packages/mission/static/operate.test.mjs
  - aux/packages/mission/src/ui/operate_menu_missions.static.test.ts
  - aux/packages/mission/static/operate-menu-missions.test.mjs
  - aux/packages/mission/static/test-kit.mjs
---

Decided: the six rows v1.1.2 (R198) removed are back in the gear menu, wired in operate-mission-menu.mjs createMissionMenuController: one ask()/confirm() path for the archive, cleanup and delete dialogs (delete one and delete all archived share the delete dialog). A row that cannot act is disabled with a one-line reason drawn when the menu opens (render, called by setMenuOpen in operate.mjs). Missions is a button that navigates to mission-setup.html?mission=<shown id> (a button can be disabled, a link cannot). Delete is off while running, still on for an archived mission; Clean up and Delete all archived need no shown mission.
Watch out: tests that pinned these rows as gone were reversed; chat words still do the same actions. The setup page still refuses to edit a mission that has already started (mission-setup.mjs loadForEdit), so Missions on a running mission opens a page that says so. makeOperateDom (test-kit.mjs) is a hand-written copy of operate.html: check new ids in the html text too.
Not done: the minion page has no mission rows; Restore stays a chat word only.
