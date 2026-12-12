#!/bin/bash
# ryzen-test.sh <git-dir-or-worktree> [package ...]
# Kheira v1.2.0 T7 (R209): this is the repo copy, the single source of truth; /home/ngom/trellis-demo/ryzen-test.sh is a
# 3-line wrapper that execs it. Pure parts (argument check, plan, the 'testrun' summary) are in ryzen_test_lib.py;
# test_load_sampler.ps1 samples the host once a second for the peak CPU / lowest free RAM. docs/test-runner.md.
# Cheng 5 Dec: heavy test runs go to Ryzen (normal priority), not the Linux box.
# Runs in Ryzen's WSL Ubuntu (Linux, same results as the Linux box; 24 cores). Packs the committed HEAD of aux/
# (git archive), copies it to Ryzen, unpacks into ~/kheira-ci/runs/<sha> inside WSL, pnpm install (shared store),
# then runs each package's tests one after another. Prints "ℹ pass/fail" per package; last line RYZEN_TEST_END rc=<n>.
# Default packages: mission aux-node tools browser-ext pane fleet. "go" = core gofmt + vet (linux, windows) + tests.
set -u
LIB=$(dirname "$(readlink -f "$0")")/ryzen_test_lib.py
# Cheng 5 Dec: copies to Ryzen cost CPU on this box; the whole run (pack, copy, wait) runs capped in heavy.slice
if ! grep -q heavy.slice /proc/self/cgroup && [ -z "${RT_CAPPED:-}" ] && systemd-run --user --scope -q --slice=heavy.slice true 2>/dev/null; then  # no user systemd (tests, ssh): run uncapped
  RT_CAPPED=1 exec systemd-run --user --scope -q --slice=heavy.slice -E RT_CAPPED=1 -- bash "$0" "$@"; fi
ARGS=$(python3 -I "$LIB" args "$@") || exit 2; eval "$ARGS"   # sets W and PKGS (default package list lives in the library)
PKGS=$(python3 -I "$LIB" plan $PKGS | awk '$1=="pkg"{printf "%s ", $2}')   # the plan: prep, one step per package, teardown
SHA=$(git -C "$W" rev-parse --short=10 HEAD) || exit 2
RID=$SHA-$$   # one run id per call: two runs of the same commit (gate + builder) must not share folders or logs
# R209 meter: ST holds the host time of each step of this run (start, every package, end) for the 'testrun' line
ST=/tmp/ryzen-stamp-$RID.log; SAMP_OUT=/tmp/ryzen-sampler-$RID.txt; SAMP_PID=
printf '%(%H:%M:%S)T ===== start %s\n' -1 "$SHA" > $ST
TAR=/tmp/ryzen-ci-$RID.tar.gz
# the whole repo except docs/ (57 MB of pictures; tests do not read it)
# gzip -1: every byte sent costs CPU on this box (VirtualBox network + Tailscale); 54 MB -> about a quarter (Cheng 5 Dec load spike)
# aux/vendor (30 MB onnxruntime package) changes rarely: sent once per version, kept on Ryzen under vendor-cache/<tree id>
VH=$(git -C "$W" rev-parse --short=12 HEAD:aux/vendor 2>/dev/null)
git -C "$W" archive --format=tar HEAD $(git -C "$W" ls-tree --name-only HEAD | grep -vx docs) | nice -n 19 tar --delete aux/vendor 2>/dev/null | nice -n 19 gzip -1 > $TAR || exit 2
if [ -n "$VH" ] && ! ssh -o BatchMode=yes ryzen "wsl -e test -d /home/ngomc/kheira-ci/vendor-cache/$VH" 2>/dev/null; then
  git -C "$W" archive --format=tar HEAD aux/vendor > /tmp/ryzen-vendor-$VH.tar && scp -q -o BatchMode=yes /tmp/ryzen-vendor-$VH.tar ryzen:D:/kheira-ci/vendor-$VH.tar 2>/dev/null
  rm -f /tmp/ryzen-vendor-$VH.tar
fi
scp -q -o BatchMode=yes $TAR ryzen:D:/kheira-ci/$RID.tar.gz 2>/dev/null || { echo "RYZEN_TEST_END rc=2 copy failed"; exit 2; }
rm -f $TAR
LOG=/tmp/ryzen-test-$RID.log
cat > /tmp/ryzen-run-$RID.sh <<EOF
export PATH=\$HOME/.local/node/bin:\$HOME/.local/go/bin:\$PATH
set -u
R=\$HOME/kheira-ci/runs/$RID
rm -rf \$R && mkdir -p \$R && tar -xzf /mnt/d/kheira-ci/$RID.tar.gz -C \$R && rm -f /mnt/d/kheira-ci/$RID.tar.gz
if [ -n "$VH" ]; then
  VC=\$HOME/kheira-ci/vendor-cache/$VH
  if [ ! -d \$VC ] && [ -f /mnt/d/kheira-ci/vendor-$VH.tar ]; then rm -rf \$VC.tmp; mkdir -p \$VC.tmp && tar -xf /mnt/d/kheira-ci/vendor-$VH.tar -C \$VC.tmp && mv \$VC.tmp \$VC; rm -f /mnt/d/kheira-ci/vendor-$VH.tar; fi
  [ -d \$VC ] && cp -r \$VC/aux/vendor \$R/aux/vendor || { echo "vendor copy missing on Ryzen"; echo INSTALL_FAILED; exit 3; }
fi
cd \$R/aux && pnpm install --frozen-lockfile --reporter=silent >/tmp/install-$RID.log 2>&1 || { tail -20 /tmp/install-$RID.log; echo INSTALL_FAILED; exit 3; }
for p in $PKGS; do
  echo "=== PKG \$p"
  if [ "\$p" = go ]; then   # core: gofmt, vet (linux + windows), tests; summary lines in the same form as node's
    (cd \$R/core && T="\$(bash ../scripts/go-tags.sh)" && f=0 &&
      { [ -z "\$(gofmt -l .)" ] || { echo "gofmt: \$(gofmt -l . | head -3)"; f=1; }; } &&
      { go vet -tags "\$T" ./... >/tmp/gv1-$RID 2>&1 || { tail -3 /tmp/gv1-$RID; f=1; }; } &&
      { GOOS=windows go vet -tags "\$T" ./... >/tmp/gv2-$RID 2>&1 || { tail -3 /tmp/gv2-$RID; f=1; }; } &&
      { go test -count=1 -tags "\$T" ./internal/... ./cmd/... >/tmp/gt-$RID 2>&1 || { grep -E "^(FAIL|---|panic)" /tmp/gt-$RID | head -10 | sed "s/^/✖ /"; f=1; }; } ;
      n=\$(grep -c "^ok" /tmp/gt-$RID); echo "ℹ pass \$n"; echo "ℹ fail \$f")
    continue
  fi
  (cd \$R/aux/packages/\$p && bash /mnt/d/kheira-ci/stallguard.sh ${RT_STALL:-420} pnpm test)   # a test silent for 7 min = hung: named, stopped, counted as a failure
done
echo "=== TEARDOWN"
rm -rf \$R; find \$HOME/kheira-ci/runs -mindepth 1 -maxdepth 1 -mmin +90 -exec rm -rf {} +   # own run gone; others only when old (runs can overlap)
EOF
scp -q -o BatchMode=yes /tmp/ryzen-run-$RID.sh ryzen:D:/kheira-ci/run-$RID.sh 2>/dev/null; rm -f /tmp/ryzen-run-$RID.sh
scp -q -o BatchMode=yes /home/ngom/trellis-demo/stallguard.sh ryzen:D:/kheira-ci/stallguard.sh 2>/dev/null
# host sampler (1 s) on Ryzen for the length of this run only: started here, stopped by a stop file below, MaxSeconds as net
scp -q -o BatchMode=yes "$(dirname "$LIB")/test_load_sampler.ps1" ryzen:D:/kheira-ci/test_load_sampler.ps1 2>/dev/null &&
  { ssh -o BatchMode=yes ryzen "powershell -NoProfile -ExecutionPolicy Bypass -File D:\\kheira-ci\\test_load_sampler.ps1 -Id $RID" >/dev/null 2>&1 </dev/null & SAMP_PID=$!; }
stop_sampler() {   # idempotent: stop file, wait for the sampler to leave, fetch its file, clean Ryzen up
  [ -n "$SAMP_PID" ] || return 0
  ssh -o BatchMode=yes ryzen "wsl -e touch /mnt/d/kheira-ci/sampler-$RID.stop" >/dev/null 2>&1 </dev/null
  for _ in 1 2 3 4 5 6 7 8 9 10; do kill -0 $SAMP_PID 2>/dev/null || break; sleep 1; done
  kill $SAMP_PID 2>/dev/null; SAMP_PID=
  scp -q -o BatchMode=yes ryzen:D:/kheira-ci/sampler-$RID.txt $SAMP_OUT 2>/dev/null
  ssh -o BatchMode=yes ryzen "del D:\\kheira-ci\\sampler-$RID.txt D:\\kheira-ci\\sampler-$RID.stop" >/dev/null 2>&1 </dev/null
}
testrun_line() {   # $1 = rc. Stamps the end, asks the library for the ONE testrun line, adds it to the live log and prints it
  printf '%(%H:%M:%S)T ===== %s done: rc=%s\n' -1 "$SHA" "$1" >> $ST
  TR=$(python3 -I "$LIB" testrun "$SHA" $ST $SAMP_OUT)
  echo "[$SHA] $TR" >> $LIVE; echo "$TR"
  rm -f $ST $SAMP_OUT
}
# live view for Cheng: every run streams into one log that the herdr pane "ryzen-tests" (session trellis-e2e) follows
LIVE=/home/ngom/trellis-demo/ryzen-tests-live.log   # absolute: builders run with another HOME
echo "===== $(date +%H:%M:%S) Ryzen test run $SHA ($(basename "$(cd "$W" && pwd)")): $PKGS" >> $LIVE
ssh -o BatchMode=yes ryzen "wsl -e bash /mnt/d/kheira-ci/run-$RID.sh" 2>/dev/null | tr -d '\r' |
  while IFS= read -r l; do   # host time of each package start / summary line, for the testrun line (does not change what is passed on)
    case $l in "=== PKG "*|"=== TEARDOWN"*|"ℹ pass "*|"ℹ fail "*) printf '%(%H:%M:%S)T [%s] %s\n' -1 "$SHA" "$l" >> $ST;; esac
    printf '%s\n' "$l"
  done | tee $LOG | grep --line-buffered -E "^=== PKG|^ℹ (pass|fail)|^✖ |INSTALL_FAILED" | sed -u "s/^/[$SHA] /" >> $LIVE
ssh -o BatchMode=yes ryzen "del D:\\kheira-ci\\run-$RID.sh" >/dev/null 2>&1
stop_sampler
grep -q INSTALL_FAILED $LOG && { tail -22 $LOG; testrun_line 3; echo "RYZEN_TEST_END rc=3 install failed sha=$SHA"; exit 3; }
rc=0
for p in $PKGS; do
  out=$(awk -v p="$p" '/^=== PKG /{on=($3==p); next} on' $LOG)
  r=$(echo "$out" | grep -E "^ℹ (pass|fail)" | tr '\n' ' ')
  f=$(echo "$out" | grep -E "^ℹ fail" | awk '{s+=$3} END{print s+0}')
  echo "$p: $r"
  [ -z "$r" ] && { echo "$p: no test summary (see $LOG)"; rc=1; }
  [ "${f:-0}" != 0 ] && { echo "$out" | grep -A3 "^✖ " | grep -vE "^--$" | head -12; rc=1; }
done
testrun_line $rc
echo "RYZEN_TEST_END rc=$rc sha=$SHA log=$LOG"; echo "===== $(date +%H:%M:%S) $SHA done: rc=$rc" >> $LIVE
exit $rc
