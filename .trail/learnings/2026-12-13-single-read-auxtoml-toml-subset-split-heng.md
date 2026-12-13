---
title: "Single-read AuxToml, toml_subset split, and originAllowed signature"
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_6ac59dcf
id: l-be20e853
scope: repo
status: active
replaces: l-27c4f506
src: agent
touches:
  - aux/packages/aux-node/src/config.ts
  - aux/packages/aux-node/src/missions.ts
---

Decided: Moved parseTomlSubset and stripInlineComment unchanged from aux/packages/aux-node/src/config.ts into toml_subset.ts (re-exporting parseTomlSubset from config.ts for unowned mcp_home.ts) and added loadAuxToml(configDir, deps): AuxToml plus tryLoadAuxToml in config.ts. main.ts reads aux.toml once into auxToml and passes it to nodeBackground, startServices, startMissions, startFleet, wireUiMinion, createNodeSkillShare, wireMinionPages, and publishMinionPage; loadAuxConfig, loadNotifyConfig, loadChangesConfig, loadTrustConfig, loadTailConfig, loadFleetConfig, loadMissionsConfig, loadBackgroundConfig, loadMinionPagesConfig, isTailnetServeEnabled, readConfiguredPageUrl, and skillShareEnabled keep their signatures by delegating to loadAuxToml/tryLoadAuxToml. Dropped _apps from originAllowed(url: string) in missions.ts (localMissionRunner calls originOfHttpUrl directly). Ruled out: extending parseTomlSubset for [[notify.rules]], or adding a runtime arguments shim in originAllowed. Watch out: main.ts loads auxToml and calls nodeBackground(auxToml) inside startAuxApiServer's try/catch so EACCES fallback is preserved and CronService's attachBackground inherits hubAuxToml without a second read; panes.test.ts, wire_trust_minion.test.ts, and missions_watch_pictures.test.ts match exact call lines in main.ts and wire_services.ts; unowned missions.test.ts:207-210 passes _apps as the first positional arg to originAllowed, so dropping _apps fails missions.test.ts:209 at runtime until missions.test.ts is added to owns and updated.
