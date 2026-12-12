---
title: Pane and browser-ext masking tables pinned equal by one python test
author: Heng
date: 2026-12-12
branch: sf/trellis-harness/t_25f9761e
cost: { minutes: 1, tokens: 2638 }
id: l-8c219f74
scope: repo
status: active
src: agent
touches:
  - scripts/test_mask_parity.py
---

Decided: scripts/test_mask_parity.py (stdlib python, run by ci.sh through its existing unittest discover of scripts/test_*.py) pulls each named top-level definition out of aux/packages/pane/src/driver/{netcapture,sensitive,keys}.ts and aux/packages/browser-ext/src/{netcapture,sensitive,keys}.ts, strips comments, indentation and 'export', and demands equality. In netcapture.ts every masking and noise table is identical (ASSET_EXT, ANALYTICS, SENSITIVE_KEY, SENSITIVE_HEADER, looksSecret, maskText/maskBody/maskUrl/maskHeaders, luhn, walk, MASK). Real differences found when the test was written are listed in EXPECTED_DIFFERENT with reasons, product code untouched (owner decision): sensitive.ts redactSensitiveText (pane: [REDACTED_TOKEN]/[REDACTED_SECRET] and key-name ENDS WITH one of 16 suffixes; add-on: [REDACTED] and key CONTAINS one of 6 words, so add-on redacts tokenCount, pane does not; pane redacts pwd/credential, add-on does not), pane-only SECRET_TEXT_RE/SENSITIVE_KEY_SUFFIXES/isSensitiveKeyName, targetDescriptor (pane reads buttonText), TargetMetadata; keys.ts: add-on KEY_ALIASES is a strict subset of the pane's (14 pane-only aliases pinned in PANE_ONLY_ALIASES), keyDescriptor/resolveKeyPress/parse and the is*Key helpers differ. Ruled out: a shared import (the add-on build strips types per file, no shared runtime; one shared driver core is v1.3). Ruled out: stripping trailing // comments in the extractor (regex literals contain //); it only drops comment-only lines, so never put a trailing comment on the last line of a masked definition. Watch out: the list is pinned both ways, if an EXPECTED_DIFFERENT pair becomes equal the test fails and asks you to remove the entry; a new regex in one copy needs the same edit in the other, or add the name to PAIRS. Run: python3 -I scripts/test_mask_parity.py.
