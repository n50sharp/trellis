---
title: Terminal audit rows
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_220a0548
cost: { minutes: 3, tokens: 65127 }
id: l-048cd617
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/trust/audit.ts
---

Decided: terminal_requested/decided/result join by request_id into one AuditRow kind=terminal, category executions (a 5th category chip would break the existing audit-tab test that toggles four chips to reach category=overrides). Kind filter is a separate client-side Terminal chip (data-kind). Rows skip the mission-scoping check so every mission and the unscoped export show them. Watch out: result carries only exit_code/bytes, never output; audit.ts terminalRow and audit-tab.mjs terminalModel.
