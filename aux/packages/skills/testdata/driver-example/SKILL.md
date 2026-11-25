---
name: app-driver-driver-example
description: Driver skill for driver example application
version: 0.1.0
app_origins:
  - https://app.example.test
  - *.example.test
app_kind: web
read_ops:
  - op_id: fetch_summary
    method: GET
    path: /api/v1/summary
---

# app-driver-driver-example

Driver skill teaching an agent how to interact with the example application.

## Steps

1. Navigate to the app origin on the browser pane.
2. Wait for the main page to load and take an accessibility snapshot.
3. Click on the target element using its accessibility ref.
