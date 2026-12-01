# Fast decisions with JEV (R76, v0.11.2)

Plain words for the owner and the orchestrator. Code: `aux/packages/agent-runtime/src/fast.ts` (the decider),
`fast_privacy.ts` (the privacy gate). This card builds the module only. The monitor checks, the learned-skill router,
the slots and the screens come in later cards.

## What it does

Your words (30 Nov): *"once there is already a skill in doing some tasks, JEV model can help to select and execute it
without much delay."*

JEV is a small, fast outside service (TypeSafe, model `jev-latest`). It does not write text. It only answers a typed
question, in one of two shapes:

- **choose**: "which of these 2 to 255 options fits?" It answers with a pick, a probability for every option and a
  confidence.
- **yes or no**: "how likely is yes?" It answers with a probability.

It takes about 0.25 to 0.3 seconds and costs about US$0.00002 per question. Today the big model does these small
decisions in seconds. This module lets Trellis ask JEV first.

JEV only replaces a **decision**. It never replaces an approval. When a pick is acted on, the skill or op runs through
the same tool, the same principal, the same trust mode and the same approvals as when the agent picks it itself.

## The three modes

Set in `fast.json` in the aux state dir (`<aux state dir>/fast.json`). The file is re-read at most every 5 seconds.

```json
{ "mode": "off", "readings": "off", "provider": "typesafe", "daily_cap_usd": 0.5 }
```

| Setting | Values | Meaning |
|---|---|---|
| `mode` | `off` (default) | No call, no event. Everything works as it does today. |
| | `shadow` | JEV is asked and its answer is written to the audit log (`outcome: shadow`), but nothing acts on it. Watch only. |
| | `on` | JEV's answer may be acted on, when it passes every check below. |
| `readings` | `off` (default), `reduced` | Reserved for a later card: whether JEV may see reduced page readings. This module reads the value and sends nothing from pages either way. |
| `provider` | `typesafe` (default), `openrouter`, `zen` | Who serves JEV. All three are reached through the core egress profile named `jev`. |
| `daily_cap_usd` | number, default `0.50` | Daily spending cap. |

A missing, broken or invalid file means the defaults, so JEV is off.

## What is never sent

JEV only ever sees skill or op **names**, their **one-line descriptions**, the question and the **owner's own
words**, after redaction. It never sees keys, cookies, screenshots, page contents, tool output or customer records.
Images are never sent.

Before **every** call, every string (the question, the option names and descriptions, and every word in the state) goes
through the privacy gate:

1. If any string looks like a secret, the call is **not made at all** (fallback `sensitive`). That covers API keys,
   tokens, JWTs, AWS keys, a private key block, a password in a URL, a password or key assignment, card numbers that pass
   the Luhn check, social security and CVV labels, long random tokens and embedded images (`data:` links).
2. Otherwise the text is redacted before it leaves: email addresses become `[email]`, phone numbers `[phone]`, card
   numbers `[card]`, long random tokens `[secret]`, long hashes `[hex]`.

The gate is a TypeScript port of `is_sensitive` and `redact` from hermes-jev (`jevkit/privacy.py`, MIT licence,
Steve Darlow), plus the Trellis `redact.ts` patterns and a few more shapes (credentials in a URL, GitHub fine-grained
tokens, card numbers). The licence entry goes into the release notice (card `vnotice`).

The audit event (`fast_decision`) holds ids, numbers and a hash of what was sent (`state_sha256`). It never holds the
words that were sent.

## When it falls back

Any doubt falls back to today's big-model path. The module never throws; it answers `{ fallback: "<reason>" }` and the
caller carries on as before.

| Reason | When |
|---|---|
| `off` | mode is off (no event written) |
| `sensitive` | the privacy gate stopped the call (no call made) |
| `cap` | today's spend reached `daily_cap_usd` (no call made) until local midnight |
| `bad_request` | the caller gave no options, a bad or repeated option id, or more than 254 options |
| `timeout` | no answer in 1.5 s (route, slot) or 3 s (monitor) |
| `rate_limited`, `server_error`, `no_key`, `error` | the call failed (429, 5xx, 401/403, anything else) |
| `malformed` | the reply does not match the question: wrong number of options, an unknown option, a wrong shape |
| `unknown_model` | the reply names a JEV version that has no floor in the table (`FAST_FLOORS`); a new version must be checked before it is trusted |
| `none` | JEV's best pick was "none of the above" (a `none` option is always added to a choose) |
| `low_confidence` | confidence below the floor (0.85 for the versions in the table) |
| `small_margin` | the top two options are less than 0.15 apart |

Cost is counted as input tokens x US$0.042 per million. Today's numbers (answers, calls, average milliseconds, cost,
fell back) are kept in `fast_today.json` and read with `readFastToday` for the later cards.

## For the orchestrator: adding the `jev` egress profile and key on a machine

The module sends its call through the core, like the compaction lane. The address it asks for is
`/egress/jev/systemone`, so the profile must be called **`jev`** and its base must be the provider's base address:

| provider | `base_url` of the `jev` profile |
|---|---|
| `typesafe` | `https://api.typesafe.ai/v1` |
| `openrouter` | `https://openrouter.ai/api/v1` |
| `zen` | `https://opencode.ai/inference/systemone/v1` |

The core appends the path after `/egress/jev/` to that base, so the call lands on `<base>/systemone`. The core puts the
real key in. The agent never sees it.

### Can the profile be added WITHOUT making it a chat model? Plainly: not through any existing call.

I read `core/internal/fleetd/frontdoor_provider.go` `SetupProvider` and the `Upsert` it calls
(`core/cmd/trellisd/serve_egress.go`, `providerBackend`). Every existing way to add a profile goes through that one
`Upsert`, and it **always writes `model = true`**. Those ways are the Welcome page, `POST /ops/setup/provider` and the
core.v1 method `provider.setup`. None of them has a switch for `model = false`.

What a `model = true` profile means (read in the code, not run on a machine):

- Its calls are **counted against the model budget** (`core/internal/egress/egress.go`, the budget gate on `p.Model`).
  JEV calls would spend from, and could be refused by, the same budget as the big models.
- When the setup page asks for "the current provider" with no name, the core answers with the **first model profile in
  alphabetical order** (`Show`). `jev` sorts after `anthropic` and before `nous` and `openai`, so on a machine with a
  `jev` model profile and no `anthropic` profile the page may show `jev` as the provider.

I did not change the core. What works today:

1. **Safe way: write the profile by hand.** Add this block to the machine's `egress.toml`
   (default `/etc/trellis/egress.toml`; `C:\ProgramData\Trellis\config\egress.toml` on Windows):

   ```toml
   [profile.jev]
   base_url = "https://api.typesafe.ai/v1"
   secret = "provider.jev"
   header = "Authorization"
   scheme = "Bearer"
   agents = ["*"]
   model = false
   timeout_s = 10
   ```

   Then store the key the same way `SetupProvider` does (node secret `provider.jev`), with the value read from
   standard input: `trellisd ctl secret put provider.jev` (see `core/cmd/trellisd/ctl_secret.go`). The running core
   re-reads `egress.toml` at start and at the next provider setup, so restart trellisd to be sure.
2. **Quick way, with the side effects above:** `POST /ops/setup/provider` with `{"provider":"jev","base_url":"https://api.typesafe.ai/v1","api":"typesafe-system-one","key":"..."}`.
   Pass `api` as `typesafe-system-one`: with a blank api the core treats the profile as a chat profile and cuts a
   trailing `/v1` off the base, and the call would then miss. The profile it writes has `model = true`. If the budget or
   the setup page matters on that machine, follow the safe way and set `model = false` afterwards.

Nothing here has been run on a machine. Tests use a fake fetch on this machine only.

## For the cards that build on this

- `createFastDecider({ fetch, settings, append, now, todayFile })`: pass `makeCoreFetch(coreSocket, "jev", "model")` as
  `fetch`, `createFastSettingsReader({ file }).get` as `settings`, and a function that writes a ledger event as `append`.
  `choose({ use, state, options, question })` and `yesno({ use, state, question })` return a result or `{ fallback }`.
- In `shadow` mode the result carries `mode: "shadow"`; the caller must not act on it.
- Until the core knows the `fast_decision` kind (card `jevkind`), it refuses the event. The module tries once, then
  skips the audit write quietly, the same as `pane/src/controller/app_ops.ts`.

## Report

To compare today's watch-job checks against fast checks and see whether shadow agreement is ready to switch on:

1. Export the ledger events as JSON lines with the CLI (`audit.export` on the core admin endpoint, `aux/packages/cli/src/verbs.ts`):

   ```sh
   trellis audit export --format json --out events.jsonl
   ```

   (Add `--since <RFC3339>` or `--limit <n>` if you only want a recent window.)

2. Run the report on the exported file:

   ```sh
   node aux/packages/mission/src/fast/report.ts events.jsonl
   ```

   It prints:
   - average seconds and tokens per watch-job check done by an agent turn (`work:*` sessions) vs per fast check,
   - `fast_decision` counts by use and outcome, average and p95 latency, and total cost,
   - shadow agreement per skill and per JEV model version,
   - one `PASS` or `FAIL` line for switching `shadow` to `on` (at least 95% agreement over at least 50 cases for the current JEV model version).
