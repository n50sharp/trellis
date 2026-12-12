---
title: Ryzen test runner keeps a warm tree per branch
author: Heng
date: 2026-12-12
branch: sf/trellis-harness/t_73cfd681
cost: { minutes: 11, tokens: 141951 }
id: l-1ac9d794
scope: repo
status: active
src: agent
touches:
  - scripts/ryzen-test.sh
  - scripts/ryzen_test_lib.py
  - scripts/test_ryzen_test_lib.py
  - aux/pnpm-lock.yaml
  - docs/test-runner.md
---

Decided: scripts/ryzen-test.sh keeps ~/kheira-ci/warm/<branch>/ on Ryzen with a .sent-commit file. If that commit is an ancestor of HEAD (git merge-base --is-ancestor) only 'git diff --no-renames --name-only' files (git archive) plus a delete list and a size manifest travel as one tar over scp and are untarred over the warm tree; ryzen_test_lib.warm_plan / install_needed / warm_name / manifest hold the pure rules (full copy when no warm tree, not an ancestor, diff unknown, or over MAX_DELTA_FILES=3000). pnpm install is skipped unless aux/pnpm-lock.yaml or aux/vendor changed. Before the tests the warm tree is compared with the commit (every tracked file's size via comm -3, no extra file outside node_modules) and printed as WARM_CHECK differences=0; a difference deletes .sent-commit and the run sends the whole tree again (script exits 4 with a RESEND line, the sender retries once). .sent-commit is written only after unpack + check + install succeed. The testrun line gained sent_kb and mode (full|warm|cold). Measured on Ryzen, skills package: full 18 s overhead / 9618 kB, warm 10 s and 9 s / 50 kB. Ruled out: ssh stdin pipe for the tar (Windows OpenSSH shell may mangle binary stdin, kept scp); rm -rf of the warm tree at the end (it is the point); a git checkout on Ryzen (no objects there). Watch out: two runs of one branch at once - the second takes flock -n, fails, and gets a private cold folder removed at teardown (same as before T10); --no-renames is needed so a moved file's old path is deleted; if tests ever write files into tracked folders the check will force a full copy every run - look at WARM_DIFF lines in the live log. /home/ngom/trellis-demo/ryzen-test.sh is still the old 73-line script, not the wrapper; docs/test-runner.md (not owned here) does not describe the warm tree yet.
