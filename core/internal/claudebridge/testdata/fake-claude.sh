#!/bin/bash
# Fake `claude` for the claudebridge tests. Records what the bridge gave it (argv, env, stdin frames, the system
# prompt and settings files) next to itself, acknowledges each replayed frame (shouldQuery:false) like native
# does, then prints the recorded answer. Files in its dir steer it: ack (a different acknowledgment line),
# hold (stay running with a child process until the file is removed), answer (the stream-json lines to print),
# linger (stay running after the answer until the file is removed).
dir=$(dirname "$0")
echo $$ >> "$dir/spawns"
printf '%s\n' "$@" > "$dir/argv"
env > "$dir/env"
while [ $# -gt 0 ]; do
  case $1 in
    --system-prompt-file) cp "$2" "$dir/system" ;;
    --settings) cp "$2" "$dir/settings" ;;
  esac
  shift
done
while IFS= read -r line; do
  printf '%s\n' "$line" >> "$dir/stdin"
  case $line in
    *'"shouldQuery":false'*)
      echo '{"type":"system","subtype":"init"}'
      sleep 0.2
      # A bridge that sends the next frame without waiting for the acknowledgment has written it by now.
      if read -t 0; then echo early >> "$dir/early"; fi
      if [ -f "$dir/ack" ]; then cat "$dir/ack"; else echo '{"type":"result","subtype":"success","num_turns":0,"is_error":false}'; fi
      ;;
  esac
done
if [ -f "$dir/hold" ]; then
  sleep 30 &
  echo $! > "$dir/child"
  while [ -f "$dir/hold" ]; do sleep 0.05; done
  kill $! 2>/dev/null
fi
cat "$dir/answer" 2>/dev/null
while [ -f "$dir/linger" ]; do sleep 0.05; done
