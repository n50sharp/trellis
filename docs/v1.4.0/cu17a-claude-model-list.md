# cu17a step 5: where the Claude model list should come from

Diagnosis, 21 Dec 2026. The list on the Welcome page was not changed. The owner's rule is "The list should be from the providers", and a live source exists, but using it needs files outside this card. The options for Cheng are at the end.

## Evidence

All reads were on Ryzen, read-only, as the signed-in Windows user. The model calls were the three one-word calls in item 4 and the two gate questions in item 5.

1. **Claude Code can list its models without a model call.** Version 2.1.351 answers a `control_request` of subtype `initialize` (`claude -p --input-format stream-json --output-format stream-json --verbose`) with a `models` list. The reply also names the version, so a page can show where the list came from.
2. **What it reports for this sign-in (Max 5x):**

| Model id | Live (Claude Code 2.1.351) | Pinned (`providers.ts`) |
|---|---|---|
| claude-opus-5-5 | yes, the default | only as `claude-opus-5-5[1m]` |
| claude-fable-5-2 | yes | only as `[1m]` |
| claude-sonnet-5-5 | yes | only as `[1m]` |
| claude-haiku-5-5 | yes | only as `[1m]` |
| claude-fable-5-1 | yes | only as `[1m]` |
| claude-haiku-4-5-20251001 | yes | yes |
| claude-sonnet-5 | yes | only as `[1m]` |
| claude-opus-5 | yes | only as `[1m]` |
| claude-opus-4-8 | yes | only as `[1m]` |
| claude-fable-5 | yes | missing |
| claude-opus-4-7 | yes | missing |
| claude-opus-4-6 | yes | missing |

3. **No live entry ends in `[1m]`.** Eight of the nine pinned ids are therefore not in the provider's list.
4. **Outside Kheira, `[1m]` made no difference.** Run as the Windows user, `claude-opus-5-5`, `claude-opus-5-5[1m]` and `claude-sonnet-5-5[1m]` each answered "OK". Claude Code reported the plain id as the model used, and a 1,000,000-token window, for all three, including the plain id.
5. **Inside Kheira, `[1m]` is refused in the chat.** The live gate at about 01:07 UTC asked the Overlord chat twice with `claude-opus-5-5[1m]` selected. Both answers were "Claude says the 1M-context variant needs extra usage on this plan" ([live-gate-before-install.txt](cu17a/live-gate-before-install.txt)). One short summary call with the same id did answer at 00:40:47 UTC (ledger row 95879). Claude's raw words were not in `trellis-aux.log`, so the reason for the difference is not known.
6. **The list depends on the sign-in.** A signed-out Claude Code on the Linux box reports only 5 entries. That copy is version 2.1.346, so part of the difference could be the version.
7. **Kheira cannot ask for this list today.** The Claude bridge in core answers only `POST /v1/messages` (`core/internal/egress/bridge.go`). `models_catalog.ts` lists models live for `nous`, `openrouter` and `openai` only; `claude`, `anthropic` and `google` always show the built-in names.
8. **The names are written by hand in two places:** `providers.ts`, and again in `aux/packages/mission/static/welcome.mjs` (about line 168).

## Verdict

- **VERIFIED:** Claude Code itself is the provider-true source for the plan's models. It gives ids, names and effort levels, and costs no model call.
- **VERIFIED:** the pinned list is wrong in form. It offers `[1m]` ids the provider does not list, and leaves out three models it does list.
- **VERIFIED:** with `claude-opus-5-5[1m]` selected, the Overlord chat on Ryzen does not answer. The refusal itself is right (nothing moved to a paid provider), but the page should not offer that id.
- **NOT KNOWN:** why the same id answers outside Kheira and in a short summary call. The Windows user and the Kheira service may use different sign-ins; that was not compared.
- **GUESS:** the bridge would see the same list as this read. The bridge starts Claude from the Kheira service, whose sign-in was not compared.
- **STOPPED, as the card says:** a live list needs `core/` Go (out of scope) and `models_catalog.ts` (not owned). A second way to start Claude from the Welcome page would break "one path", so it was not built. No name was added or removed by hand.

## Options for Cheng

**A. Ask Claude Code through the bridge (recommended).** The bridge answers `GET /v1/models` with the `initialize` list. `models_catalog.ts` adds `claude` to the live providers, and the hand-written Claude names go from `providers.ts` and `welcome.mjs`.
- One sign-in and one path. New models show up by themselves.
- Touches core, so it needs its own card and an install.
- If Claude Code cannot answer, the page says so and shows no list. It must not go back to pinned names, because that is a fallback.

**B. Type the id by hand until A is done.** The Welcome save already accepts any id. `claude-opus-5-5` is the id the provider lists. It answered outside Kheira today; it was not tried in the Overlord chat in this card.
- Nothing to build.
- A typing mistake is only found at the first answer. With cu17a that fails plainly, and no other model answers.

**C. Use Anthropic's own model list with an API key.** Accurate for a paid key, but it does not say what this plan allows, and it needs a key the plan does not use. Not recommended.

One question goes with A: when a saved model is no longer in the live list, should Kheira keep it until it fails, or ask you to choose again? I suggest it asks. It should never switch by itself.
