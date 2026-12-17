---
title: K48 inner pane uses the numeric OSIRIS address
author: Heng
date: 2026-12-17
branch: sf/trellis-harness/t_6c3e4755
cost: { minutes: 5, tokens: 118974 }
id: l-81bec4b6
scope: repo
status: active
src: agent
touches:
  - scripts/regress-page-chat/inner_pane.py
  - scripts/regress-page-chat/test_inner.sh
  - scripts/regress-page-chat/run.sh
  - scripts/regress-page-chat/README.md
---

## Decided
The K48 inner-pane run opens and probes OSIRIS at http://127.0.0.1:3000/ (OSIRIS_URL, scripts/regress-page-chat/inner_pane.py:23, used by open-app at :96 and the node-side probe at :144). Why: on effibit01 (1.3.1, evidence from card t_6c3e4755) open-app answered 502 E_UNREACHABLE for localhost:3000 ('the name does not resolve on that machine') and opened the real page at 127.0.0.1:3000, while the node itself got HTTP 200 on both names.
## Tried and ruled out
No change to on_osiris (inner_pane.py:69): it accepts both hosts, so a leftover pane on either host still stops the run. No change to the owner preflight in run.sh:33-49: it picks the owner tab by browser_ext source and the OSIRIS title, not by URL.
## Watch out
A node that answers 200 for localhost does not show that Kheira's inner browser can open it. Why localhost does not resolve there is NOT diagnosed and NOT fixed; no live run on effibit01 was made by this card. In scripts/regress-page-chat/test_inner.sh the REMOTE_STUB matches the probe URL literally, so changing OSIRIS_URL without it makes every inner case exit 2.
