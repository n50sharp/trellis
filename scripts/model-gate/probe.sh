#!/bin/bash
# Runs probe.mjs on the node, read-only, with the node's own node.exe over ssh. The probe travels on stdin; nothing is copied there.
# Env: REGRESS_SSH_HOST (default ryzen), REGRESS_SSH_KEY, REGRESS_NODE_EXE (the standard install path).
D=$(dirname "$(readlink -f "$0")")
exec ssh -o BatchMode=yes -o ConnectTimeout=15 -o IdentitiesOnly=yes -i "${REGRESS_SSH_KEY:-$HOME/.ssh/id_ed25519_ryzen}" "${REGRESS_SSH_HOST:-ryzen}" \
  "\"${REGRESS_NODE_EXE:-C:\\Program Files\\Trellis\\bin\\node.exe}\" --no-warnings --input-type=module - $*" < "$D/probe.mjs"
