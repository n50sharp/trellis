---
name: sop-e2e-check
description: e2e009 SOP; allows one click on the env app's first button only (the label is filled in from TRELLIS_E2E_SOP_LABEL at run time)
version: 1
sop_allow:
  - kinds: [click]
    labels: ["__SOP_LABEL__"]
---
# sop-e2e-check

Clicks on the one labelled control are routine. Anything else waits for the owner.
