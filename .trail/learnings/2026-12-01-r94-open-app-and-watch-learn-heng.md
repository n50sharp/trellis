---
title: R94 Open app and Watch/Learn active button highlights
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_847c61cf
id: l-c96a23b3
scope: repo
status: active
src: agent
---

Decided: use .btn-primary on .open-app-btn only while s.open is true (open-app.mjs setToggleOpen, closed by Open/Cancel/Escape/outside click) and on .learn-toggle while live (learn.mjs render + pollRec session-ended check). Ruled out: relying on .btn.btn-primary alone for Watch/Learn, because learn.css loads after ember.css and .learn-toggle.learn-live overrides color to --block-text (white on orange). Watch out: operate.css and minion-operate.css need .btn.btn-primary.learn-toggle.learn-live { color: var(--accent-ink); } to beat learn.css specificity, and FakeDocument lacks doc.addEventListener/contains so open-app.mjs falls back to doc.body and parentNode walk.
