---
title: Provider profile base drops /v1 for openai-completions
author: Heng
date: 2026-11-26
branch: demo-build
id: l-8512c6a6
scope: repo
status: active
src: agent
touches:
  - core/internal/fleetd/frontdoor_provider.go
---

decided: handleSetupProvider trims a trailing /v1 from the base URL of an openai-completions provider before writing the egress profile. The agent runtime builds every openai-completions request against its canonical base https://api.openai.com/v1 and egress rewrites it to /egress/<profile>/v1/chat/completions, then appends that to the profile base, so the Welcome presets (Nous, OpenAI, OpenRouter all end in /v1) produced /v1/v1/chat/completions: 404 on every model call (fleet/missions 404, missions stayed draft on the real ryzen). The working demo profile had base https://inference-api.nousresearch.com. ruled out: changing the preset list (the owner-facing base URL stays the documented one) and changing egress path joining (other profiles rely on it). watch out: the google preset (/v1beta/openai) is still wrong for this adapter; it needs its own path mapping.
