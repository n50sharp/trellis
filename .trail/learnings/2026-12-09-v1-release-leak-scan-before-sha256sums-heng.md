---
title: V1 release leak scan before SHA256SUMS
author: Heng
date: 2026-12-09
branch: sf/trellis-harness/t_71852563
id: l-50d3d3e0
scope: repo
status: active
src: agent
touches:
  - scripts/release.sh
---

Decided: scripts/scan_release.py (stdlib only) walks the staged dist/<version> tree and inspects *.tar members in-memory via tarfile so aux-<os>-<arch>.tar is scanned without temp extraction; scripts/release.sh invokes python3 -I scripts/scan_release.py right before SHA256SUMS and never skips it on --allow-dirty. Reused regexes, _iter_files, and _redact from mission-control release/scripts/scan_release.py and external denylist parsing (with cs: prefix and missing-file one-line notice) from mission-control scripts/export_release.py; checked hermes-agent redact*.py and pi dist (runtime agent redaction only, not release tree scanning) and existing trellis scanText/redactForFleet (TS runtime helpers, not stdlib Python release gate). Ruled out: git ls-files --ignored filtering from mission-control scan_release.py because dist/ is gitignored and would skip every staged file; bare 9+ digit telegram_id regex to avoid false positives on timestamps/sizes in bundled JS. Watch out: allowlist lines in scripts/release-scan-allow.txt require '<path-glob> <pattern-id> # <reason>' and reject blanket skips (* or all).
