---
title: Single-read AuxToml and toml_subset split
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_6ac59dcf
id: l-27c4f506
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/config.ts
---

Decided: Moved parseTomlSubset and stripInlineComment unchanged from aux/packages/aux-node/src/config.ts into toml_subset.ts (re-exporting parseTomlSubset from config.ts for unowned mcp_home.ts) and added loadAuxToml(configDir, deps): AuxToml plus tryLoadAuxToml in config.ts. main.ts reads aux.toml once into auxToml and passes it to nodeBackground, startServices, startMissions, startFleet, wireUiMinion, createNodeSkillShare, wireMinionPages, and publishMinionPage; loadAuxConfig, loadNotifyConfig, loadChangesConfig, loadTrustConfig, loadTailConfig, loadFleetConfig, loadMissionsConfig, loadBackgroundConfig, loadMinionPagesConfig, isTailnetServeEnabled, readConfiguredPageUrl, and skillShareEnabled keep their signatures by delegating to loadAuxToml/tryLoadAuxToml. Ruled out: dropping _apps from exported originAllowed(_apps, url) in missions.ts because unowned missions.test.ts:207-210 calls originAllowed with two arguments (localMissionRunner now calls originOfHttpUrl directly, while originAllowed stays for missions.test.ts); also ruled out extending parseTomlSubset for [[notify.rules]]. Watch out: main.ts loads auxToml and calls nodeBackground(auxToml) inside startAuxApiServer's try/catch so EACCES fallback is preserved and CronService's attachBackground inherits hubAuxToml without a second read; panes.test.ts, wire_trust_minion.test.ts, and missions_watch_pictures.test.ts match exact call lines in main.ts and wire_services.ts.
