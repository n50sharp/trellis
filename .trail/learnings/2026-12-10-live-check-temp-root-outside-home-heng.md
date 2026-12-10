---
title: Live check temp root outside HOME and host masking
author: Heng
date: 2026-12-10
branch: sf/trellis-harness/t_d96bbd2d
id: l-69a1c792
scope: repo
status: active
src: agent
touches:
  - scripts/live_check.py
  - scripts/scan_release.py
---

Decided: in scripts/live_check.py, temp_root_outside_home() checks tempfile.gettempdir() against $HOME via _is_under_dir() (both abspath and realpath) and falls back to /tmp when TMPDIR sits inside $HOME; scan_temp_runtime() copies runtime_dir into a scratch trellis-scan-* dir and calls mask_tree() with collect_host_mask_values(temp_base) (temp base paths, socket.gethostname(), and tailscale_host_values() from tailscale status --json Self.DNSName with/without trailing dot and Self.HostName, ignoring errors when tailscale is absent) replacing them longest-first with <LIVE_CHECK_HOST> before invoking scripts/scan_release.py. Ruled out: weakening scan_release.py regexes or skipping the runtime scan, and modifying the shipped bundle or live runtime_dir in place. Watch out: in test_live_check.py, TMPDIR on the build host may itself live under $HOME, and on 0-profile runs trellisd doctor can pass before aux-node flushes stdout unless gated by a ready marker in TRELLIS_AUX_STATE; also sort host/DNS mask patterns longest-first (with re.IGNORECASE for hostnames) so short hostname prefixes do not partially mask *.ts.net strings and leave tailnet_host hits.
