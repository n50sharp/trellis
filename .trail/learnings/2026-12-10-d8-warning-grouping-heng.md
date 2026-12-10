---
title: D8 warning grouping
author: Heng
date: 2026-12-10
branch: sf/trellis-harness/t_2bd429f3
id: l-03b27771
scope: repo
status: active
src: agent
---

Decided: aux-sdk/src/warn_groups.ts (WarnGroups, warningFingerprint, groupWarnings, maskWarningSample) groups warn and error LogRecords by failureFingerprint(component, code or msg, masked text) from aux-sdk/src/fingerprint.ts with LRU eviction at 500 groups (LogRing.groups in log.ts). Ruled out: adding a second normaliser or a new parseLogsArgs default property (cli/src/logs.test.ts deepEquals parseLogsArgs output, so grouped is only set when --grouped is passed). Watch out: formatWarningGroup uses UTC HH:MM from ISO timestamps so output is timezone-independent.
