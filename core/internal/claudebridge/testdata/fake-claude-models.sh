#!/bin/bash
# Fake `claude` for the model list tests: answers one control_request "initialize" with the recorded answer of Claude
# Code 2.1.351 (initialize-models.jsonl next to it, the account taken out) and then stays running until it is killed,
# like the real one. Records its pid, argv, env and stdin next to itself. Files in its dir steer it: fail (print a
# line to stderr and exit 1), refuse (answer the request with an error), silent (never answer).
dir=$(dirname "$0")
echo $$ >> "$dir/pids"
printf '%s\n' "$@" > "$dir/argv"
env > "$dir/env"
if [ -f "$dir/fail" ]; then echo "claude is broken here" >&2; exit 1; fi
while IFS= read -r line; do
  printf '%s\n' "$line" >> "$dir/stdin"
  case $line in *'"control_request"'*'"initialize"'*) ;; *) continue ;; esac
  [ -f "$dir/silent" ] && continue
  id=$(sed 's/.*"request_id":"\([^"]*\)".*/\1/' <<<"$line")
  echo '{"type":"system","subtype":"status"}'
  if [ -f "$dir/refuse" ]; then
    echo '{"type":"control_response","response":{"subtype":"error","request_id":"'"$id"'","error":"not now"}}'
  else
    sed "s/REQUEST_ID/$id/" "$dir/initialize-models.jsonl"
  fi
done
while :; do sleep 0.05; done
