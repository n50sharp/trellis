---
title: a package under node_modules must import other packages by name
author: Heng
date: 2026-12-06
branch: main
id: l-b2289323
scope: repo
status: active
src: agent
---

Decided: skills/src/common.ts imports atomicWriteFile from @trellis/tools. Why: the installed Kheira bundle copies @trellis/skills (and memory, aux-sdk) into aux-node/node_modules, so a relative path that leaves the package (../../tools/src/...) points inside node_modules and aux fails to start with ERR_MODULE_NOT_FOUND; in dev the symlink hides this because Node follows it to the real folder. Watch out: any package that sits in another package's node_modules (skills, memory, aux-sdk, fleet under mission) must use the package name for cross-package imports; mission/fleet's own ../../../tools imports are fine only while nothing loads them through node_modules.
