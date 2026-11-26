---
title: Open app on the main machine answers the real node id
author: Heng
date: 2026-11-26
branch: openfix-ovnode
id: l-30ac49b3
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_ui_overlord.ts
---

Cause (live, 0.9.10-ui on ryzen): the Open app picker sends the literal 'overlord' for the main machine and wireUiOverlord's machine() echoed it, so the Operation page embedded /canvas/?pane=overlord%00<pane>; the canvas then sent live.watch to node 'overlord', which the core's live.Service never matches (publishLocal needs the target to equal its own id, core.hello node_id e.g. n-local), so the canvas stayed on 'Select an active pane'. Streaming /canvas/n-local/<pane>/stream returned frames. Decided: machine() returns the REAL id (fleet.status node_id, else core.hello node_id) for the overlord, so POST open-app answers {node_id: <real id>}; open-app.mjs names the pane after the picked machine when the answer id is not in its list. Ruled out: mapping 'overlord' inside the canvas or core (the canvas is generic, and the core id is the only key frames carry). Watch out: permits and the pane_opened audit row now key on the real id for the main machine; the picker's 'overlord' still resolves because it is in the selves set.
