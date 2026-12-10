---
title: "Release leak scan: prune test code from the aux bundle, allow docs examples by exact value"
author: Heng
date: 2026-12-10
branch: sf/trellis-harness/t_ba260f21
cost: { minutes: 11, tokens: 123160 }
id: l-96084d1b
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/learn/app_name.ts
  - scripts/test_scan_release.py
  - scripts/release-scan-allow.txt
  - scripts/release.sh
  - scripts/scan_release.py
---

Decided (V1b, v1.1.0): scripts/scan_release.py got --prune-dev-files, called from scripts/release.sh right before the aux manifest is written (after the @trellis link-to-copy pass and the type strip), so one step covers both the packages/* copy loop and node_modules/@trellis copies (also nested packages/*/node_modules/@trellis). It drops *.test.(ts|mts|cts|js|mjs|cjs), src/test-harness.(ts|js) and src/fixtures.(ts|js) only in OUR packages (_our_package_path: packages/<name>/ or the last node_modules/@trellis/<name>/), every node_modules/.ignored dir, and pnpm's node_modules/.modules.yaml + .pnpm-workspace-state*.json (they hold the build box's /home/<owner> path: a real leak the card had not listed). grep showed no runtime file imports test-harness.ts or fixtures.ts. Third-party test-looking files are kept. Allowlist lines may now carry a third field, the exact matched value (load_allowlist returns (glob, id, value)); rules on our own code must use it (test_real_allowlist_parses_and_our_code_rules_name_an_exact_value) so a planted real tailnet host in the same file is still caught. wallet_btc skips pure-hex matches of md5/sha1/sha256 length (_is_hash_digest): manifest sha256, tsbuildinfo hashes, git ids in CHANGELOGs; a real bech32 address is never all hex (witness letter q/p after bc1). Idea taken from Hermes agent/redact.py _HASH_ALGO_NAMES (an algorithm:digest label is never a secret). The owner's host in aux/packages/mission/src/learn/app_name.ts comments became my-box.example-tailnet.ts.net, which itself matches tailnet_host, so it is allow-listed by exact value. Check on the old v1.0.20 bundle (~/trellis-demo/bundle-check/new): 206 hits -> prune removed 953 files -> 6 (old app_name host) -> 0 with the fixed app_name; 76 hits without the allowlist, all docs examples. Ruled out: a placeholder exemption inside the tailnet regex (too broad); pruning third-party *.test.js (not ours, could break a package). Watch out: app_name.test.ts still has the owner host in its strings (not shipped now, not owned by this card); fnmatch '*' crosses '/', so globs like aux-*.tar/*pane/... match both packages/pane and node_modules/@trellis/pane; pytest is not in the host python, so the accept command needs a python with pytest.
