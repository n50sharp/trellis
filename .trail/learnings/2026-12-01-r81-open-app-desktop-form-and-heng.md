---
title: R81 Open app desktop form and minion adapter
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_6b89a1b6
id: l-b9039dc6
scope: repo
status: active
src: agent
---

Decided: open-app.mjs treats http(s):// (case-insensitive) as web addresses, rejects other URI schemes (like javascript:) in canOpen() while allowing Windows drive paths, and sends {node_id, desktop_app, canvas} for plain names without showing the allow box. On desktop success (pane_id desktop:* or desktop_app), open-app.mjs keeps the form open and renders '<App> started on <machine> (window "<title>"); the agent can read and use it.' in .open-app-started, while operate.mjs onAppOpened() and minion-operate.mjs onOpened() return early so no desktop row enters the pane pickers. Minion localOpenAppFetch() forwards {desktop_app} when desktop_app is present instead of wrapping {url, title}. Ruled out: closing the form on desktop start (hides the started confirmation) or routing desktop apps through canvas state. Watch out: operate.test.mjs enforces no raw hex colors in operate.css after 'Open app...', and open-app.test.mjs requires non-http URI schemes to keep Open disabled.
