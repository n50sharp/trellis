---
title: v1.3.1 Steps chip button look and contrast
author: Heng
date: 2026-12-17
branch: sf/trellis-harness/t_402f5f21
id: l-779b857e
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/assist-panel.css
  - aux/packages/browser-ext/static/sidepanel.css
---

Decided: On the Overlord/Minion page chat (aux/packages/mission/static/assist-panel.css), .assist-panel .assist-form > .assist-steps-chip previously set color: var(--accent-ink, var(--accent)) (#261208 dark brown) with background: transparent when aria-pressed='true', causing 1.05:1 contrast against the dark --inset composer background (#1b0e09), plus a 999px pill shape and 40px height inherited from .btn. Styled it as a 32px, 8px-radius, weight-600, 13px button using --surface-2/--line-2/--text when off (12.10:1 painted contrast) and --grad-btn/--text when on (4.76:1 painted contrast), matching .assist-send. In the add-on side panel (aux/packages/browser-ext/static/sidepanel.css), removed the 24px pill override on .assist-form-actions #verbose-btn so off inherits .sp-btn.sp-btn-sm (32px, 8px radius, --surface-2/--line-2/--text, 12.15:1 painted contrast) and [aria-pressed='true'] matches #chat-send/.sp-btn-primary (linear-gradient(135deg, var(--accent), var(--accent-deep)), --accent-ink, weight 700, 9.51:1 painted contrast). Ruled out: inventing new color tokens or keeping transparent pill styling, and touching .assist-send or chat.css (chat.css does not style .assist-steps-chip). Watch out for: assist-panel.test.mjs and sidepanel.test.ts each include a local CSS-cascade + WCAG contrast test reading computed styles on the fake DOM; in assist-panel.test.mjs, chip.click() calls updateSend() which resets send.disabled = true, so send.disabled = false must be set inside the theme loop before computing active Send styles. Not done: headless Chromium verification ran against a local 127.0.0.1 static/mock server on Ryzen (never touching the owner's Edge/Chrome or effibit01); no live running Overlord/Minion daemon UI was modified or reloaded.
