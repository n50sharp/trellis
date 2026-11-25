---
name: sop-e2e-all
description: e2e009 SOP; allows every state-changing act on any app of the mission, no irreversible class
version: 1
sop_allow:
  - kinds: [click, type, select, key, navigate]
---
# sop-e2e-all

Test SOP for the e2e009 rig. It lists no `app_origins`, so it covers any app of the mission, and no `irreversible`
classes, so an irreversible act still asks.
