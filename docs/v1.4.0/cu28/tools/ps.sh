#!/bin/bash
# run PowerShell text from stdin on Ryzen over ssh (same as remote.sh ps_run)
enc=$(iconv -f utf-8 -t utf-16le | base64 -w0)
ssh -o BatchMode=yes -o ConnectTimeout=15 ryzen "powershell -NoProfile -NonInteractive -EncodedCommand $enc" 2>&1 </dev/null | tr -d '\r' | grep -v "CLIXML\|<Objs\|post-quantum\|store now\|may need to be upgraded"
