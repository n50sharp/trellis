# cu17b: the Claude model list comes from Claude Code itself

Card t_ebdc3cdb, 21 Dec 2026. Owner decision: option A of `docs/v1.4.0/cu17a-claude-model-list.md`. Nothing was installed or restarted; the live proof is the orchestrator's.

## What the owner sees after the install

- With provider "Claude Code (subscription)", Welcome shows the models Claude Code gives to Kheira's own sign-in. No Claude name is written by hand.
- If Claude Code does not answer, there is no list, and the page says so with the reason. Typing a model id still works.
- If the saved model is not in the list, it stays selected and the page says "X is no longer in Claude's list; choose again". Kheira does not change it.
- **Expect this on Ryzen:** if the saved model still ends in `[1m]`, the page asks for a new choice, because no listed name ends in `[1m]`.

## Step 1: what was seen on Ryzen before any code (read-only)

Method: `step1-run.sh` ran `step1-probe.mjs` once as the service account through a one-shot scheduled task, as cu14a did. The task and its folder were removed ("task left: False folder left: False").

(a) Asked as the Kheira service (`step1-system.log`):

```
USER SYSTEM
CLAUDE C:\Users\winuser\.local\bin\claude.exe
VERSION 2.1.351 (Claude Code)
SIGN_IN {"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":"max"}
LINE bridge-flags {"type":"control_response","subtype":"success","ms":511}
```

| value | resolvedModel | displayName |
|---|---|---|
| default | claude-opus-5-5 | Default (recommended) |
| opus | claude-opus-5-5 | Opus |
| fable | claude-fable-5-2 | Fable |
| sonnet | claude-sonnet-5-5 | Sonnet |
| haiku | claude-haiku-5-5 | Haiku |

(b) The bridge as it is today:

```
BRIDGE_TODAY {"request":"GET /egress/claude/v1/models","status":404,"body":"{\"error\":{\"message\":\"Claude Code answers only POST /v1/messages\",\"type\":\"not_found_error\"},\"type\":\"error\"}"}
```

### Why the list has 4 models and not the 12 of cu17a

`step1-compare.log`: the same question, asked as the Windows user, with the bridge's quiet settings taken away in turn.

| Settings | Different models |
|---|---|
| both `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` and `DISABLE_TELEMETRY` (what the bridge uses) | 4 |
| either one of them alone | 4 |
| none | 12 (adds Fable 5.1, Haiku 4.5, Sonnet 5, Opus 5, Fable 5, Opus 4.8, 4.7, 4.6) |

The bridge keeps its quiet settings for the list too, so the list is what Claude Code gives to the same setup that answers the chat.

**Open for Cheng:** keep the 4 current models (as built), or let Claude Code send its usage reports for this one question, to get the older models as well. An older model can still be typed by hand, and the page will then say it is not in Claude's list.

## What was built

- `core/internal/claudebridge/models.go`: starts Claude Code like a chat request does (same four places, same environment), sends `initialize`, reads the models, ends the process.
- `core/internal/egress/bridge.go`: `GET /v1/models` answers that list. `POST /v1/messages` is unchanged.
- `core/internal/egress/egress.go`: the list also works before the first Claude save. That save is what writes `[profile.claude]`, and it needs a chosen model first.
- `models_catalog.ts`: `claude` is asked every time, never kept in the cache file, never "builtin".
- `providers.ts`, `welcome.mjs`: every Claude name is gone, also the two under the Anthropic API key provider (the card says every entry).
- `welcome.ts`: the context window comes from the model table and the effort choice from the live list, as the deleted entries gave them. A price already saved for a model stays when it is saved again.

## Verified and not verified

| Statement | Status |
|---|---|
| Claude Code gives the list to the service's sign-in, without a model call | VERIFIED: `step1-system.log` |
| The bridge refuses the list before this card | VERIFIED: `step1-system.log` |
| The two quiet settings make the list shorter | VERIFIED as the Windows user: `step1-compare.log` |
| The service would also get 12 without them | GUESS: not run as SYSTEM |
| New behaviour in tests: list, no profile, failure, kept model, no names | VERIFIED: `red-run.txt`, then `green-run.txt` |
| The new bridge answers on the real Windows service | NOT PROVEN: the tests use a fake Claude on Linux; Windows is only vetted. The probe used the same flags |
| `claude-opus-5-5` answers in the Overlord chat on Ryzen | NOT PROVEN here: cu17a only saw it answer outside Kheira |
| Why `[1m]` is refused inside Kheira | NOT KNOWN |

## Side effects to know

- **Anthropic with an API key** now has no names in the picker: the owner types the id. A newly typed Anthropic model is saved with price 0, because the prices went with the entries, so spending on it is not counted. A model saved earlier keeps its price.
- If four Claude requests run at once, the list waits for a place. After 10 seconds the page says there is no list.
- Claude names still written by hand outside this card: `aux/packages/agent-runtime/src/model_table.ts` (sizes by name, not a list to choose from), `scripts/live_check.py`, `scripts/r200_chat_models.py`, `scripts/regress-desktop/selftest.py`, `scripts/regress-desktop/selftest_apps.py`. The card texts `scripts/v132_cards.py` and `scripts/v140_cards.py` name them too.
