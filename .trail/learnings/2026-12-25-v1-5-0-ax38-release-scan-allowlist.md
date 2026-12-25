---
title: "v1.5.0 ax38: release leak scan allowlist for installer tests and join.mjs"
author: agent
date: 2026-12-25
branch: sf/trellis-harness/t_30e66c0c
cost: { minutes: 10 }
id: l-ax38c0de
scope: repo
status: active
src: agent
touches:
  - scripts/release-scan-allow.txt
  - scripts/test_scan_release.py
---

Decided (`scripts/release-scan-allow.txt`, `scripts/test_scan_release.py`): added exact `private_ip` allowlist entries (18 values for `get/test-install.ps1` and `192.168.1.20` for `aux-*.tar/*mission/static/join.mjs`, each with a `#` reason) so `scan_release.py` passes on shipped files without opening whole files. Added `scripts/test_scan_release.py` to stage `packaging/get` and `auxiliary/packages/*/{src,static}`, run `--prune-dev-files`, tar into `aux-linux-amd64.tar`, and verify both that the real allowlist passes (exit 0) and that an unlisted private IP planted in `get/test-install.ps1` is still caught (exit 1).

Ruled out: blanket file-level skips in `scripts/release-scan-allow.txt` (would hide real leaks in `get/test-install.ps1` or `join.mjs`).

Watch out: `scripts/test_scan_release.py` stages `src` and `static` from `auxiliary/packages/*` and runs `--prune-dev-files` on the bundle before tarring, matching `release.sh`; any new example private IP added to a shipped file will fail `test_shipped_files_pass_release_scan` before reaching release.
