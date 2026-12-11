---
title: "Operation page stripped to minimal but the chat's hidden hands stay mounted"
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_4a232db8
cost: { minutes: 22, tokens: 345341 }
id: l-9f28353e
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/ui/mission-label.static.test.ts
  - aux/packages/mission/src/ui/operate-no-mission.static.test.ts
  - aux/packages/mission/static/operate.test.mjs
  - docs/design/2026-12-11-r198-chat-words.md
  - aux/packages/mission/static/operate.html
  - aux/packages/mission/static/chat-cards.mjs
  - aux/packages/mission/static/operate.mjs
  - aux/packages/mission/static/mode.mjs
  - aux/packages/mission/src/ui/d52.static.test.ts
  - aux/packages/mission/src/ui/d70.test.ts
---

Decided (R198-B1, aux/packages/mission/static/operate.html/.mjs/.css): the Operation page lost Show archived, Refresh, Restore, the archive/clean up/delete/new mission menu items and their dialogs, the Missions link, the Stop mission strip (stop-mission-btn + dialog), card-size slots (card-size.mjs import dropped), the Terminal card shell (#terminal-slot now sits at the foot of #canvas-main), the duplicate mode segment fallback and the chat Maximize (mountAssistMaximize stays exported, not mounted; its CSS stays for r192_width). Settings menu (#operate-menu) order: #owner-login (e-mail), Owner and AI, Plan & alerts (#menu-drawer-btn, now shown at every width), Team, Connect my browser, Restart agents, Restart Kheira, Start setup again; the toggle is a gear icon with aria-label and title Settings. Mission list logic kept in renderMissionPicker: No mission, then pickerMissions() = isOpenMission (ported from mission/src/assist/assist.ts, the R193 Talk-to set: not done, not archived) plus the shown mission, then list rows __archived__ (Show/Hide done and archived missions, refetches ?include_archived=1) and __new__ (navigates to ./mission-setup.html?new=1); option text '<name> · <State>', title = missionFullName (never the id). renderStartBar is contextual: Start only when startAvailability.canStart, Continue only when canContinue, failed/done show the plain #canvas-new-mission-btn (no btn-primary); no-mission state is #canvas-no-mission-main toggled by syncNoMission(). Ruled out: deleting the Open app / Watch-Learn / Memory mounts and #mode-slot / #drawer-toggle-btn outright - static/chat-cards.mjs createPageActions (R198-A2 page_action dispatcher) presses .open-app-btn, .learn-toggle, .memory-toggle, #drawer-toggle-btn and the .mode-per-minion select that mode.mjs auto-mounts into #mode-slot, so deleting them breaks the chat words O25/O34/O36/O37 and 'show the plan'. They stay mounted: slots inside span.chat-tools whose buttons are display:none (panels still drop from .canvas-bar), #mode-slot always hidden (operate.mjs keeps import './mode.mjs' for its side effect), #drawer-toggle-btn display:none. Same for the terminal: chat words drive #term-filter/#term-machine/.term-form, so the terminal stays mounted (card D moves it into the canvas sources). Watch out: .menu-drawer-item was display:none outside the phone media query, which hid Plan & alerts in the new Settings menu (caught by the real browser check, pinned in operate.test.mjs). card-size.test.mjs only ran through an import in operate.test.mjs; that import is gone (card D owns card-size). Non-owned tests that read operate.html: src/ui/d52.static.test.ts needs id=menu-drawer-btn and a '#drawer-toggle-btn { display: none' rule (the 600px media one), src/ui/d70.test.ts needs #start-mission-btn enabled for a planned mission and #start-state text, src/web/static-page.test.ts needs start-bar.css linked.
