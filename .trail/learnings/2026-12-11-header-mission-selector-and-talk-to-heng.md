---
title: Header mission selector and Talk to stay in step through one window event
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_902d7ab7
cost: { minutes: 1, tokens: 3000 }
id: l-5dc05360
scope: repo
status: active
src: agent
touches:
  - "aux/packages/mission/static/operate.mjs#chooseMission"
  - "aux/packages/mission/static/talk-to.mjs#drawSync"
  - aux/packages/mission/static/operate.html
  - aux/packages/mission/static/assist-panel.css
---

## Decided
- R198-C1 (r198-spec.md 3b): ONE handler, operate.mjs chooseMission(missionId, source), sets the page and Talk to. picker/chip/chat-words: a different mission goes through selectMission (which mounts a fresh chat panel on it); the mission already shown only calls assistHandle.setMission (back to its chat). source talk-to (and read-only done/archived rows): selectMission(id, {keepChat:true}) so mountDynamicSlots keeps the chat Talk to already opened.
- The join is window event kheira:mission-selected {missionId, source}. operate.mjs sends 'picker' and 'chip' and acts only on 'talk-to' and 'chat-words'; talk-to.mjs sends 'talk-to' (only when the page shows another mission; Overlord and machines never send) and only redraws its note on the others. Nobody answers its own source: no loop.
- Talk to reads the page's mission live from #mission-picker .value and data-mission-name (talk-to.mjs pageMission), so no extra state crosses the files; a page without #mission-picker (minion) draws no sync note.
- Talk to tells the page which missions wait (kheira:missions-waiting, from the assist/talk list's waiting flag); operate.mjs draws the new header #needs-you-chip from it (1: opens that chat and scrolls to .assist-msg-approval; several: a short list).
- Shown mission achieved (poll sees open -> done/archived) or deleted (feed onError 404): leaveShownMission moves to the next open mission; the chat follows only when Talk to's select was on mission:<that id>. The owner's own Complete is NOT moved away (goal-check onChange already applied the state, so the poll sees no change) - R78 tests want Done shown.
## Tried and ruled out
- Making old tests use the button: operate-no-mission, r180-one-canvas/-owner-pick, v101/v103/v104, memory_v111, r113c, d70 (not owned by this card) build select#mission-picker and dispatch change. renderMissionPicker keeps the old option list when the element is a SELECT (pickerIsButton()); a later card owning those tests can drop that branch.
- Styling in operate.css: not owned. The selector/chip/note CSS is in assist-panel.css with selectors stronger than operate.css's ".topbar #mission-picker" (that sheet loads later).
## Watch out
- mode.mjs auto-mount follows #mission-picker 'change' events; the button never fires one, so selectMission dispatches a synthetic 'change' and operate.mjs's own change listener returns early for the button (else it would reselect in a loop).
- The inner label is .mission-select-label, NOT .picker-label: d52.static.test.ts measures .topbar .picker-label against #mission-picker for overlaps.
- List row clicks stopPropagation: Show/Hide archived redraws the rows under the pointer and the document's outside-click check would close the list.
- The stage bar (stage-bar.mjs/counts.mjs, not this card) still shows its own "N needs you" summary from another count; c2 should merge it with #needs-you-chip.
- talk-to.mjs drawTalkList skips rebuilding the pull-down when its list is unchanged (R59); it must still set the shown value, or a header pick that lands before Talk to's own change finished leaves the old choice on screen (found on Ryzen, 3b row 2).
- Test fakes must answer copies (JSON round trip): operate.mjs keeps the objects it is given, so a test that mutates the fake's mission also mutates the page's and the poll sees no change.
In the code: operate.mjs chooseMission, missionListRows, renderMissionButton, onListKeyDown, leaveShownMission, renderNeedsChip; talk-to.mjs MISSION_SELECTED, MISSIONS_WAITING, pageBus, announceMission, drawSync, drawWaitingBadge, sendWaiting; tests static/mission-select-sync.test.mjs.
