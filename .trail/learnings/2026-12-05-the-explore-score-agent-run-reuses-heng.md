---
title: "The explore-score agent run reuses the node's own explore wiring, and needs a model key this box does not have"
author: Heng
date: 2026-12-05
branch: sf/trellis-harness/t_53b275c8
cost: { minutes: 26, tokens: 507703 }
id: l-4c406a89
scope: repo
status: active
src: agent
touches:
  - bench/explore-score/agent-key.mjs
  - bench/explore-score/agent-lib.mjs
  - bench/explore-score/agent-run.mjs
  - bench/explore-score/explore-lib.mjs
  - bench/explore-score/remote-run.sh
  - bench/explore-score/run-explore.mjs
  - bench/explore-score/run-on-ryzen.sh
  - bench/explore-score/test/agent-lib.test.mjs
  - bench/explore-score/test/agent-refusal.test.mjs
  - aux/packages/mission/src/assist/explore_chat.ts
---

## Decided
- bench/explore-score/agent-run.mjs drives the node's own createLearnWiring + createExploreChat and gives the agent the pane_* and app_learn tools over the real CorePaneHost, with a fake core that answers pane.* for one tab. Only the tab and the owner's approve on the one card are the bench's. The model turn is pi-agent-core with the Nous preset from PROVIDER_PRESETS.
- The key is looked up by resolveAgentKey (agent-lib.mjs): EXPLORE_AGENT_KEY, --agent-key-file, NOUS_API_KEY, ~/trellis-demo/secrets/nous.key. run-on-ryzen.sh sends it on ssh stdin (checked with a dummy value: it arrives in WSL).
- At --token-cap the agent's turns stop and Kheira's pass and test runs go on, since they use no tokens.
## Tried and ruled out
- The full AgentRuntime was not used: it needs a core socket and bus, and Kheira's install on Ryzen must not be touched. So memory, skills toolsets and the node's chat prompt additions are not in the bench's turn.
## Watch out
- No real run has happened yet (5 Dec 2026): ~/trellis-demo/secrets/nous.key is empty, because load-nous-key-mn.sh wipes it after loading unless --keep. No results/*-agent.json exists, so the card's accept command fails until someone supplies a key and runs run-on-ryzen.sh --minutes 15 --agent --save. Only a local fake model server has driven the whole path.
- In createExploreChat the cancel dep must wait for agent.waitForIdle(), else the next round's prompt finds the agent busy.
- pi-agent-core and pi-ai export only 'import', so the bench loads their dist files by path from aux/packages/agent-runtime/node_modules.
