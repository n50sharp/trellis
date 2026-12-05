#!/bin/bash
# D108b (Kheira v1.0.7): the part that runs inside Ryzen's WSL Ubuntu. Started by run-on-ryzen.sh; never run on the Linux box.
#   remote-run.sh <sha> <minutes>
# Unpacks the God's Eye View copy and Kheira's aux/ + this bench from /mnt/d/kheira-ci/, installs both, serves the app on a fixed local
# port, runs the exploring pass, prints progress lines "[hh:mm:ss] ..." and the result between EXPLORE_RESULT_BEGIN / EXPLORE_RESULT_END.
set -u
SHA=${1:?sha}; MIN=${2:-15}
PORT=42003
export PATH=$HOME/.local/node/bin:$PATH
R=$HOME/kheira-ci/explore/$SHA
say() { echo "[$(date +%H:%M:%S)] $*"; }
rm -rf "$R" && mkdir -p "$R/gev" "$R/repo" || exit 3
tar -xf /mnt/d/kheira-ci/gev-$SHA.tar -C "$R/gev" && tar -xf /mnt/d/kheira-ci/explore-$SHA.tar -C "$R/repo" || { echo "UNPACK_FAILED"; exit 3; }
rm -f /mnt/d/kheira-ci/gev-$SHA.tar /mnt/d/kheira-ci/explore-$SHA.tar
say "=== unpacked: God's Eye View copy + Kheira $SHA"
say "installing the app (npm ci)"
(cd "$R/gev" && npm ci --no-audit --no-fund --loglevel=error >"$R/gev-install.log" 2>&1) || { tail -15 "$R/gev-install.log"; echo "INSTALL_FAILED gev"; exit 3; }
say "installing Kheira (pnpm install)"
(cd "$R/repo/aux" && pnpm install --frozen-lockfile --reporter=silent >"$R/aux-install.log" 2>&1) || { tail -15 "$R/aux-install.log"; echo "INSTALL_FAILED aux"; exit 3; }
say "serving the app on 127.0.0.1:$PORT"
(cd "$R/gev" && exec node_modules/.bin/vite --host 127.0.0.1 --port $PORT --strictPort >"$R/server.log" 2>&1) &
SERVER=$!
trap 'kill $SERVER 2>/dev/null; pkill -P $SERVER 2>/dev/null' EXIT
up=0
for i in $(seq 1 90); do
  curl -fsS -o /dev/null "http://127.0.0.1:$PORT/" 2>/dev/null && { up=1; break; }
  kill -0 $SERVER 2>/dev/null || break
  sleep 2
done
[ $up = 1 ] || { tail -15 "$R/server.log"; echo "SERVER_FAILED"; exit 3; }
say "the app answers; starting the exploring pass for $MIN min"
OUT=$R/out
node "$R/repo/bench/explore-score/run-explore.mjs" --url "http://127.0.0.1:$PORT/" --minutes "$MIN" --out "$OUT" --commit "$SHA" 2>&1
rc=$?
if [ -f "$OUT/result.json" ]; then echo EXPLORE_RESULT_BEGIN; cat "$OUT/result.json"; echo EXPLORE_RESULT_END; fi
ls -dt "$HOME"/kheira-ci/explore/* | tail -n +4 | xargs -r rm -rf
exit $rc
