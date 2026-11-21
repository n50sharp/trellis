# Spike X1: pi-ai over the core socket / named pipe

| Field | Value |
|---|---|
| Spike | X1 (`specs/003-m1-agent-thinks/tasks.md` S4; stories E06-S06, E19-S02) |
| Gates | T023 egress (`docs/spec/05-design.md` 2.1 `net.request`, 2.3 egress profiles), T026 agent runtime |
| Date | 2026-11-21 |
| Status | **PASS on Linux (`linux-x64`, Unix socket) and Windows 11 (Ryzen, Node v26.13.0, named pipe)**, 18/18 tests each |
| Code & tests | `aux/spikes/x1-pi-socket/src/{socket-fetch,fake-upstream,spike.test}.ts` |
| Reproduce | `cd aux && pnpm install --frozen-lockfile && cd spikes/x1-pi-socket && node --test src/*.test.ts` |

## 1. Answer

**Yes.** `@earendil-works/pi-ai` 1.5.2 streams a model reply and a tool call for both `anthropic-messages` and
`openai-completions` when all HTTP goes through `makeSocketFetch(socketPath, profile)` to a local endpoint. Text
arrives as several `text_delta` events before the end, tool arguments stream and parse, usage (with cache numbers)
is mapped, abort ends the stream in under 5 ms, and 429/401/cut become pi-ai `error` events. No adapter rejected the
custom fetch, so the `baseUrl` + scoped global dispatcher fallback was not needed and T023 needs no plain HTTP form.

## 2. Mechanism per adapter

| API | Mechanism | Notes |
|---|---|---|
| `anthropic-messages` | `StreamOptions.fetch` (types.d.ts `ProviderRequestOptions.fetch`) | Passed to `new PiAnthropic({ fetch, baseURL: model.baseUrl })` (dist/api/anthropic-messages.js `createClient`). |
| `openai-completions` | `StreamOptions.fetch` | Passed to `new OpenAI({ fetch, baseURL: model.baseUrl })` (dist/api/openai-completions.js `createClient`). |

- Call the API modules directly (`@earendil-works/pi-ai/api/anthropic-messages` / `.../openai-completions`, `stream`)
  with `normalizeContext(context)` (README, "Calling API Implementations Directly"). The same `fetch` option works
  through `Models.stream()`.
- **Keep the real `baseUrl`** (`https://api.anthropic.com`, `https://api.openai.com/v1`). pi-ai auto-detects compat
  quirks from `baseUrl`. The fetch ignores the host and keeps only path and query.
- **A placeholder `apiKey` is required.** Both adapters throw `No API key for provider: <p>` without one. The aux
  passes `"trellis-core-injects-the-key"`, and the fetch drops `authorization`, `x-api-key` and `api-key`. The test
  checks that the placeholder reaches neither the upstream headers nor the body.
- Rewrite: `https://<any host>/<path>?<q>` becomes `http://trellis/egress/<profile>/<path>?<q>`, sent with
  `node:http request({ socketPath })`. It adds `X-Trellis-Purpose: model` and `Host: trellis`, and the profile must match `[A-Za-z0-9_.-]+`.
- Anthropic requests hit **`/v1/messages?beta=true`**, because pi uses `client.beta.messages`. The egress profile must keep the query string.
- Headers seen upstream. Anthropic: `accept, anthropic-dangerous-direct-browser-access, anthropic-version,
  content-type, user-agent, x-stainless-*` (incl. `x-stainless-timeout`). OpenAI: `accept, content-type, user-agent,
  x-stainless-*`. Plus `x-trellis-purpose`, `host`, `content-length`, `connection` on both.
- Body: string / bytes / `ReadableStream` all tested. The response body is a web `ReadableStream` fed by `data` events
  with backpressure. The gate test reads chunk 1 while the server still holds chunk 2.

## 3. Events and Usage observed

Event types, in order of first appearance:
- Anthropic: `start, text_start, text_delta, text_end, toolcall_start, toolcall_delta, toolcall_end, done`.
- OpenAI: `start, text_start, text_delta, toolcall_start, toolcall_delta, text_end, toolcall_end, done`.
  OpenAI closes the text block only at finish, so T026 must key on `contentIndex`, not on event order.

`done.reason = "toolUse"`, and `message.content` holds a `toolCall` with `{ name: "get_weather", arguments: { city: "Paris", units: "c" } }`.

| `Usage` field | Anthropic source (`message_start`, overwritten by `message_delta.usage`) | OpenAI source (final chunk `usage`) |
|---|---|---|
| `input` | `input_tokens` (21) | `prompt_tokens - cached_tokens - cache_write_tokens` (2100 - 1800 = 300) |
| `output` | `output_tokens` (57) | `completion_tokens` (57) |
| `cacheRead` | `cache_read_input_tokens` (1800) | `prompt_tokens_details.cached_tokens` (1800) |
| `cacheWrite` | `cache_creation_input_tokens` (300) | `prompt_tokens_details.cache_write_tokens` or 0 |
| `cacheWrite1h` | `cache_creation.ephemeral_1h_input_tokens` (0) | absent |
| `reasoning` | `output_tokens_details.thinking_tokens` if sent | `completion_tokens_details.reasoning_tokens` or 0 |
| `totalTokens` | input + output + cacheRead + cacheWrite (2178) | same sum (2157) |
| `cost.*` | per-million rates from `model.cost`; `totalFromProvider: false` | same |

## 4. Error shapes (for the T026 classifier)

pi-ai never throws once the stream exists. It emits `{ type: "error", reason, error: AssistantMessage }`. The status code is **only
in `errorMessage`** (there is no status field), so parse it with `^(\d{3})\b`.

| Case | `reason` / `stopReason` | `start` seen | `errorMessage` |
|---|---|---|---|
| Anthropic 429 | `error` | no | `429 {"type":"error","error":{"type":"rate_limit_error","message":"..."},"request_id":"..."}` (status + raw body) |
| Anthropic 401 | `error` | no | `401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"},...}` |
| OpenAI 429 | `error` | no | `429: {"message":"Rate limit reached for requests","type":"requests","param":null,"code":"rate_limit_exceeded"}` (status + inner `error`) |
| OpenAI 401 | `error` | no | `401: {"message":"Incorrect API key provided","type":"invalid_request_error","param":null,"code":"invalid_api_key"}` |
| Stream cut (both) | `error` | yes | `terminated: aborted (ECONNRESET)`; partial text kept in `error.content` ("Hello from ") |
| Abort (Anthropic) | `aborted` | yes | `This operation was aborted` |
| Abort (OpenAI) | `aborted` | yes | `Request was aborted` |

- On a cut, the socket fetch errors the body with `TypeError("terminated", { cause })`, the same as undici's
  `fetch`, so pi-ai's retry classifier treats it as transient (`terminated` is in `RETRYABLE_PROVIDER_ERROR_PATTERN`).
- Retry: the direct API defaults to `maxRetries: 0`. With `maxRetries: 1`, a 429 with `retry-after: 1` is retried after
  **1153 to 1196 ms** (it honours `retry-after` / `retry-after-ms`, capped by `maxRetryDelayMs`, default 60 s). 401 is
  not retried. The core proxy must pass `retry-after` through unchanged.
- Abort: `signal` destroys the socket request. The upstream sees the connection close (`closedEarly`), so the core
  proxy can cancel its own upstream call.

## 5. Measured latency (Linux, Node v26.8.1, Unix socket, fake upstream)

| Measure | Anthropic | OpenAI |
|---|---:|---:|
| Warm first token (`fast` scenario, 10 runs, min / median / max) | 1.6 / 2.1-3.6 / 5.9-9.0 ms | 1.1 / 2.1-3.2 / 6.3-12.2 ms |
| Cold first token (first call in the process: SDK client and import) | 15-30 ms | 15-33 ms |
| Abort to stream end | 1.1-3.1 ms | 1.2-6.3 ms |
| Full canned stream (5 text + 4 tool-arg chunks, 15 ms apart) | 161-193 ms | 162-180 ms |

The socket adds low single-digit milliseconds. Real first-token latency is set by the upstream provider and the core proxy hop.

## 6. Windows

The test picks `\\\\.\\pipe\\trellis-test-x1-<pid>-<rand>` when `process.platform === "win32"`. Orchestrator run
2026-11-21 on the Ryzen host (Windows 11, Node v26.13.0, normal user, flat `pnpm deploy` copy of the spike): the same
`node --test src/spike.test.ts` passes, so `node:http` with `socketPath` on a named pipe works for streaming, tool
calls, abort and the error cases. No adapter difference between the two OSes.

## 7. Follow-ups for T023 / T026

1. T023: `/egress/<profile>/...` must keep the query string, stream the response without buffering, pass the status
   and `retry-after` through, and drop any credential header from the aux before injecting the key.
2. T026: build models with the real `baseUrl`, pass `fetch: makeSocketFetch(coreSocket, profile)` and the placeholder
   `apiKey`, and classify errors from the `errorMessage` prefix plus `reason` (`aborted` vs `error`).
3. pi-ai's own transient-error classifier already matches `terminated`, `429` and `5xx`. Reuse it rather than duplicate it.
