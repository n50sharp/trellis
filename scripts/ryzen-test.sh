#!/bin/bash
# ryzen-test.sh <git-dir-or-worktree> [package ...]
# Kheira v1.2.0 T7 (R209): this is the repo copy, the single source of truth; /home/ngom/trellis-demo/ryzen-test.sh is a
# 3-line wrapper that execs it. Pure parts (argument check, plan, the 'testrun' summary) are in ryzen_test_lib.py;
# test_load_sampler.ps1 samples the host once a second for the peak CPU / lowest free RAM. docs/test-runner.md.
# Cheng 5 Dec: heavy test runs go to Ryzen (normal priority), not the Linux box.
# Runs in Ryzen's WSL Ubuntu (Linux, same results as the Linux box; 24 cores). Packs the committed HEAD of the repo
# (git archive), copies it to Ryzen, unpacks into ~/kheira-ci/runs/<sha> inside WSL, pnpm install (shared store),
# then runs each package's tests one after another. Prints "ℹ pass/fail" per package; last line RYZEN_TEST_END rc=<n>.
# T10 (R209): Ryzen keeps ONE WARM TREE per branch, ~/kheira-ci/warm/<branch>/ with a .sent-commit file. When that commit is
# an ancestor of the commit under test only the changed files (git archive of the `git diff` names + a delete list) travel and
# are untarred over the warm tree; the whole tree is sent only when there is no warm tree or the branch diverged (rebase,
# force-push). pnpm install is skipped when auxiliary/pnpm-lock.yaml and auxiliary/vendor did not change. The warm tree is never removed
# at the end; before the tests it is compared with the commit (size of every tracked file, no extra file) and a difference
# makes the run send the whole tree again. A second run of the same branch at the same time gets a private folder (flock -n).
# T9 (R209 load cap): the whole remote command runs under `nice -n 10`; node --test runs 4 test files at once (a `node` wrapper,
# because node 26 refuses --test-concurrency in NODE_OPTIONS) and go vet / go test use -p 4; ONE RUN AT A TIME on Ryzen: the guard
# (ryzen_test_lib.py guard) holds ~/kheira-ci/.testrun.lock from before the unpack to after the teardown, a second caller waits
# and says so on the live log; and before it starts the guard waits (30 s steps, 5 min at most, then runs anyway) until the
# host is under 25 % CPU for two samples. The host sampler starts only when the run itself starts, so the waiting is not
# counted in peak_cpu; the testrun line gets waited_s when the run waited.
# Default packages: mission aux-node tools browser-ext pane fleet. "go" = core gofmt + vet (linux, windows) + tests.
# T11 (R209): "go-fast" = gofmt on the changed core files + go vet (linux). It becomes the full "go" step by itself when the
# change since main touches core/, scripts/go-tags.sh or other files go test reads (policy/, schema/ ...), when the change cannot be told (on main, no
# main), or when every package is asked. "go" is always the full step.
set -u
LIB=$(dirname "$(readlink -f "$0")")/ryzen_test_lib.py
# Cheng 5 Dec: copies to Ryzen cost CPU on this box; the whole run (pack, copy, wait) runs capped in heavy.slice
if ! grep -q heavy.slice /proc/self/cgroup && [ -z "${RT_CAPPED:-}" ] && systemd-run --user --scope -q --slice=heavy.slice true 2>/dev/null; then  # no user systemd (tests, ssh): run uncapped
  RT_CAPPED=1 exec systemd-run --user --scope -q --slice=heavy.slice -E RT_CAPPED=1 -- bash "$0" "$@"; fi
eval "$(python3 -I "$LIB" cap)"   # NODE_CAP, GO_CAP, NICE (T9)
ARGS=$(python3 -I "$LIB" args "$@") || exit 2; eval "$ARGS"   # sets W and PKGS (default package list lives in the library)
# T11: what changed since main (a failed or empty list means the full go step)
GOCH=/tmp/ryzen-gochanged-$$.txt; : > $GOCH; GONOTE=
case " $PKGS " in *" go-fast "*)
  BASE=$(git -C "$W" merge-base main HEAD 2>/dev/null) && git -C "$W" -c core.quotePath=false diff --no-renames --name-only "$BASE" HEAD > $GOCH 2>/dev/null || : > $GOCH
  PKGS=$(python3 -I "$LIB" go-pick $GOCH $PKGS 2>$GOCH.note) || exit 2; GONOTE=$(cat $GOCH.note); rm -f $GOCH.note
  [ -z "$GONOTE" ] || echo "$GONOTE";;
esac
GOFAST=$(python3 -I "$LIB" go-fast-script $GOCH); rm -f $GOCH
PKGS=$(python3 -I "$LIB" plan $PKGS | awk '$1=="pkg"{printf "%s ", $2}')   # the plan: prep, one step per package, teardown
SHA=$(git -C "$W" rev-parse --short=10 HEAD) || exit 2
RID=$SHA-$$   # one run id per call: two runs of the same commit (gate + builder) must not share folders or logs
# R209 meter: ST holds the host time of each step of this run (start, every package, end) for the 'testrun' line
ST=/tmp/ryzen-stamp-$RID.log; SAMP_OUT=/tmp/ryzen-sampler-$RID.txt; SAMP_PID=
printf '%(%H:%M:%S)T ===== start %s\n' -1 "$SHA" > $ST
TAR=/tmp/ryzen-ci-$RID.tar.gz
LIVE=/home/ngom/trellis-demo/ryzen-tests-live.log   # absolute: builders run with another HOME
LOG=/tmp/ryzen-test-$RID.log
HEADFULL=$(git -C "$W" rev-parse HEAD) || exit 2
WB=$(python3 -I "$LIB" warm-name "$(git -C "$W" rev-parse --abbrev-ref HEAD 2>/dev/null)")
# v1.5.0 renamed the source folder aux/ to auxiliary/ (Windows cannot check out "aux"); a branch cut before that still has aux/
AD=aux; git -C "$W" cat-file -e HEAD:auxiliary/package.json 2>/dev/null && AD=auxiliary
# its vendor/ (30 MB onnxruntime package) changes rarely: sent once per version, kept on Ryzen under vendor-cache/<tree id>
VH=$(git -C "$W" rev-parse --short=12 HEAD:$AD/vendor 2>/dev/null)
CH=/tmp/ryzen-changed-$RID.txt; DL=/tmp/ryzen-deleted-$RID.txt; IC=/tmp/ryzen-lockdiff-$RID.txt; META=/tmp/ryzen-meta-$RID
: > $CH; : > $DL; : > $IC
# --- the plan (R209 T10): which commit is the warm tree on Ryzen at, and what changed since?
[ -n "${RYZEN_USER:-}" ] || { [ -f /home/ngom/.config/kheira/local.env ] && . /home/ngom/.config/kheira/local.env; }   # private settings, not in the repo
: "${RYZEN_USER:?set RYZEN_USER to the WSL user name on Ryzen}"
SENT=$(ssh -o BatchMode=yes ryzen "wsl -e cat /home/$RYZEN_USER/kheira-ci/warm/$WB/.sent-commit" 2>/dev/null </dev/null | tr -d '\r\n ')
python3 -I "$LIB" valid-sha "$SENT" || SENT=
ANC=no
if [ -n "$SENT" ] && git -C "$W" merge-base --is-ancestor "$SENT" "$HEADFULL" 2>/dev/null; then
  gd() { git -C "$W" -c core.quotePath=false diff --no-renames --name-only "$@"; }   # --no-renames: the old name of a moved file is a deleted path
  { gd --diff-filter=ACMT "$SENT" "$HEADFULL" -- . ':!docs' ":!$AD/vendor" > $CH &&
    gd --diff-filter=D "$SENT" "$HEADFULL" -- . ':!docs' ":!$AD/vendor" > $DL &&
    gd "$SENT" "$HEADFULL" -- $AD/pnpm-lock.yaml $AD/vendor > $IC; } 2>/dev/null && ANC=yes || SENT=
fi
PLAN=$(python3 -I "$LIB" warm-plan "${SENT:--}" "$HEADFULL" $ANC $CH $DL); MODE=${PLAN%% *}
if [ "$MODE" = warm ]; then
  python3 -I "$LIB" install-needed $IC && INSTALL=1 || INSTALL=0   # lockfile or vendor changed: install again
  grep -q "^$AD/vendor" $IC && VCH=1 || VCH=0
else INSTALL=1; VCH=1; fi
send_tree() {   # $1 = warm|full|cold: packs and copies the whole tree (or only the changes) to Ryzen, stamps the kilobytes sent
  local m=$1 kb=0 sz
  rm -f $TAR
  if [ "$m" = warm ]; then
    rm -rf $META; mkdir -p $META; cp $DL $META/.warm-deleted
    git -C "$W" -c core.quotePath=false ls-tree -r -l HEAD | python3 -I "$LIB" manifest > $META/.warm-manifest
    local TT=/tmp/ryzen-ci-$RID.tar FILES
    if [ -s $CH ]; then mapfile -t FILES < $CH; git -C "$W" archive --format=tar HEAD -- "${FILES[@]}" > $TT || return 2; else tar -cf $TT -T /dev/null; fi
    tar -rf $TT -C $META .warm-deleted .warm-manifest && nice -n 19 gzip -1 < $TT > $TAR; rm -rf $TT $META
  else
    # the whole repo except docs/ (57 MB of pictures; tests do not read it); gzip -1: every byte sent costs CPU on this box (Cheng 5 Dec load spike)
    git -C "$W" archive --format=tar HEAD $(git -C "$W" ls-tree --name-only HEAD | grep -vx docs) | nice -n 19 tar --delete $AD/vendor 2>/dev/null | nice -n 19 gzip -1 > $TAR || return 2
  fi
  if [ -n "$VH" ] && { [ "$m" != warm ] || [ "$VCH" = 1 ]; } && ! ssh -o BatchMode=yes ryzen "wsl -e test -d /home/$RYZEN_USER/kheira-ci/vendor-cache/$VH" 2>/dev/null </dev/null; then
    git -C "$W" archive --format=tar HEAD $AD/vendor > /tmp/ryzen-vendor-$VH.tar && scp -q -o BatchMode=yes /tmp/ryzen-vendor-$VH.tar ryzen:D:/kheira-ci/vendor-$VH.tar 2>/dev/null
    sz=$(stat -c %s /tmp/ryzen-vendor-$VH.tar 2>/dev/null || echo 0); kb=$((kb + (sz + 1023) / 1024)); rm -f /tmp/ryzen-vendor-$VH.tar
  fi
  scp -q -o BatchMode=yes $TAR ryzen:D:/kheira-ci/$RID.tar.gz 2>/dev/null || return 2
  sz=$(stat -c %s $TAR); kb=$((kb + (sz + 1023) / 1024)); rm -f $TAR
  printf '%(%H:%M:%S)T [%s] === SENT %d %s\n' -1 "$SHA" $kb "$m" >> $ST
}
write_run_script() {   # $1 = warm|full|cold: the script that runs on Ryzen inside WSL
cat > /tmp/ryzen-run-$RID.sh <<EOF
export PATH=\$HOME/.local/node/bin:\$HOME/.local/go/bin:\$PATH
set -u
CAPBIN=\$HOME/kheira-ci/cap-bin-$RID   # T9: 'node --test' gets $NODE_CAP (node 26 refuses it in NODE_OPTIONS)
mkdir -p \$CAPBIN && cat > \$CAPBIN/node <<'SHIMEOF'
$(python3 -I "$LIB" node-shim /home/$RYZEN_USER/.local/node/bin/node)
SHIMEOF
chmod +x \$CAPBIN/node; export PATH=\$CAPBIN:\$PATH
MODE=$1
R=\$HOME/kheira-ci/runs/$RID
TARF=/mnt/d/kheira-ci/$RID.tar.gz
if [ \$MODE != cold ]; then   # one run at a time per warm tree
  R=\$HOME/kheira-ci/warm/$WB; mkdir -p \$HOME/kheira-ci/warm
  exec 9>\$HOME/kheira-ci/warm/$WB.lock
  if ! flock -n 9; then
    if [ \$MODE = warm ]; then rm -f \$TARF; echo "RESEND cold another run is using this branch's warm tree"; exit 4; fi
    MODE=cold; R=\$HOME/kheira-ci/runs/$RID; echo "WARM_BUSY private tree"
  fi
fi
if [ \$MODE = warm ]; then
  if [ "\$(cat \$R/.sent-commit 2>/dev/null)" != "$SENT" ]; then rm -f \$TARF; echo "RESEND full the warm tree is not at the commit it was planned from"; exit 4; fi
  tar -xzf \$TARF -C \$R && rm -f \$TARF
  (cd \$R && while IFS= read -r f; do [ -n "\$f" ] && rm -f -- "\$f"; done < .warm-deleted)
else
  rm -rf \$R && mkdir -p \$R && tar -xzf \$TARF -C \$R && rm -f \$TARF
fi
if [ \$MODE = warm ] && [ "$VCH" = 1 ]; then rm -rf \$R/$AD/vendor; fi
if [ -n "$VH" ] && { [ \$MODE != warm ] || [ "$VCH" = 1 ]; }; then
  VC=\$HOME/kheira-ci/vendor-cache/$VH
  if [ ! -d \$VC ] && [ -f /mnt/d/kheira-ci/vendor-$VH.tar ]; then rm -rf \$VC.tmp; mkdir -p \$VC.tmp && tar -xf /mnt/d/kheira-ci/vendor-$VH.tar -C \$VC.tmp && mv \$VC.tmp \$VC; rm -f /mnt/d/kheira-ci/vendor-$VH.tar; fi
  # the cache is kept by content: a copy sent before the rename lies under aux/ and serves auxiliary/ too, so take the one that is there
  [ -d \$VC ] && cp -r \$VC/*/vendor \$R/$AD/vendor || { echo "vendor copy missing on Ryzen"; echo INSTALL_FAILED; exit 3; }
fi
if [ \$MODE = warm ]; then   # the warm tree must equal a full unpack: size of every tracked file, and no file that git does not track
  (cd \$R && find . -name node_modules -prune -o \( -type f -o -type l \) ! -name .sent-commit ! -name .warm-manifest ! -name .warm-deleted -printf '%s\t%P\n' | LC_ALL=C sort > /tmp/warm-actual-$RID
    LC_ALL=C sort .warm-manifest > /tmp/warm-expected-$RID; rm -f .warm-manifest .warm-deleted)
  comm -3 /tmp/warm-expected-$RID /tmp/warm-actual-$RID > /tmp/warm-diff-$RID; ND=\$(wc -l < /tmp/warm-diff-$RID)
  echo "WARM_CHECK files=\$(wc -l < /tmp/warm-expected-$RID) differences=\$ND (git status --porcelain plus tar list: \$([ \$ND = 0 ] && echo empty || echo NOT empty))"
  if [ \$ND != 0 ]; then head -6 /tmp/warm-diff-$RID | sed 's/^/WARM_DIFF /'; rm -f \$R/.sent-commit; echo "RESEND full the warm tree differs from the commit in \$ND places"; exit 4; fi
  rm -f /tmp/warm-actual-$RID /tmp/warm-expected-$RID /tmp/warm-diff-$RID
fi
if [ \$MODE != warm ] || [ "$INSTALL" = 1 ] || [ ! -d \$R/$AD/node_modules ]; then
  (cd \$R/$AD && pnpm install --frozen-lockfile --reporter=silent >/tmp/install-$RID.log 2>&1) || { tail -20 /tmp/install-$RID.log; echo INSTALL_FAILED; exit 3; }
  echo "install: ran"
else echo "install: skipped ($AD/pnpm-lock.yaml and $AD/vendor unchanged)"; fi
if [ \$MODE != cold ]; then printf %s $HEADFULL > \$R/.sent-commit.tmp && mv -f \$R/.sent-commit.tmp \$R/.sent-commit; touch \$R; fi   # only now: the tree is whole and installed
for p in $PKGS; do
  echo "=== PKG \$p"
  if [ "\$p" = go ]; then   # core: gofmt, vet (linux + windows), tests; summary lines in the same form as node's
    (cd \$R/core && T="\$(bash ../scripts/go-tags.sh)" && f=0 &&
      { [ -z "\$(gofmt -l .)" ] || { echo "gofmt: \$(gofmt -l . | head -3)"; f=1; }; } &&
      { go vet $GO_CAP -tags "\$T" ./... >/tmp/gv1-$RID 2>&1 || { tail -3 /tmp/gv1-$RID; f=1; }; } &&
      { GOOS=windows go vet $GO_CAP -tags "\$T" ./... >/tmp/gv2-$RID 2>&1 || { tail -3 /tmp/gv2-$RID; f=1; }; } &&
      { go test -count=1 $GO_CAP -tags "\$T" ./internal/... ./cmd/... >/tmp/gt-$RID 2>&1 || { grep -E "^(FAIL|---|panic)" /tmp/gt-$RID | head -10 | sed "s/^/✖ /"; f=1; }; } ;
      n=\$(grep -c "^ok" /tmp/gt-$RID); echo "ℹ pass \$n"; echo "ℹ fail \$f")
    continue
  fi
  if [ "\$p" = go-fast ]; then   # T11: gofmt on the changed core files + go vet linux (ryzen_test_lib.py go-fast-script)
$GOFAST
    continue
  fi
  (cd \$R/$AD/packages/\$p && bash /mnt/d/kheira-ci/stallguard.sh ${RT_STALL:-420} pnpm test)   # a test silent for 7 min = hung: named, stopped, counted as a failure
done
echo "=== TEARDOWN"
rm -rf \$CAPBIN; find \$HOME/kheira-ci -maxdepth 1 -name 'cap-bin-*' -mmin +90 -exec rm -rf {} + 2>/dev/null
[ \$MODE = cold ] && rm -rf \$R   # a private tree goes; a warm tree stays (T10)
find \$HOME/kheira-ci/runs -mindepth 1 -maxdepth 1 -mmin +90 -exec rm -rf {} +   # others only when old (runs can overlap)
find \$HOME/kheira-ci/warm -mindepth 1 -maxdepth 1 -type d -mtime +14 -exec rm -rf {} + 2>/dev/null   # a branch not tested for two weeks
true
EOF
}
scp -q -o BatchMode=yes /home/ngom/trellis-demo/stallguard.sh ryzen:D:/kheira-ci/stallguard.sh 2>/dev/null
# the guard (lock + idle wait) runs on Ryzen from the library copy shipped with every run
LOCKF=/home/$RYZEN_USER/kheira-ci/.testrun.lock; SAMP_PIDF=/tmp/ryzen-samppid-$RID; rm -f $SAMP_PIDF
scp -q -o BatchMode=yes "$LIB" ryzen:D:/kheira-ci/ryzen_test_lib.py 2>/dev/null
# host sampler (1 s) on Ryzen for the length of this run only. T9: it starts when the guard prints '=== RUNNING' (after the
# lock and the idle wait), so another run's load is not counted as ours; stopped by a stop file below, MaxSeconds as net
start_sampler() {
  [ -e $SAMP_PIDF ] && return 0
  scp -q -o BatchMode=yes "$(dirname "$LIB")/test_load_sampler.ps1" ryzen:D:/kheira-ci/test_load_sampler.ps1 2>/dev/null &&
    { ssh -o BatchMode=yes ryzen "powershell -NoProfile -ExecutionPolicy Bypass -File D:\\kheira-ci\\test_load_sampler.ps1 -Id $RID" >/dev/null 2>&1 </dev/null & echo $! > $SAMP_PIDF; }
}
stop_sampler() {   # idempotent: stop file, wait for the sampler to leave, fetch its file, clean Ryzen up
  SAMP_PID=$(cat $SAMP_PIDF 2>/dev/null); rm -f $SAMP_PIDF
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
run_on_ryzen() {   # $1 = warm|full|cold: copy, then run the script on Ryzen; this try's output goes to $LOG
  send_tree $1 || { rm -f $CH $DL $IC; stop_sampler; echo "RYZEN_TEST_END rc=2 copy failed"; exit 2; }
  write_run_script $1
  scp -q -o BatchMode=yes /tmp/ryzen-run-$RID.sh ryzen:D:/kheira-ci/run-$RID.sh 2>/dev/null; rm -f /tmp/ryzen-run-$RID.sh
  ssh -o BatchMode=yes ryzen "wsl -e $NICE python3 -I /mnt/d/kheira-ci/ryzen_test_lib.py guard $LOCKF -- bash /mnt/d/kheira-ci/run-$RID.sh" 2>/dev/null </dev/null | tr -d '\r' |
    while IFS= read -r l; do   # host time of each package start / summary line, for the testrun line (does not change what is passed on)
      case $l in "=== PKG "*|"=== TEARDOWN"*|"=== WAITING"*|"=== RUNNING"*|"ℹ pass "*|"ℹ fail "*) printf '%(%H:%M:%S)T [%s] %s\n' -1 "$SHA" "$l" >> $ST;; esac
      case $l in "=== RUNNING"*) start_sampler;; esac
      printf '%s\n' "$l"
    done | tee $LOG | grep --line-buffered -E "^=== (PKG|WAITING|RUNNING)|^RYZEN_BUSY|^ℹ (pass|fail)|^✖ |INSTALL_FAILED|^RESEND|^WARM_|^install:" | sed -u "s/^/[$SHA] /" >> $LIVE
}
# live view for Cheng: every run streams into one log that the herdr pane "ryzen-tests" (session trellis-e2e) follows
echo "===== $(date +%H:%M:%S) Ryzen test run $SHA ($(basename "$(cd "$W" && pwd)")): $PKGS" >> $LIVE
echo "[$SHA] copy plan: $PLAN (warm tree $WB)" >> $LIVE
[ -z "$GONOTE" ] || echo "[$SHA] $GONOTE" >> $LIVE
run_on_ryzen $MODE
# the warm tree could not be used (another run holds it, it is not at the planned commit, or it differs from the commit):
# once more, sending the whole tree
if grep -q '^RESEND ' $LOG; then
  read -r _ MODE WHY < <(grep -m1 '^RESEND ' $LOG)
  echo "[$SHA] warm tree not used ($WHY): sending the whole tree ($MODE)" | tee -a $LIVE
  SENT=; INSTALL=1; VCH=1; mv -f $LOG $LOG.try1; run_on_ryzen $MODE
fi
rm -f $CH $DL $IC
grep -E '^(WARM_|install:)' $LOG   # the copy and install facts of this run, printed (the warm tree's own check shows 'differences=0')
ssh -o BatchMode=yes ryzen "del D:\\kheira-ci\\run-$RID.sh" >/dev/null 2>&1 </dev/null
stop_sampler
grep -q '^RYZEN_BUSY' $LOG && { tail -3 $LOG; testrun_line 5; echo "RYZEN_TEST_END rc=5 Ryzen busy sha=$SHA"; exit 5; }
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
