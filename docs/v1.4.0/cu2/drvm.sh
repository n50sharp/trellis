#!/bin/bash
# Linux side: copy the scripts to Ryzen's scratch folder and run one session-1 script; the log comes back to stdout.
# usage: drvm.sh <script> <logname> [args...]
cd "$(dirname "$0")"
scp -q s2-*.ps1 drv.ps1 ryzen:cu2-scratch/ 2>/dev/null
S=$1; LOGN=$2; shift 2
ssh ryzen "powershell -NoProfile -ExecutionPolicy Bypass -File cu2-scratch\\drv.ps1 -Script $S -LogName $LOGN -ScriptArgs \"$*\" -TimeoutS 600" 2>/dev/null
