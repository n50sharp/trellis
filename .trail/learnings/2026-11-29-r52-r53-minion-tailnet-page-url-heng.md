---
title: R52+R53 minion tailnet page_url via terminal.out and fleet_status wrapper
author: Heng
date: 2026-11-29
branch: sf/trellis-harness/t_bfe2f8d6
id: l-ad353531
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/main.ts
  - aux/packages/aux-node/src/minion_pages.test.ts
  - aux/packages/aux-node/src/minion_pages.ts
  - aux/packages/mission/src/team/index.ts
  - aux/packages/mission/src/team/team.test.ts
  - aux/packages/mission/src/team/team.ts
  - aux/packages/mission/static/team.mjs
  - aux/packages/mission/static/team.test.mjs
---

Core fleet kind hello is origin C only with additionalProperties:false, so aux cannot send page_url in hello. Minions publish via tailscale serve --bg --https=4480 http://127.0.0.1:4480 (tailnet.ts publishMinionPage) and announce page_url via existing M2O origin-X kind terminal.out (payloads/terminal.out.json allows extra properties; wire_ui_overlord ignores unknown request_id). Overlord main.ts wraps socketMissionsCore with wrapMissionsCoreWithPageUrls (fleet_status.ts), persisting node_id->page_url in <stateDir>/minion-page-urls.json and enriching fleet.status nodes; team.ts reads page_url from fleetStatus into TeamMember/TeamOverlord and team.mjs renders 'Open <name>'s Trellis' links (plus window.location.origin fallback for the overlord row in browser). minion_pages.ts hostOk checks cached Self.DNSName/Self.TailscaleIPs from tailscale status --json (tailnet.ts) while keeping same-origin checks.
