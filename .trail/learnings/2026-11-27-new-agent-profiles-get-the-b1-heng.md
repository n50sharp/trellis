---
title: New agent profiles get the B1 default toolsets
author: Heng
date: 2026-11-27
branch: tmp/wire-ts
id: l-cb7fa133
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/agent_profiles.test.ts
  - aux/packages/aux-node/src/agent_profiles.ts
  - aux/packages/aux-node/src/wire_ui_overlord.test.ts
---

Decided: aux-node/src/agent_profiles.ts writes the assist and worker profiles with defaultToolsetsLine() from skills_home.ts (B1 DEFAULT_AGENT_TOOLSETS) instead of the old memory/history/pane line; upgradeOldToolsets still upgrades older profiles at start. Watch out: wire_ui_overlord.test.ts asserts the assist profile line.
