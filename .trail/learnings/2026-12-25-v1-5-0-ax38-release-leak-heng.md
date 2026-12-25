---
title: "v1.5.0 ax38: release leak scan allowlist for installer tests and join.mjs"
author: Heng
date: 2026-12-25
branch: sf/trellis-harness/t_30e66c0c
id: l-7dadec73
scope: repo
status: active
replaces: l-4ea484
src: agent
touches:
  - scripts/test_scan_release.py
  - scripts/release-scan-allow.txt
---

Decided (scripts/release-scan-allow.txt, scripts/test_scan_release.py): added exact private_ip allowlist entries (18 values for get/test-install.ps1 and 192.168.1.20 for aux-*.tar/*mission/static/join.mjs, each with a # reason) so scan_release.py passes on shipped files without opening whole files. Added two tests (test_shipped_files_pass_release_scan and test_unlisted_private_ip_in_test_install_is_caught) to the existing 17 tests in scripts/test_scan_release.py to stage packaging/get and auxiliary/packages/*/{src,static}, run --prune-dev-files, tar into aux-linux-amd64.tar, and verify both that the real allowlist passes (exit 0) and that an unlisted private IP planted in get/test-install.ps1 is still caught (exit 1). Ruled out: blanket file-level skips in scripts/release-scan-allow.txt. Watch out: scripts/test_scan_release.py stages src and static from auxiliary/packages/* and runs --prune-dev-files on the bundle before tarring, matching release.sh; any new example private IP added to a shipped file will fail test_shipped_files_pass_release_scan before reaching release.
