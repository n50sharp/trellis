---
title: "explore-score sends the app copy once, gzipped, without graft/"
author: Heng
date: 2026-12-05
branch: main
id: l-84960e6d
scope: repo
status: active
src: agent
touches:
  - bench/explore-score/remote-run.sh
---

Decided: bench/explore-score/run-on-ryzen.sh keys the God's Eye View copy by GSHA (git HEAD + status + diff of the app checkout), leaves out graft/ (a 207 MB code index the app does not run), gzips both packs and skips sending the app when Ryzen already has gev-cache/<GSHA>.tar.gz; remote-run.sh reads GSHA (written as line 2 of the copied script) and keeps the last 3. Why: 350 MB per run over VirtualBox+Tailscale drove the Linux box's load to 27 (Cheng 5 Dec). Watch out: ssh to Ryzen lands in Windows cmd, so never put single-quoted bash in ssh commands; do the work inside the WSL script.
