---
title: pane_act submit and list-click guidance (K46)
author: Heng
date: 2026-12-15
branch: sf/trellis-harness/t_9db90bb6
id: l-ad499282
scope: repo
status: active
src: agent
touches:
  - aux/packages/tools/src/pane.ts
---

Decided: added two plain sentences to pane_act.description in aux/packages/tools/src/pane.ts telling the model to send submit: true (or key Enter) after typing into a suggestion/place/address box, then click the list item, and added description 'press Enter after typing' to actionFields.submit, because in 36 type acts the model never used submit (0 times) and skipped Enter or the list click. Ruled out: changing default Enter behavior or modifying the add-on/skills because K46 only updates the tool text. Watch out for: pane_act.schema.properties.submit carries the field description.
