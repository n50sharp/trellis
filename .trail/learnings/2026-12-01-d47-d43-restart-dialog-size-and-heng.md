---
title: D47+D43 Restart dialog size and Learn API review card
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_7ab15765
id: l-27b2aa5c
scope: repo
status: active
src: agent
---

Decided: unified #restart-dialog on operate.html and minion-operate.html to use class='card confirm-dialog restart-dialog' (34rem, overflow: visible, matching .browser-dialog) with .restart-node-wrap flex wrapping in operate.css and minion-operate.css. For D43, wrapped .learn-review-list and .learn-review-writes inside .learn-review-body (overflow-y: auto) in learn.mjs renderReview() so .learn-review-footer (.learn-review-save) sits outside the scrolling list as a sticky footer, raised .learn-panel max-height to min(620px, 78vh), replaced var(--muted) in learn.css with var(--text-2, #f6e4cf) (>=11.5:1 on --card/--card-2), and replaced opacity: 0.62 on .learn-review-item.is-dropped with opacity: 0.88 + dashed border. Ruled out keeping .dialog on minion-operate.html because it diverged in width/padding/gap from operate.css .confirm-dialog. Watch out: operate.test.mjs static tests check .dialog-backdrop z-index and position:fixed, and learn.css has a grouped selector containing .learn-review-footer before its dedicated sticky rule.
