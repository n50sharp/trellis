---
title: "R180 part B: one session per tab, the mission keeps one pane"
author: Heng
date: 2026-12-08
branch: v1020-r180b
id: l-0f11bc75
scope: repo
status: active
src: agent
touches:
  - "aux/packages/mission/src/browserext/holds.ts#TabHolds"
  - "aux/packages/mission/src/browserext/scope.ts#scopePanesToMission"
  - "aux/packages/mission/src/browserext/service.ts#setMission"
  - "aux/packages/aux-node/src/wire_services.ts#paneAppHost"
  - "aux/packages/aux-node/src/wire_services.ts#bindBrowserTabMission"
  - "aux/packages/mission/src/runner/run.ts#missionLive"
  - "aux/packages/mission/src/assist/explore_chat.ts#createExploreChat"
---

Decided: every pane/tab of a node is held by ONE session (TabHolds in mission/src/browserext/holds.ts, one per node on BrowserExtService.holds, also nodeHolds() for the explore chat): kind mission | chat (an agent with no mission, keyed by agent id: pane.act carries no chat session id) | explore (bindAgent while createExploreChat runs). scopePanesToMission gates snapshot/act on ALL panes (not only add-on tabs): a pane another live session holds is refused E_FORBIDDEN with heldElsewhereText, and the session gets its own pane of the app (one it already holds of that origin, else base.open = the agent pane_open path: a new tab in the owner's browser while the add-on is paired, else a Kheira pane); a free pane is claimed by the first session that acts in it. pane_list of an agent leaves out panes another session holds; rows carry session {kind,id,label} and session_name (the label the R180 part A canvas shows). paneAppHost.open takes a free attached tab, else opens the mission's own tab through BrowserExtWiring.openTab (8 s), else a Kheira pane; MissionRunner keeps the pane chosen at the mission's first open for every later step (R127's switch to a later-attached tab removed) unless host.hold says another session took it. BrowserExtService.setMission skips a tab another live session holds (R136 stepStarted and the 3 s sync can no longer move it); only the owner's own page pick (select -> byOwner, when no step runs) moves a held tab and ends that hold. Holds end: MissionRunner releases at turn end (#turnEnded), task.result/blocked, stopBeforeRun and endMission; missionLive (bound in bindBrowserTabMission) is true while a run of the mission works, false once ended or all its runs came back; any other hold goes after HOLD_STALE_MS (10 min) without a claim/act. Ruled out: holding by the mission stamp alone (the stamp is the owner's view and moves with the page pick); auto-switching a mission mid-run to a newly attached tab (two panes per mission, one hidden). Watch out: a chat agent that acted in a tab holds it for 10 min, so a mission starting then gets its own new tab (by the owner's rule); an agent running a mission is that mission for every pane act, chat turns included (no session id on pane.act). The owner's Take over (pane lease, applyLease) never goes through the gate. Reuse: Hermes Agent's browser sessions (tools/browser_session.py session_for_task/owner_task_id: one browser session per task, never shared; BROWSER_INACTIVITY_TIMEOUT cleanup; human_holds_shared_browser: the human always wins) and browser_launcher_holders.py (a dead holder is dropped, never blocks) gave the shape: per-session ownership, idle timeout, owner always allowed.
