---
title: "Frozen tab picture: the add-on restarts a quiet screencast and gives up a stalled re-encode"
author: Heng
date: 2026-12-06
branch: main
id: l-6751d45f
scope: repo
status: active
src: agent
touches:
  - "aux/packages/browser-ext/src/debugger_driver.ts#shot"
  - aux/packages/aux-node/src/browser_ext.ts
---

Decided: DebuggerTabDriver.shot restarts a tab's screencast (stop+start, at most once per staleFrameMs=8 s) when its last screencast frame is older than that, and waits up to shotWaitMs for the fresh frame Chrome paints for a new screencast (else the newest old frame); every re-encode goes through squeeze() with recompressTimeoutMs=4 s. Why: the overlord's /mission/api/minion-panes/frame -> pane_op screenshot -> browserExt.shot (aux-node browser_ext.ts) -> service.shot -> add-on shot() re-encodes lastFrames; when the screencast went quiet nothing restarted it except resumeLive on the add-on's own reconnect, and a re-encode with no time limit kept 'shrinking' set (big globe frames skipped for good) and could stall shot() so the node fell back to its cached frames entry. Either way the overlord got the same JPEG with a fresh 'at'. The aux->core 'link down (frame: read EPIPE) ... back' line is the node's publish link to its own core (D86), not the add-on link; it does not stop shot(). Watch out: needs the add-on rebuilt and reinstalled; browserExt.shot still falls back to the cached frame silently when the add-on cannot answer. Not reproduced live: inferred from the code paths.
