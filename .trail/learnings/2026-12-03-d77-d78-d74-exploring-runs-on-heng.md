---
title: "D77 D78 D74: exploring runs on the app the owner sees, ONE card, no hidden pane, real app name"
author: Heng
date: 2026-12-03
branch: sf/trellis-harness/t_6065b21e
cost: { minutes: 25, tokens: 350247 }
id: l-7b190353
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/browser_ext.ts
  - aux/packages/aux-node/src/browser_ext_d78.test.ts
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/aux-node/src/wire_learn_d78.test.ts
  - aux/packages/aux-node/src/wire_ui_minion.ts
  - aux/packages/aux-node/src/wire_ui_minion_d78.test.ts
  - aux/packages/mission/src/assist/explore_chat.ts
  - aux/packages/mission/src/assist/explore_chat_d78.test.ts
  - aux/packages/tools/src/app_learn.ts
  - aux/packages/tools/src/app_learn_d77.test.ts
---

Decided: (1) The minion page chat and the add-on side panel (it POSTs /mission/api/assist on the minion's page server) now go through Kheira's explore path: createMinionChat(explore dep) in wire_ui_minion.ts -> createExploreChat. The page route (mission/src/minionui/ui.ts, not owned) hands chat.ask only the text, so createAddonContextSniffer sits in the 'restart' http slot (runs before ui.handle), keeps the add-on's context (active_tab/attached_tabs) and replays the body by overriding req[Symbol.asyncIterator]; attachedTabPane maps tab_id -> pane 'x-<tabid>-<sid>'. chooseExplorePane order: app named in the sentence > add-on tab > canvas > only owner-opened > the only one in a canvas. matchExplore also refuses 'stop exploring'/'do not explore'. (2) Exploring on an add-on tab: wire_learn.ts hookExtPane wraps that tab's pane_act through browser_ext.ts wrapExtAct (registry used by the ext pane proxy); the guard reads the add-on snapshot text with exploreViewFromText (mission/src/learn/explore.ts). The add-on snapshot has NO link addresses and the add-on cannot refuse downloads, so a link named like a file is refused by NAME (FILE_NAME in exploreCheck) and an act that ends on another site is undone by navigating back; a same-site link with a file answer and no tell is NOT stopped on an add-on tab (the browser-level denyDownloads exists only for Kheira panes). The guard judges the page the agent last read (snapshot tap / act answer), because taking an extra snapshot could renumber the agent's refs. (3) ONE card: startWatch is single-flight per pane (pendingStarts); explorePort.start records kheiraStarts/agents; the agent's app_learn start for a guarded agent returns the running session (already_running:true, tools/app_learn.ts says so) instead of a card or E_CONFLICT. An unanswered or aborted approval always withdraws its card (cancelTask in a finally) and agent starts give up after agentApprovalWaitMs (170 s, under the tool's 180 s) with E_TIMEOUT; a late approve of an abandoned start used to leave a live session nobody knew about, which is the likely source of the stale 'already watching'; startWatchOnce also sweeps sessions it started that have no watch entry (ownSessions). (4) pane_open of a guarded agent is refused with a plain reason: setPaneOpenGuard in browser_ext.ts (ext open path) AND a wrapper put on ctl.open in createLearnWiring (restored on close()). (5) Starter skills: .starter-installed.json is now {version:2, skills:{name: sha256 of shipped text}}; a changed shipped text replaces an unedited copy; legacy array markers compare against SHIPPED_BEFORE_HASHES (v1.0.1 and v1.0.2 explore-an-app) in skills_home.ts, so add the old hash there whenever another starter skill's text changes. (6) App name: mission/src/learn/app_name.ts appDisplayName (given name > non-address title > page title > host), used by startWatchOnce and learnPanePort.app (caches the page title from view()). Ruled out: editing minionui/ui.ts or browser-ext (not owned), a global request interceptor, taking a fresh add-on snapshot on every act. Watch out: the overlord's own add-on chat without a 'to' machine still goes to the helper (not covered); the app codemap note in the Obsidian vault is outside this worktree and needs the new routes/behaviour added.
