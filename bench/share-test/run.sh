#!/bin/bash
# R134 SHARE-4 / SHARE-5 (Kheira v1.0.8, docs/design/2026-12-06-r134-use-source-code.md section 6.2): the sharing test bench SH1-SH11,
# one Kheira on Ryzen and one on effibit01. Run by the ORCHESTRATOR against the live machines (owner permission, Cheng 6 Dec):
#   bash bench/share-test/run.sh [--dry-run] [--only SH1,SH7] [--overlord ryzen|effibit01] [--save]
#                                [--ryzen URL] [--effibit01 URL] [--wait-min N] [--every-s N] [--quiet-s N] [--explore-min N]
# --dry-run prints every route each case would call and which page it goes to, and touches nothing (no network).
# Real learned skills, copied under new names (live-skills.mjs), and bad copies of them (fixtures.mjs): never a real key.
# Needs ssh to both machines and no bench build: no test hook route exists or is needed (SHARE-5). A case that cannot find what it
# needs on the machines is reported as skipped with the reason, not passed.
# Last line, always: SHARE_TEST pass=N/M ...   Exit: 0 release rule met (or dry run), 1 not met, 2 could not run.
set -u
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
DRY=0; for a in "$@"; do [ "$a" = "--dry-run" ] && DRY=1; done
command -v node >/dev/null 2>&1 || { echo "SHARE_TEST pass=0/0 failed: node is not installed here"; exit 2; }
if [ $DRY = 0 ]; then
  # same cap as the explore score: a live run is capped in heavy.slice (no user systemd, e.g. ssh or tests: run uncapped)
  if ! grep -q heavy.slice /proc/self/cgroup && [ -z "${RT_CAPPED:-}" ] && systemd-run --user --scope -q --slice=heavy.slice true 2>/dev/null; then
    RT_CAPPED=1 exec systemd-run --user --scope -q --slice=heavy.slice -E RT_CAPPED=1 -- bash "$0" "$@"; fi
  # a factory worktree that stays silent for 15 min is called stalled: one heartbeat line every 2 min
  if [ -d .sf ]; then
    ( while sleep 120; do echo "[share-test heartbeat $(date +%H:%M): share run still going]" >> .sf/stderr.log; done ) &
    HB=$!; trap 'kill $HB 2>/dev/null' EXIT
  fi
  # one run at a time: two runs would meet each other's skills
  exec 9>/tmp/share-test.lock
  flock -n 9 || { echo "another share test is going; waiting for it to finish"; flock 9; }
fi
node "$HERE/run.mjs" "$@"
