---
title: "R142c: the 'needs Apprentice' refusal tells the owner what to do instead"
author: Heng
date: 2026-12-07
branch: v1012-learn
id: l-cbdc81d0
scope: repo
status: active
src: agent
touches:
  - "aux/packages/mission/src/learn/apilearn.ts#NEEDS_APPRENTICE_MESSAGE"
  - "aux/packages/tools/src/app_learn.ts#appLearnTools"
---

Decided: the Agent Chat reply 'Learning needs Apprentice mode' is the agent passing on mission/src/learn/apilearn.ts NEEDS_APPRENTICE_MESSAGE (thrown as E_NEEDS_APPRENTICE by apilearn start, uia_learn start and wire_learn agentLearn/watch routes) and following tools/src/app_learn.ts's description, which told it to say only that and offer the switch. Both now say what to do instead: 'explore <app>' and 'use source code <folder>' need no mode (explore runs with anyMode, source_chat has no mode check), or switch to Apprentice on the overlord; the tool description forbids answering only 'needs Apprentice'. Ruled out: a separate minion-only message (the same constant reaches the page button and the browser-ext side panel; one plain sentence serves all). Watch out: the message is ONE constant shared by Watch/Learn, Learn API and desktop (UIA) learning; tests match it by the constant or /need Apprentice mode/, not the old exact words. tools/src/app_learn.test.ts and browser-ext sidepanel_api_flow.test.ts keep their own fake refusal text (they test pass-through only).
