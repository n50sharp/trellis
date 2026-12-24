---
name: sop-console-routine-check
description: Routine console check SOP allowing refresh, filter, and alert acknowledgement
version: 0.1.0
sop_allow:
  - app_origins:
      - https://console.example.test
    kinds:
      - click
      - type
      - select
    labels:
      - Refresh
      - Filter*
      - Acknowledge*
  - app_origins:
      - https://console.example.test
    kinds:
      - click
    labels:
      - Send Report
    irreversible:
      - send
---

# sop-console-routine-check

Standard operating procedure for routine checks on the operations console.

## Allowed Actions

1. Refresh the status dashboard (`Refresh`).
2. Filter the alert table (`Filter*`).
3. Acknowledge routine warnings (`Acknowledge*`).
4. Send the daily status summary (`Send Report`, irreversible class `send`).
