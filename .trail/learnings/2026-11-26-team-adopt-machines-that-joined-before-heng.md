---
title: "Team: adopt machines that joined before the page"
author: Heng
date: 2026-11-26
branch: demo-build
id: l-4c3aa920
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/team/team.ts
---

decided: createTeam.save accepts node_id on a NEW member (pattern n_<id>) and stores it as adopted_node_id; states() then shows that member joined/pending from the fleet node state, with no labelled invite. Reason: the real demo fleet (trellis-demo-mn, effibit01) joined with unlabelled 'trellisd node invite' before the Team page existed, so the page said 0 members while 2 machines were online. ruled out: listing every unlabelled node automatically (it would change 'size' and the removal rules the owner approved: a member is created by the owner). watch out: the adopted id is stripped from the returned member except as node_id; the page has no control for it, so adoption is by PUT /mission/api/team only.
