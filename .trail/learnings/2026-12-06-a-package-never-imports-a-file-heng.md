---
title: "a package never imports a file inside another package's node_modules"
author: Heng
date: 2026-12-06
branch: main
id: l-7e3e6f5e
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/learn/source/schema_fit.ts
---

Decided: mission/src/learn/source/schema_fit.ts gets pi-schema's compile through tools/src/schema_compile.ts, which imports @earendil-works/pi-schema by name. Why: the dev tree has tools/node_modules/@earendil-works/pi-schema (pnpm link) but the installed Kheira bundle hoists pi-schema to the root node_modules and leaves tools/node_modules almost empty, so the old path import made aux fail to start with ERR_MODULE_NOT_FOUND on effibit01 and Ryzen. Watch out: tests pass in dev either way; only ~/trellis-demo/check-bundle-imports.mjs on the extracted built tar catches this.
