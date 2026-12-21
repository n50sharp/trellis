---
title: cu26 Hermes computer_use vs Kheira desktop tools
author: Heng
date: 2026-12-21
branch: main
cost: { minutes: 60 }
id: l-267c3802
scope: repo
status: active
src: agent
touches:
  - aux/packages/tools/src/app_op.ts
  - aux/packages/pane/src/desktop/driver.ts
  - aux/packages/pane/src/desktop/helper/uia-helper.ps1
---

Decided: Hermes's computer_use (~/.hermes/hermes-agent/tools/computer_use, cua-driver) has NO open-app, close-app or wait-for-window action (schema.py:20-35; wait is a sleep, backend.py:144-147), so every cu20 failure (LaunchApp new-window-only uia-helper.ps1:585/596, Paint lookup :570-572, close 501 minion.ts:180 / service.ts:348) is in a step Hermes never attempts. In the fleet it ran 7 times (default state.db, 21 Sep 2026, this Linux VM), all failed (X11 GetImage); 0 runs on Windows or Ryzen, so 'it works for Hermes' is NOT PROVEN. Decided: take Hermes's exact window target (sticky pid+window_id, input_target_mismatch, tool.py:74-113, 505-513) as cu27: app_op.ts:237 windowSchema has no handle and driver.ts:467 pick takes matchWindow(...)[0]. Ruled out: renaming to one computer_use tool (no behaviour change, prompt/test churn); replacing the helper with Cua Driver (against Q1, fixes no cu20 cause). Watch out: cua-driver sends telemetry by default (cua-driver --version says so); run 'cua-driver telemetry disable' before any cu15 run on Ryzen.
