---
title: "R113j: add-on navigate checks tab URL and link messages say Kheira"
author: Heng
date: 2026-12-05
branch: sf/trellis-harness/t_f306fbb8
id: l-f5e15a57
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/browser_ext.ts
  - aux/packages/mission/src/browserext/service.ts
---

Decided: BrowserExtService.act for kind=navigate no longer treats a bare act_result ack or an echoed act_result.url (without snapshot) as success; instead it waits up to navigateWaitMs (default min(requestTimeoutMs, 5000)) via waitForTabOrigin for tab_attached to move tab.url to the asked origin, waking waiters in tab_attached and dropTab, and otherwise returns ok:false with 'the page did not open (<origin>...)'. Ruled out: trusting act_result.url on navigate, because browser-ext debugger_driver.ts echoes the requested safeUrl before the page loads. Watch out: browser_ext.ts linkFailed/linkWorked messages now say Kheira instead of Trellis (updated browser_ext_d80.test.ts and browser_ext_d98.test.ts).
