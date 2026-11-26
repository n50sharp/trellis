---
title: "Main-machine steps run on the overlord agent: worker.toml is not a core account"
author: Heng
date: 2026-11-26
branch: acloop
id: l-1554e7e4
scope: repo
status: active
src: agent
touches:
  - "aux/packages/aux-node/src/fleet.ts#startOverlord"
  - aux/packages/aux-node/src/fleet.test.ts
---

Live check on 0.9.13-ui: with the dispatch node id fixed, a main-machine step failed with proc: agent worker does not exist. agent.list (agents.ts listAgents) reads the agents/*.toml profiles, but the core runs only agents that are accounts (trellisd ctl agent list shows overlord only on ryzen, the installer made it), and the migration in agent_profiles.ts writes worker.toml without an account. Decided: fleet.ts selfAgent picks overlord (core account, has the pane toolset) before the first listed profile. Ruled out: creating a worker account from aux (needs the privileged ctl, an OS user on Windows). Watch out: any profile the aux writes is NOT runnable until an account exists; check trellisd ctl agent list, not agent.list, when a turn says does not exist.
