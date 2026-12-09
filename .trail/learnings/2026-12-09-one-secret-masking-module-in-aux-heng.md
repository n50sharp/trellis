---
title: "One secret-masking module in aux-sdk: union of the three old copies plus Hermes shapes and a split-chunk stream form"
author: Heng
date: 2026-12-09
branch: sf/trellis-harness/t_aa1a14ce
cost: { minutes: 14, tokens: 187147 }
id: l-1edcff67
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/redact.ts
  - aux/packages/aux-sdk/src/redact.ts
  - aux/packages/memory/src/redact.ts
  - aux/packages/mission/src/learn/redact.ts
  - aux/packages/mission/src/learn/source/facts.ts
  - aux/packages/aux-sdk/src/index.test.ts
  - aux/packages/aux-sdk/src/redact.test.ts
  - aux/packages/memory/src/redact.test.ts
---

Decided: aux/packages/aux-sdk/src/redact.ts is the only redaction in aux/. agent-runtime/src/redact.ts (redactSecrets), memory/src/redact.ts (redactForFleet, Redacted) and mission/src/learn/redact.ts (secretField, secretText) are one-line re-exports by relative path (../../aux-sdk/src/redact.ts, the aux-node -> aux-sdk/src/log.ts pattern) because aux-sdk/src/index.ts and package.json exports were outside the card; mission/src/learn/source/facts.ts imports secretText from it directly. Rules are the UNION of the old copies (a trust boundary: KV min length is now 4, the memory value, not agent-runtime's 6; URL with user:password is masked whole everywhere) plus ports from Hermes agent/redact.py: _PREFIX_PATTERNS vendor list (sk-, SendGrid SG., xapp-, GOCSPX-, ya29., hf_, gsk_, ...), _TELEGRAM_RE (bot id kept, secret masked), _URL_BARE_TOKEN_RE, _CLI_SECRET_FLAG_RE and _CLI_LOGIN_P_RE (flag name kept), _NUMERIC_FIELD_RE, _JSON_ANY_KEY_FIELD_RE and _ENV_ASSIGN_RE gated by is_secret_field_name (ported as isSecretFieldName), mask_secret (maskSecret, display only), exact vault values (opts.values, longest first, 4+ chars). SecretStreamScrubber ports agent/redaction/exact_stream.py ExactValueStreamScrubber (KMP suffix-prefix hold + _masked_span_start) and adds a shape hold: the partial last line and an unterminated PRIVATE KEY BEGIN are held until complete. Marker stays [REDACTED] (stored rows already carry it). Ruled out: porting all of redact.py (2,000 lines; Discord, Zhipu, Hermes-home, phone, approval display are not met by Kheira); pi has no redaction module; making redactSecrets mask 40+ char hex/base64 like the fleet pass (it would eat git ids and paths in compaction) - that stays opt-in via longTokens, used only by redactForFleet. Watch out: isSensitive in agent-runtime/src/fast_privacy.ts calls redactSecrets(probe) !== probe, so every new rule here widens that gate too; a new shape must keep 'plain words, path /tmp/x.txt, id 42' and plain skill names untouched. --token value in prose masks the next word (Hermes does the same). skills/src/ops.ts SECRET_FORMATS and facts.ts redactSourceText are still separate refuse/detect lists (out of this card's owns) - next cleanup candidates. Tests: aux-sdk/src/redact.test.ts, imported from index.test.ts.
