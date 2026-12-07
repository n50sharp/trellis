---
title: "R174: a page read is bounded in time; findings and step checks never wait on a busy page"
author: Heng
date: 2026-12-07
branch: v1016-r174
id: l-7dddbd94
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/runner/progress.ts
  - aux/packages/mission/src/runner/run.ts
  - aux/packages/mission/src/runner/step_check.ts
  - aux/packages/pane/src/driver/actions.ts
  - aux/packages/pane/src/driver/snapshot.ts
  - aux/packages/tools/src/mission.ts
  - aux/packages/tools/src/pane.ts
---

Decided: collectSnapshot (aux/packages/pane/src/driver/snapshot.ts) asks the AX tree, layout metrics, frame tree and ONE DOMSnapshot.captureSnapshot together, takes every element's tag and attributes from that DOM snapshot (no DOM.describeNode per element), and asks DOM.getBoxModel with SNAPSHOT_LOOKUPS_IN_FLIGHT (8) look-ups at once until SNAPSHOT_DEADLINE_MS (2.5 s); an element not placed in time is still listed (no box, not viewport-filtered), counted in unplaced, and the text says 'the page was busy'. PaneDriver.snapshot shares one read between callers asking at the same time (agent read, step check look, finding evidence). Why: on God's Eye View with 11.6K aircraft the page had only 43 controls, but the old read asked 2 DOM questions per control one after the other and each answer waited for the busy page's next frame: reads took 34-64 s (ledger pane_observed), pane_snapshot hit its 30 s limit, timed-out reads kept running and piled up, and the step check's 4 s look (CHECK_CAP_MS) always fell back to 'the page could not be read in time'. Watch out: keep SNAPSHOT_DEADLINE_MS under the mission runner's CHECK_CAP_MS (4 s) or the step check loses the page again; clicks never use the snapshot box (resolveBoxForRef asks the live box), so a box-less partial entry is safe; nothing inside a <canvas> is a pointer-only control. mission_finding (tools/src/mission.ts) caps its evidence at EVIDENCE_CAP_MS (4 s), records the finding without late evidence and says not to send it again; its tool limit is 8 s. pane_act accepts kind snapshot (an agent sent {kind: 'x'} meaning a read). The lenient step check (mission step_check.ts rowOf) reads a button named '<thing>: ON/OFF/FALLBACK/STALE...' as a state row: GEV's layer rows are buttons. Ruled out: a huge accessibility tree (43 nodes), the browser add-on path (the pane was mission_task, aux pane controller).
