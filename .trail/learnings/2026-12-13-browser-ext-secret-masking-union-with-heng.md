---
title: browser-ext secret masking union with pane
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_595e323a
id: l-16979cfe
scope: repo
status: active
src: agent
touches:
  - aux/packages/browser-ext/src/sensitive.ts
  - scripts/test_mask_parity.py
---

Decided to add SECRET_TEXT_RE, SENSITIVE_KEY_SUFFIXES, and isSensitiveKeyName to aux/packages/browser-ext/src/sensitive.ts so redactSensitiveText redacts the union of pane suffixes and add-on substrings (keeping tokenCount redacted). Ruled out narrowing to suffixes-only. Moved SECRET_TEXT_RE, SENSITIVE_KEY_SUFFIXES, and isSensitiveKeyName out of EXPECTED_DIFFERENT in scripts/test_mask_parity.py.
