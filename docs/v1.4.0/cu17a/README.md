# cu17a: what is here

| File | What it is |
|---|---|
| `live-gate-before-install.txt` | the live gate on Ryzen with Claude `[1m]` selected, before this fix is installed: FAIL, with the reasons |
| `live-gate-2-before-install.txt` | the same gate with DeepSeek 1214 selected, also before the install: FAIL, with the reasons |
| `other-silent-model-defaults.md` | other places that pick a model without the owner, and why `background` keeps its own |
| [../cu17a-claude-model-list.md](../cu17a-claude-model-list.md) | where the Claude list should come from, with the options for Cheng |

**The live gate has not passed yet.** Ryzen still runs the app without this fix. Run `scripts/model-gate/run.sh` again after the next install.

## Files outside the card

The owner granted these on 21 Dec 2026. They are normal commits now.

- 9ee93512: `agent-runtime/src/vision_mcp_wiring.test.ts` and `vision_pane.test.ts` answered the picture question with plain JSON. The chat turn's client reads a stream, as the Claude bridge sends. `session_warm_r200.test.ts` asked for a model missing from its own list and passed only because of the fallback; with the fallback gone it failed before its cleanup was set, and the test run hung. `tools/src/index.ts` no longer names the old picture request builder, which is deleted.
- 571059ec: a live model list no longer renames the saved model. The tests that expected the renaming now expect the model to stay.

`matchStaleModel` in `agent-runtime/src/model_table.ts` is now called only by its own test. That file was not granted, so it stays.

## Tests on Ryzen, 21 Dec 2026

| Commit | agent-runtime | tools | mission | aux-node |
|---|---|---|---|---|
| tests only, before the fix (501c4c9e) | 596 pass, 7 fail | 1 fail | not run | 1219 pass, 1 fail |
| the fix, only files this card owns (031bc7b1) | hung, stopped by the guard | 334 pass, 0 fail | 4391 pass, 0 fail | 1222 pass, 0 fail |
| the 3 no-renaming tests on the code before 571059ec (throwaway clone) | not run | not run | 4389 pass, 2 fail | 1221 pass, 1 fail |
| with the granted files (571059ec) | 603 pass, 0 fail | 333 pass, 0 fail | 4391 pass, 0 fail | 1222 pass, 0 fail |

The 9 failures before the fix are the 9 new tests of this card and nothing else. The 3 failures on the code before 571059ec are its 3 rewritten tests: each found `deepseek/deepseek-v4-flash-0731` where the owner's choice was "Deepseek v4.1 flash". The last row is the card's full accept command: it took 4 min 57 s with no retry, and the gate's selftest passed 14 of 14.
