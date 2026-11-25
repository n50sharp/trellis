---
title: "e2e009 UI flow rig: what U1-U5 needed from the rig, not the product"
author: Heng
date: 2026-11-25
branch: e2e-ui
id: l-a199f9aa
scope: repo
status: active
src: agent
touches:
  - core/e2e/e2e009/ui_flow_test.go
  - core/e2e/e2e009/rig_test.go
  - core/e2e/e2e009/upstream_test.go
  - core/e2e/e2e009/fleet_tail_test.go
  - core/e2e/e2e009/testdata/ui-flow.json
---

decided: (1) the UI flow drops the invited-join permit so joins wait on the Team page; before the fleet tail uiRestoreJoinPermit publishes it back, else the publish gate (golden case join_invited_permit) refuses every draft and the F2 rollback to the old version. (2) U1 does not curl /egress as admin (no net.request permit, 403 is right); U2 proves the provider through the assist turn's Authorization header. (3) An agent keeps the profile and model catalog from its launch hello, so U1 restarts trellis-aux for the planner to take the Welcome model; the rig unit now runs aux-run.sh, which starts aux from the slot named by aux/current, because after F5 the active slot is b and core refuses agent argv under slot a. (4) The Welcome preset for nous is openai-completions, so the fake upstream also answers /chat/completions (writeOpenAISSE). (5) The planner prompt carries the mission objective, not its text, so E9[uplan] sits in the objective; uiScript looks for the markers anywhere in the prompt. (6) The forbidden terminal command is mkfs.ext4 /dev/loop99 (a hardline exec.run rule); exec.run is judged on the workspace path and argv, so 'cat /root/.ssh/..' is not forbidden. (7) The header proxy lives until the whole UI flow ends. watch out: F5 now logs the aux bundle size; at 35 MB it goes to a minion in 3 parts.
