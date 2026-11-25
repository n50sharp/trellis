---
title: Mode gate gets the accessible name for SOP label globs
author: Heng
date: 2026-11-25
branch: main
id: l-10aa6b73
scope: repo
status: active
src: agent
touches:
  - aux/packages/pane/src/driver/actions.ts
---

Decided: PaneDriver passes ActInfo.label = the target's accessible name (targetMeta.name, compactText, omitted for sensitive targets) to the ModeGate. It passed formatLabel's display label ('button "Acknowledge"'), and skills/src/sop.ts matchLabel anchors the glob (^Acknowledge$), so no SOP labels entry ever matched a real control: live e2e009 M3's SOP-covered click asked for a confirmation and timed out. tasks.md: labels are a case-insensitive glob on the target's accessible label. Watch out: pane_action.label stays the display label; only the gate input changed. Test: driver/mode_gate.test.ts asserts label 'View order'.
