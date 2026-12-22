# cu38: every selected model gets full desktop control

Owner, 22 Dec 2026: "All selected model need to have full desktop control in kheira else every new model we need to rebuild."

## What changed

- While a turn runs, the model always has desktop control: the computer-use variants of `desktop_snapshot` and
  `desktop_act`, and `desktop_program`. It is decided in `aux/packages/agent-runtime/src/session_store.ts:269`. No
  capability word and no list of model names is read.
- Models already saved in `models.toml` need no new save. An old `computer_use` word is accepted and not read.
- Welcome no longer writes `computer_use`. Its `computer_use_models` answer lists every model that has a section.
- Outside a turn, the tools are the plain ones, as before.
- Removed: the dated DeepSeek rule, `lookupModelCapabilities` and `supportsComputerUse`.

One side effect: Welcome still writes `reasoning` for a model whose live list says it takes images. A dated DeepSeek id
(1214 or later, or `deepseek-flash`) saved with no such live answer no longer gets `reasoning` written for it, because the
dated rule that added it is gone. A section that already has `reasoning` keeps it.

This differs from design section 5 (`cu0-computer-use-design.md`), which gave desktop control only to marked models. The
cu38 card wins.

## Does the window picture reach the model?

Checked by reading code. pi-ai is 1.5.2, from `aux/vendor/pi`. `toPiModel` always says the model takes images
(`agent-runtime/src/types.ts:205`), so pi's "model does not support images" placeholder is never used.

| Path | What happens to a picture in a tool result | Where |
|---|---|---|
| anthropic-messages (pi-ai) | kept inside the `tool_result` block | pi-ai `dist/api/anthropic-messages.js:97-122`, `:1383-1404` |
| openai-completions (pi-ai) | sent as a following user message, "Attached image(s) from tool result:" | pi-ai `dist/api/openai-completions.js:1082-1113` |
| Claude plan (Kheira's bridge to the `claude` program) | content blocks are passed on as raw JSON; only `cache_control` is taken off and offered tool names are prefixed | `core/internal/claudebridge/claudebridge.go:140-165`, `:194-262`, `:325-362` |

Neither path drops the picture in Kheira's own code.

NOT verified: what the `claude` program does with a picture inside a replayed `tool_result` before it calls Anthropic, and
what a provider does when a text-only model is sent a picture. No real model was called for this card.

## What Kheira asks the owner: unchanged

No approval or policy file was changed. The ask is made by the desktop driver, which is not told which model is running.

`aux/packages/aux-node/src/panes.test.ts:1863`, with the computer-use variants every Claude turn now gets:

```ts
it("a click on Save asks the owner on this node and a no sends nothing; batched Save stops; ctrl+s asks", async () => {
  ...
  assert.match(out(save), /^verdict: denied/);
  assert.equal(c.asked.length, 1);
  ...
  assert.equal(c.asked.length, 2);
  assert.deepEqual(inputs(c.uia), []);
```

That test names no model, because nothing on the ask's way takes one. The link to a Claude model is the cu38 test in
`agent-runtime/src/session_store.test.ts`: a `claude-opus-5-6` turn is given those variants.
