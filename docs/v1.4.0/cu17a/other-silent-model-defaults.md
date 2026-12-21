# Other places that pick a model without the owner (cu17a step 4 list)

Read on 21 Dec 2026. "Fixed" means fixed in this card. The rest are listed, not changed.

| Where | What it does | State |
|---|---|---|
| `agent-runtime/src/loop.ts`, `lane.ts`, `tools/src/vision_model.ts` | took the first model in models.toml, a lane's fallback, or another catalog model | fixed |
| `aux-node/src/agent_profiles.ts` step 1 of `ensureOverlordAgentProfiles`, and `mission/src/welcome/welcome.ts` `reconcileLiveModels` | when a live list loaded, renamed a saved model to a similar id, in the agent files, models.toml and welcome.json. Its own test turned "Deepseek v4.1 flash" into `deepseek/deepseek-v4-flash-0731`, a different model. It never fired on Ryzen (17 audit lines read, none of this kind) | fixed (571059ec) |
| `agent-runtime/src/model_call.ts` `nextChainModel` | moves a chat turn to the profile's `fallback` list after an error, and records the move. Only when a profile has a `fallback` line; no file on Ryzen has one | kept on the orchestrator's word (21 Dec): the question goes to Cheng separately. It is story E06-S05, and six test files outside this card pin it |
| `aux-node/src/api.ts` `model.set`, scope `agent` | an API call that writes one agent's model. A second writer next to the Welcome save | listed |
| `mission/src/welcome/welcome.ts` `current()` | before the first save, shows the default provider's first model as if chosen | listed; the owner still has to press Save |
| `mission/static/welcome.mjs` | the page's own copies of the two rows above: the first model preselected, and a similar id picked when the saved one is not in the list | listed; the second one can change what Save sends |
| `agent-runtime/src/session_store.ts` (rebuild from the ledger) | an old message whose model is gone is labelled with the current model. Display only; no call is made | listed |
| `aux-node/src/agent_profiles.ts` `ensureBackgroundProfile` | a new `background` file copies the main model once | listed; see below |

## `background` keeps its own model

It is the one agent the Welcome save does not write. The code marks it so: its file "is the owner's" once written (`ensureBackgroundProfile`), and its work runs on the curation lane, "the cheapest model" (`background/jobs/skill_health.ts`), with its own $0.30 a day limit (design 78, question 6.10-1). On Ryzen it runs `deepseek/deepseek-v4.1-flash` from Nous, which is billed apart from the Claude plan.
