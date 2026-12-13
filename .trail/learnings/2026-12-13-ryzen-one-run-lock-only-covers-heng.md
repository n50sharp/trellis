---
title: Ryzen one-run lock only covers runs that use the new script
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_ce06e03b
cost: { minutes: 6, tokens: 64965 }
id: l-95dcc27e
scope: repo
status: active
src: agent
touches:
  - scripts/ryzen-test.sh
---

Decided: judge the T9 load cap (scripts/ryzen-test.sh, ryzen_test_lib.py guard) only when every caller runs this version. Seen 13 Dec on the accept run of d65b6b06: idle_wait gave up at 606 s (77-80% CPU) and ran anyway, and two aux-node runs from other checkouts overlapped it, so its peak_cpu=100 says nothing about the cap. Watch out: ~/trellis-demo/ryzen-test.sh was still the old 73-line copy that day, and older branches carry old scripts; neither takes ~/kheira-ci/.testrun.lock. Replacing that file with an exec of the merged scripts/ryzen-test.sh is outside this card.
