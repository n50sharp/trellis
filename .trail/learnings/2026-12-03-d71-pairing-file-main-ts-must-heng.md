---
title: "D71 pairing file: main.ts must pass the aux API server's state dir to startPanes"
author: Heng
date: 2026-12-03
branch: sf/trellis-harness/t_c67de092
cost: { minutes: 2, tokens: 42105 }
id: l-da8259ca
scope: repo
status: active
replaces: l-cd37421f
src: agent
---

Decided: D71 only works on the real node path because aux-node/src/main.ts passes stateDir (auxApiServer.stateDir, which resolves --aux-state, config.auxState is not put in the environment) to startPanes, and panes.ts forwards ctx.stateDir to createBrowserExt. Supersedes the D71 sentence of the earlier add-on approvals learning, which said main.ts did not pass it: it does now. Ruled out: testing only startPanes with an explicit stateDir and a faked TRELLIS_AUX_STATE; that passed while the production caller was unwired. panes.test.ts now also reads main.ts and asserts the startPanes call carries stateDir. Watch out: main.ts is outside the card's owns list; the one-line edit was made on the reviewer's request. The rest of the earlier learning (approvals via POST /mission/api/assist/approval, Thinking flags, D63 out-of-date wording tied to CURRENT_EXT_VERSION and manifest.json) still holds.
