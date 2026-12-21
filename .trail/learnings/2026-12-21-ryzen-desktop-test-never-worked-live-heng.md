---
title: "Ryzen desktop test never worked live: why, measured"
author: Heng
date: 2026-12-21
branch: sf/trellis-harness/t_ea9e44c5
cost: { minutes: 28, tokens: 296401 }
id: l-3188a2f0
scope: repo
status: active
src: agent
touches:
  - docs/v1.4.0/cu20/calculator-0-before.json
  - docs/v1.4.0/cu20/calculator-1-after-open1.json
  - docs/v1.4.0/cu20/calculator-2-after-open2.json
  - docs/v1.4.0/cu20/calculator-close-after-test-2.txt
  - docs/v1.4.0/cu20/calculator-close-after-test.txt
  - docs/v1.4.0/cu20/calculator-open1.json
  - docs/v1.4.0/cu20/calculator-open2.json
  - docs/v1.4.0/cu20/calculator-summary.txt
  - docs/v1.4.0/cu20/close-app-live-reply.txt
  - docs/v1.4.0/cu20/earlier-runs/all-runs-summary.txt
---

Decided: the desktop regression (scripts/regress-desktop) has never had a good live run; nothing changed in Kheira between the 1.4.0 (20 Dec) and 1.4.2 (21 Dec) runs, the failures are identical on both and on both models. Cause list is in docs/v1.4.0/cu20-desktop-open-close-diagnose.md, raw replies in docs/v1.4.0/cu20/. Verified on Ryzen: (1) driver.py:305 reads d.get('pid') but open-app answers window.pid (service.ts:240-244, minion.ts:55-63). (2) close-app on a desktop pane is 501 by design (minion.ts:22,180; service.ts:348). (3) Notepad restores the unsaved '*cu2-np.txt' tab on every fresh start, so closing it never helps. (4) A second launch of a one-copy program (Google Earth, Excel) makes no new window and uia-helper.ps1:585 only accepts a NEW window, so open-app says 502 'no window appeared in 15 s' (it talks about admin rights, which is misleading). (5) Excel's open answer names the start-up window 'Opening - Excel' (gone in seconds), node.ts:118-121 then drops the pane row. (6) Paint IS installed (Store app, alias in WindowsApps) but uia-helper.ps1:570-572 only looks in System32 and the Windows folder; remote.sh apps uses Get-Command and says 'paint yes'. (7) The consent ask text is 'I need your approval to do this: Let Kheira use X?' (approvals.ts:316), driver.py:51 CONSENT_RE anchors on 'Let Kheira use' at the start, so the harness DENIED the per-app yes in the one run that got there. (8) APP_IDS earth 'desktop:googleearth' never matches the real pane app 'desktop:google earth pro' (node.ts:149 uses the typed name). (9) The real chat message has no model name and no model_requests, so analyse.py prints 'model calls 0' meaning not measured; the model DID answer in 4 requests (g1 x3, x1 x1). Tried and ruled out: any product change or test change (diagnosis card). Watch out: the orchestrator's earlier claim '0 model calls in every run' and 'no Paint package' are both wrong as stated; selftest.py's fake node (close_works=True, top-level pid, 'Let Kheira use' ask, model/stats fields) is what let the self-test pass while live failed, so the fix card must serve the saved real replies from docs/v1.4.0/cu20 as the fake. NOT done: the fix cards (owner decides); which model answered the 4 chat turns is NOT KNOWN; two Calculator windows sharing one title query is NOT PROVEN to mislead the agent.
