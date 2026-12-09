---
title: E1 error classifier cases and Nous 401/402
author: Heng
date: 2026-12-09
branch: sf/trellis-harness/t_87846025
id: l-80e24fde
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/errors.ts
---

decided: Ported Hermes v1.0 agent/error_classifier.py cases (context overflow error.code, byte-cap 400s, 403 reset-window rate limit, Cloudflare/HTML error pages, Nous 402 usage_window_and_credits_exhausted / plan-window limit) and agent/retry_utils.py reset_delay_from_message into aux/packages/agent-runtime/src/errors.ts classifyProviderError; added R190 Nous subscription 401 abort ('Nous sign-in expired: sign in again on the overlord Welcome page') while keeping nous_api_key/provider.nous_api_key on rotate_credential. ruled out: Changing loop.ts for the timed-out compaction rule because loop.ts preflight already catches compaction errors and context/src/compact.ts writes a fallback capsule on summarize timeout rather than blocking the turn. watch out: Cloudflare/HTML 403 and 403 reset-window checks must run before the 401/403 rotate_credential branch, and 402 prepaid credits must stay distinct from Nous plan/usage-window limits.
