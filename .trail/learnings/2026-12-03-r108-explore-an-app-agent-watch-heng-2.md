---
title: "R108 explore-an-app: agent Watch/Learn rides app_name; downloads denied in the browser"
author: Heng
date: 2026-12-03
branch: sf/trellis-harness/t_60132a7c
cost: { minutes: 5, tokens: 133843 }
id: l-2048cb63
scope: repo
status: active
replaces: l-4e0fecf7
src: agent
touches:
  - aux/packages/pane/src/driver/downloads.ts
  - aux/packages/pane/src/driver/downloads.test.ts
  - aux/packages/mission/src/learn/explore.ts
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/pane/src/driver/snapshot.ts
  - aux/packages/pane/src/driver/actions.ts
  - aux/packages/pane/src/driver/snapshot.test.ts
  - aux/packages/aux-node/src/wire_learn.test.ts
---

Decided: the agent's full Watch/Learn (steps + data calls, ONE card) is started by app_learn start with explore/watch; the extras (explore, minutes, skill name, keep) travel packed in the app_name field as 'wl1:'+JSON (CoreAppLearnHost.hint in agent-runtime/pane-host.ts, decodeLearnHint in aux-node/wire_learn.ts) because aux-node/panes.ts forwards only action, pane_id and app_name of a pane.act {kind:'app_learn'}. If panes.ts is ever opened, pass real fields and drop the packing. The agent's own clicks/typing are recorded by wrapping the pane actor's act (hookActor in wire_learn.ts) and feeding mission/src/learn/explore.ts agentEvents to LearnService.events; the element is named from the snapshot taken BEFORE the action. LearnService.cut/stop(name) let one session save one skill per path. Rework (review: downloads were not refused in production): (1) the pane driver snapshot now gives every link ref its absolute http(s) address (href, pane/src/driver/snapshot.ts linkTarget, read from DOM.describeNode of a/area), so exploreCheck's leaves-the-site and file-link checks work on the REAL snapshot, not only on a test fixture; (2) while an exploring session runs, the browser itself refuses downloads on that pane (pane/src/driver/downloads.ts denyDownloads: Page.setDownloadBehavior deny, Browser.* fallback, 'default' put back in the session's restore); if neither can be set, startWatch throws E_UNAVAILABLE and nothing starts (fail closed); a Page/Browser.downloadWillBegin during an act makes that act refused with a plain reason and it is not recorded; (3) the after-action origin check now covers navigate too (a redirect to a sign-in elsewhere) and goes back to the app page it came from. Ruled out: guessing downloads from the link name/extension alone (a same-site link answers with a file with no tell), editing PaneActor. Watch out: the guard can only judge what the snapshot says, the browser denial is the real stop; the download event arrives a moment after the act, so explore acts wait downloadWaitMs (150ms) before looking; stop must call api.stop BEFORE service.stop; the data-call side has its own 10 min cap (API_LEARN_CAP_MS); tests that share a process leak TRELLIS_SHARED_SKILLS_DIR, exploreSetup deletes it; wire_learn.test.ts builds its pane snapshot with the real RefStore+renderSnapshot, keep it that way. Not done: explore on browser-extension tabs (E_UNAVAILABLE; add-on card).
