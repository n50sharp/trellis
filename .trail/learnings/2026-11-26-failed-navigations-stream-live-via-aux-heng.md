---
title: Failed navigations stream live via aux-node
author: Heng
date: 2026-11-26
branch: sf/trellis-harness/t_d6dd7916
cost: { minutes: 2, tokens: 53396 }
id: l-9a23355e
scope: repo
status: active
replaces: l-fe87a6bb
src: agent
---

Supersedes the earlier unreachable-address learning where it said nav_error reaches the canvas only through ?nav_error= on open. PaneController.failNav emits nav_error/nav_ok through onOverlay, but aux-node LivePaneController.publishOverlay only forwarded action/action_update/lease, so they were dropped; and open() threw E_UNREACHABLE before attachLive, so the kept pane streamed nothing. Now open() catches E_UNREACHABLE, attachLive()s the kept pane (err.paneId), replays its navError, rethrows; publishOverlay forwards nav_error/nav_ok to OverlayPublisher.navError/navOk. Test: panes.test.ts 'live pane navigation failures'. Watch out: aux-node/src/panes.ts is outside the card owns; the reviewer required it.
