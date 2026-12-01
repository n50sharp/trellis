---
title: Chat approval route records the owner login
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_20e6d547
cost: { minutes: 11, tokens: 47292 }
id: l-30a6c89c
scope: repo
status: active
src: agent
---

Decided: assist/api.ts handleAssist now passes the signed-in login to handleChatApprovalHttp's by() callback, so decided_by (and the page's 'Approved by <login> at HH:MM') is set. deps.owner returns the actor form human:<login>; we strip the human: prefix because the R80 page and the other chat messages show the bare login. Ruled out: changing approvalText to name the login (the page builds the 'Approved by' note from decided_by/decided_at; the text stays 'Approved: ...'). Watch out: handleChatApprovalHttp's by is a function, not a string; an unauthenticated request is still 401 before it. Test: assist/d52a.test.ts drives handleAssist over a real http server.
