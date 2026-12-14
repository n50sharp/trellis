---
title: K9 natural canvas/Kheira wordings in IN_CANVAS
author: Heng
date: 2026-12-14
branch: sf/trellis-harness/t_33310e6c
id: l-70fc0516
scope: repo
status: active
src: agent
---

Decided: expanded IN_CANVAS in chat_actions.ts and open-app.mjs to match in/inside/within/on + optional 'the' + kheira['s] canvas | kheira | canvas with word boundary \b (so canvases.com does not match) and optional trailing please / not [in] [a] browser. Updated prompts.ts while keeping 'in the canvas' for K7 prompt tests. Ruled out: importing chat_actions.ts into static/open-app.mjs (browser .mjs vs TS). Watch out: keep IN_CANVAS in sync between chat_actions.ts and static/open-app.mjs.
