---
title: "D66: one page stream, closed panes end at once, 3 held connections at most"
author: Heng
date: 2026-12-02
branch: sf/trellis-harness/t_e0b0cd19
cost: { minutes: 16, tokens: 214540 }
id: l-2f4e93a6
scope: repo
status: active
src: agent
touches:
  - docs/ux/v0117/d66-check-before.txt
  - docs/ux/v0117/d66-check.mjs
  - docs/ux/v0117/d66-check.txt
  - docs/ux/v0117/d66-operation-1440x900.png
  - aux/packages/canvas/static/app.mjs
  - aux/packages/canvas/static/lib/view-gate.mjs
  - aux/packages/canvas/static/lib/view-gate.test.mjs
  - aux/packages/mission/src/ui/d66.static.test.ts
  - aux/packages/mission/static/connection-budget.mjs
  - aux/packages/mission/static/connection-budget.test.mjs
---

Decided: (1) shared-es.mjs: makeSharedEventSource is memoised per real EventSource class and pageEventSource(given) is what every component (kanban, stage-bar, mode, counts, chat, sidepanel, audit-tab, rules-tab, tabs-approvals/findings/live, terminal) now calls instead of 'ctx.EventSource ?? global EventSource'; a component mounted without an EventSource used to open its own /mission/api/stream (4 streams on the real overlord). terminal keeps an explicit null as 'no stream' (keepNull). (2) canvas server: PaneOverlayCache keeps a bounded set of panes that said pane_closed (isClosed/hasPane); /<node>/<pane>/stream answers 404 E_PANE_CLOSED at once for those, and ViewerRegistry.openStream ends a stream for a pane nobody has heard of with a pane_closed overlay after unknownPaneGraceMs (default 600 ms, option on CanvasServerOptions); a pane_closed overlay delivered to an open stream is pushed and then the stream ends. canvas static app.mjs + lib/closed-note.mjs show 'This app was closed', stop, and postMessage trellis-canvas-closed to the Operation page; operate.mjs then runs onAppClose(slot,{machine:false}) so the slot stops pointing at the pane without asking the machine again. (3) Budget: page stream 1 + one held canvas stream per canvas on screen = 3 with the default layout, 3 left for normal calls (mission/static/connection-budget.mjs, op.connectionBudget()). A canvas nobody can see (background tab, minimized card = 0x0 iframe) pauses its stream (lib/view-gate.mjs) and resumes when seen. Ruled out: turning the canvas stream into a short poll, because the canvas carries frames and overlays that would lose the live picture; minion-only panes already use the R51 short-poll picture and hold nothing. Ruled out: a 404 for every pane not in the cache, because the cache is only filled by overlays and watched frames, so a valid but unwatched pane (after a canvas restart) is unknown too; hence the short grace instead. Watch out: a valid pane that takes longer than the grace (600 ms) to send its first frame after a canvas restart is shown as closed; raise unknownPaneGraceMs if that happens. The view gate relies on resize firing in a display:none iframe; the real-browser check (docs/ux/v0117/d66-check.mjs, before/after logs beside it) proves the page-level result, not the minimize pause. Any new component that opens an EventSource must go through pageEventSource or it will take a connection of the browser's 6 again.
