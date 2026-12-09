---
title: "Model key cooldown is sized by the kind of limit, and spent allowances rest longer than the 15 minute cap"
author: Heng
date: 2026-12-09
branch: sf/trellis-harness/t_65bf4ed7
cost: { minutes: 15, tokens: 135659 }
id: l-2d80dc7e
scope: repo
status: active
src: agent
touches:
  - core/internal/budget/pool_test.go
  - core/internal/egress/egress_cooldown_test.go
  - core/internal/budget/pool.go
---

## Decided
budget.ClassifyLimit (core/internal/budget/pool.go) sorts a refused model call into window / plan_window / quota / transient, ported from Hermes agent/credential_pool_errors.py bench_kind (commit 6d93e0bb19b), agent/provider_error_resets.py set_reset_from_vendor_headers + _duration_string_seconds (-> resetFromHeaders, DurationString) and agent/error_classifier.py names_quota_exhaustion (-> namesQuotaExhaustion, same word lists). Order: Retry-After, then x-ratelimit-reset-requests/-tokens, anthropic-ratelimit-requests/-tokens-reset (first future hit wins), then body fields resets_in_seconds/retry_after/resets_at/reset_at/retry_until/resets_at_ms (top level or under error). 429 with a reset = window (cap MaxCooldown 15 min); 429 with spent-allowance words = quota 1 h; bare 429 = transient 30 s / 2 min / 5 min, streak starts over after 15 quiet minutes (Pool.strikes, measured from the last transient bench like Hermes transient_at). 402 = quota 1 h; a 402 naming a plan/usage window (planWindowWords, e.g. Nous usage_window_and_credits_exhausted) WITH a reset = plan_window until that reset (cap MaxPlanCooldown 7 days). A 402 with a reset but no plan words stays quota: prepaid credits do not come back at a header's time.
MaxCooldown stays 15 min: egress/budget_test.go TestCredentialPoolRotatesAndCoolsDown pins Retry-After 99999 -> 12:15. So quota (1 h) and plan windows are deliberately ABOVE MaxCooldown; the cap only bounds what a rate-limit header says.
egress.go (credentialLimited) peeks at most 16 KiB of a 402/429 body for the words and puts it back with io.MultiReader, so the client still gets every byte. The all-keys-cooling refusal now carries details.cooldown_kind and details.cooldown_until from Pool.Cooling (soonest-ending cooldown); card N1f reads them.
## Tried and ruled out
Adding a kind field to the fallback event: events.go payloadFieldsByKind fixes its fields (not owned by this card), so the kind leads the free-text reason ('quota: provider answered 402'). Parsing 'it resets at 18:00' from a message: no timezone, ruled out; such a 402 is quota 1 h. Hermes anthropic-ratelimit-unified-* (5h/7d Claude plan windows) not ported: Kheira uses API keys there.
## Watch out
egress/budget.go credentialRateLimited is now unused (not owned here); delete it in a card that owns budget.go. Pool.RateLimited still works (retryAfter<=0 now means the transient ladder, DefaultCooldown is 30 s, was 60 s). If the client asked for gzip, the peeked body is compressed and the words are not seen: 402 still -> quota, 429 -> transient. Pool state is in memory: a restart forgets cooldowns and streaks.
