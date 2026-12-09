---
title: Welcome Nous subscription sign-in UI (N1c)
author: Heng
date: 2026-12-09
branch: sf/trellis-harness/t_b65d073b
id: l-510d7df5
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/welcome.mjs
---

Decided: In aux/packages/mission/static/welcome.mjs (mountWelcome, ensureNousUi, renderNousAuth), inject #nous-auth-section dynamically above the AI key field (since welcome.html/welcome.css are unowned) using .isolation-switch two-button mode toggle ('Nous subscription (sign in)' vs 'Nous API key'). Reuse: Kheira welcome.mjs and providers.ts patterns; ruled out porting from Hermes (hermes_cli/auth_nous.py is a terminal flow). Watch out: POST /ops/setup/nous/start and /signout must send Content-Type application/json with body {} for canvasSameOrigin; GET /ops/setup/nous/status returns 5 states (not_configured, signed_out, pending, signed_in, expired) and expires_at arrives as RFC3339 with fractional seconds from /start and plain RFC3339 from /status (both parsed with Date.parse); on role=minion show 'Sign in on the overlord' without calling /ops/setup/nous/*; style #nous-verify-link with var(--accent) so it is legible on the dark ember card.
