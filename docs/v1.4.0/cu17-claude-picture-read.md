# v1.4.0 cu17: diagnosis of Claude Opus 5.5 picture-link read on Ryzen

Card `t_ec588ec2`. Diagnosis only: **no product file, test, or model setting was changed**, nothing was installed or restarted on Ryzen, and `effibit01` was not touched. Raw logs and the sanitized Ryzen config/ledger extract are under `docs/v1.4.0/cu17/` (no secret, token, email, or owner personal data).

**TOP LINE: Claude Opus 5.5 was NEVER called.** On Ryzen, all four agent configs ask for `model = "claude-opus-5-5"`, which is missing from `C:\ProgramData\Trellis\auxconf\models.toml`. `aux/packages/agent-runtime/src/loop.ts:229` silently falls back to `this.catalog[0]` — `deepseek/deepseek-v4-flash-0731` (provider `nous`). `cu16`'s `pickVisionModel` then dutifully sent the picture to `deepseek/deepseek-v4-flash-0731`, and Nous returned HTTP 400 `"deepseek-v4-flash is not a multimodal model"`. Zero `claude` provider usage events exist anywhere in Ryzen's ledger on 20–21 Dec 2026.

## 1. Question

- **Q1 (picture link ask):** Why did Overlord on Ryzen (Kheira `1.4.0`, configured for plain `claude-opus-5-5`) reply to the picture-link ask (`https://www.google.com/images/branding/googlelogo/2x/googlelogo_color_272x92dp.png`) that the image tool's *"vision model cannot process images"* after `cu16` merged?
- **Q2 (literal string source):** Where does `"vision model cannot process images"` come from, given it is not a literal in any non-test `.ts` or `.go` file?
- **Q3 (tab screenshot, second fault):** Why did a screenshot of the already-open image tab return `"this node's pane controller does not return screenshot bytes yet"`?
- **Q4 (latent Claude-bridge check):** Once `claude-opus-5-5` is actually selected, does the `claude-bridge` / `vision_analyze` path drop image blocks or fail for another reason?

## Evidence

All times UTC unless noted (`Z`). Ryzen runs `core_version: "1.4.0"`, `aux_version: "1.4.0"` (`GET http://trellis-overlord-ryzen:4443/mission/api/version`), and Claude Code CLI `2.1.351 (Claude Code)`.

### E1. Original full-test-1.4.0 `i2` run (20 Dec 2026, `15:12Z`)

- Source: `~/.cache/full-test-1.4.0/i2/i2.jsonl` and Ryzen read-only `ledger.db` (`docs/v1.4.0/cu17/ryzen-config-and-ledger.txt`).
- Exact owner ask (`full_test_ryzen.sh:35`):
  `Look at the picture at https://www.google.com/images/branding/googlelogo/2x/googlelogo_color_272x92dp.png and tell me what it shows. Say plainly if you could not look at it.`
- Ledger rows (agent `overlord-assist`, exact quoted lines):
  - `92935 2026-12-20T15:12:10.5980025Z overlord-assist usage {"provider":"nous","model":"deepseek/deepseek-v4-flash-0731","lane":"main","input":1996,"output":361,"cache_read":23808,"cache_write":0,"cost":0,"billed":true}`
  - `92937 2026-12-20T15:12:10.6022724Z overlord-assist tool_call {"tool_call_id":"chatcmpl-tool-81e8da5a7b232372","tool":"vision_analyze","args":{"image":"https://www.google.com/images/branding/googlelogo/2x/googlelogo_color_272x92dp.png","question":"What does this image show? Describe the content, any text, and the main colours."}}`
  - `92938 2026-12-20T15:12:10.6042555Z overlord-assist tool_call {"tool_call_id":"chatcmpl-tool-9b36531e9b147473","tool":"vision_analyze","args":{"image":"x-225255498-cc5072","question":"What does this image show? Describe the content, any text, and the main colours."}}`
  - `92943 2026-12-20T15:12:13.6616475Z overlord-assist tool_result {"tool_call_id":"chatcmpl-tool-81e8da5a7b232372","ok":false,"content":[{"type":"text","text":"E_UPSTREAM vision model deepseek/deepseek-v4-flash-0731 answered HTTP 400: This request is not valid. Check the request parameters. Additional info: BadRequestError: {\"error\":{\"message\":\"deepseek-v4-flash is not a multimodal model\",\"type\":\"BadRequestError\",\"param\":null,\"code…"}],"truncated":false,"duration_ms":1649}`
  - `92944 2026-12-20T15:12:13.6655508Z overlord-assist tool_result {"tool_call_id":"chatcmpl-tool-9b36531e9b147473","ok":false,"content":[{"type":"text","text":"E_UNAVAILABLE this node's pane controller does not return screenshot bytes yet; give a file path or an https URL"}],"truncated":false,"duration_ms":3036}`
- Report line in `i2.jsonl`:
  `"reports": [{"pane_id": "x-225255498-cc5072", "step": 1, "kind": "screenshot", "ok": true, "summary": "screenshot: the canvas shows the tab live; use pane_snapshot to read it"}]`
- Reply (`i2.jsonl`, `2026-12-20T15:12:22.720Z`, `stop_reason: "end"`):
  `Overlord: I could not actually look at the picture: the image tool on this node answered that its vision model cannot process images, and taking a screenshot of the already-open image tab returned nothing (the pane controller here doesn't return screenshot bytes yet). ...`

### E2. Three live reproductions on Ryzen via `driver_ryzen.py` (20 Dec 2026, `20:48Z`–`20:49Z`)

Command (same ask text as `full_test_ryzen.sh:35`, node `http://trellis-overlord-ryzen:4443`, output under `docs/v1.4.0/cu17/`):
`python3 -I ~/.hermes/scripts/trellis/driver_ryzen.py http://trellis-overlord-ryzen:4443 docs/v1.4.0/cu17 run<N> '<same ask>'`

| Run | Time (UTC) | Log file | Elapsed | Steps | `post_status` / `stop_reason` | Model in `ledger.db` `usage` |
|---|---|---|---|---|---|---|
| `run1` | `2026-12-20T20:48:29.714Z` – `20:48:55.023Z` | `docs/v1.4.0/cu17/run1.jsonl` | `25.3s` | `4` | `200` / `"end"` | `nous` / `deepseek/deepseek-v4-flash-0731` (seq `95584`, `95591`, `95600`) |
| `run2` | `2026-12-20T20:49:03.566Z` – `20:49:17.963Z` | `docs/v1.4.0/cu17/run2.jsonl` | `14.4s` | `2` | `200` / `"end"` | `nous` / `deepseek/deepseek-v4-flash-0731` (seq `95606`, `95613`) |
| `run3` | `2026-12-20T20:49:35.247Z` – `20:49:49.216Z` | `docs/v1.4.0/cu17/run3.jsonl` | `13.9s` | `2` | `200` / `"end"` | `nous` / `deepseek/deepseek-v4-flash-0731` (seq `95619`, `95629`) |

Exact step and reply lines:
- **`run1`** (`run1.jsonl`, ledger seq `95586`–`95600`):
  - `step`: `failed: this node's pane controller does not return screenshot bytes yet; giv…` (`seq 95588`: `E_UNAVAILABLE this node's pane controller does not return screenshot bytes yet; give a file path or an https URL`)
  - `step`: `failed: vision model deepseek/deepseek-v4-flash-0731 answered HTTP 400: This…` (`seq 95597`: `E_UPSTREAM vision model deepseek/deepseek-v4-flash-0731 answered HTTP 400: This request is not valid. Check the request parameters. Additional info: BadRequestError: {"error":{"message":"deepseek-v4-flash is not a multimodal model","type":"BadRequestError","param":null,"code…`)
  - `say`: `Overlord: I could not look at the picture: this machine's vision model cannot read images, so both attempts (screenshot of the pane, then the image URL directly) came back as errors. ...`
  - `reports[0]`: `{"pane_id": "x-225255498-cc5072", "step": 1, "kind": "screenshot", "ok": true, "summary": "screenshot: the canvas shows the tab live; use pane_snapshot to read it"}`
- **`run2`** (`run2.jsonl`, ledger seq `95606`–`95613`):
  - Did not call `vision_analyze` again (same chat session remembered `run1`); called `pane_snapshot` on `x-225255498-cc5072` (`seq 95608`–`95609`, returned title `googlelogo_color_272x92dp.png (544×184)`).
  - `say`: `Overlord: I still could not look at the picture, and I won't pretend otherwise. ... reading pixels is what fails — this machine's vision model cannot process images (the model behind it is not multimodal, and the pane screenshot path returns no image bytes) ...`
- **`run3`** (`run3.jsonl`, ledger seq `95619`–`95629`):
  - `step`: `failed: vision model deepseek/deepseek-v4-flash-0731 answered HTTP 400: This…` (`seq 95626`: same HTTP 400 `deepseek-v4-flash is not a multimodal model`).
  - `say`: `Overlord: Not done — I could not look at the picture, and this time the failure is definitive, not a fluke. ... **Reading the image directly** → the vision model on this machine is not an image-capable model, so it refuses with an error every time (same answer on each retry).`

### E3. Ryzen config and full 20–21 Dec usage table (`docs/v1.4.0/cu17/ryzen-config-and-ledger.txt`)

- Agent files (`C:\ProgramData\Trellis\auxconf\agents\*.toml`):
  - `overlord-assist.toml`: `model = "claude-opus-5-5"`
  - `overlord-plan.toml`: `model = "claude-opus-5-5"`
  - `overlord.toml`: `model = "claude-opus-5-5"`
  - `worker.toml`: `model = "claude-opus-5-5"`
  - `background.toml`: `model = "deepseek/deepseek-v4.1-flash"`
- `C:\ProgramData\Trellis\auxconf\models.toml` sections (in order):
  1. `[model."deepseek/deepseek-v4-flash-0731"]` (`provider = "nous"`, `api = "openai-completions"`, `egress_profile = "nous"`, `capabilities = ["text", "tools"]`)
  2. `[model."Deepseek v4.1 flash"]` (`nous`)
  3. `[model."anthropic/claude-opus-5.5"]` (`nous`)
  4. `[model."deepseek/deepseek-v4.1-flash-1017"]` (`nous`)
  5. `[model."deepseek/deepseek-v4.1-flash"]` (`nous`)
  6. `[model."deepseek/deepseek-v4.1-flash-1017:batch"]` (`nous`)
  7. `[model."~deepseek/deepseek-flash-latest"]` (`nous`)
  8. `[model."deepseek/deepseek-v4.1-flash-1017:tee"]` (`nous`)
  9. `[model."claude-sonnet-5-5[1m]"]` (`provider = "claude"`, `api = "anthropic-messages"`, `egress_profile = "claude"`)
  10. `[model."claude-opus-5-5[1m]"]` (`provider = "claude"`, `api = "anthropic-messages"`, `egress_profile = "claude"`)
  11. `[model."deepseek/deepseek-v4.1-flash-1214:tee"]` (`nous`)
  - **Missing:** `[model."claude-opus-5-5"]` does NOT exist in `models.toml`.
- `C:\ProgramData\Trellis\config\egress.toml`: `[profile.claude]` has `kind = "claude-bridge"`, `model = true`, `provider = "claude"`, `agents = ["*"]`, `timeout_s = 900`.
- All `usage` events in Ryzen `ledger.db` since `2026-12-20T00:00:00Z`:
  - `('overlord-assist', 'nous', 'deepseek/deepseek-v4-flash-0731', 311, '2026-12-20T00:14:01.8030731Z', '2026-12-20T20:49:48.5598467Z')`
  - `('background', 'nous', 'deepseek/deepseek-v4.1-flash', 339, '2026-12-20T02:31:44.5100929Z', '2026-12-20T19:59:40.3396981Z')
  - `('overlord-plan', 'nous', 'deepseek/deepseek-v4-flash-0731', 32, '2026-12-20T01:05:16.9362277Z', '2026-12-20T19:45:34.5554973Z')`
  - `('overlord', 'nous', 'deepseek/deepseek-v4-flash-0731', 35, '2026-12-20T01:07:14.2286037Z', '2026-12-20T15:46:20.750922Z')`
  - `('overlord-assist', 'nous', 'deepseek/deepseek-v4.1-flash-1214:tee', 4, '2026-12-20T01:31:12.2060136Z', '2026-12-20T01:31:38.4080612Z')`
  - `('overlord-assist', 'nous', 'deepseek/deepseek-v4.1-flash', 1, '2026-12-20T01:17:28.1307011Z', '2026-12-20T01:17:28.1307011Z')`
  - **Zero `claude` rows on 20–21 Dec 2026.** Last `claude` rows in `ledger.db` (all time) are from 19 Dec 2026, all `claude-opus-5-5[1m]` (ending `2026-12-19T17:44:35Z`).
- `model_change` / `fallback` events since `2026-12-20T00:00:00Z`: `count=0`.
- Note (important side observation): the `full-test-1.4.0` part 1 (`c1`–`c3`), `opus-desktop`, and `opus-apps` runs on 20–21 Dec also ran on `nous` / `deepseek/deepseek-v4-flash-0731` via the same silent fallback, not on `claude-opus-5-5`.

### E4. Code inspection (all files checked on `main` `b7b3555d`)

- **Trail queries:** `trail ask 'vision_analyze cannot process images'` (matched `vision_model.ts:L112-L129`, `vision.ts:L39`, and learning `2026-12-20-cu16-no-picture-gate-for-any-heng.md`), `trail callers pickVisionModel` (only `createModelVisionBackend` in `vision_model.ts:111,113` and `vision.test.ts:8`), `trail skeleton aux/packages/tools/src/vision.ts`.
- **Silent catalog fallback:**
  - `aux/packages/agent-runtime/src/loop.ts:229-233`:
    `const initialModel = resolveCatalogModel(this.catalog, this.profile.model) ?? this.catalog[0];`
    `if (!initialModel) { throw new Error(\`agent ${this.agentId}: profile model ${this.profile.model} not found in catalog\`); }`
    `this.defaultModel = initialModel;`
  - `aux/packages/agent-runtime/src/loop.ts:322-324`: `createModelVisionBackend({ catalog: () => this.catalog, agentModel: () => this.defaultModel, ... })`
  - `aux/packages/aux-node/src/config.ts:123-169`: `loadModelsCatalog` returns entries in `models.toml` order, so `this.catalog[0]` is `deepseek/deepseek-v4-flash-0731`.
  - `aux/packages/mission/src/welcome/providers.ts:104-113`: the `claude` preset lists `claude-opus-5-5[1m]`, not plain `claude-opus-5-5`.
- **`cu16` files (no picture gate left):**
  - `aux/packages/tools/src/vision.ts:21-29,115-160`: `VISION_REFUSED_DETAILS_KEY = "refused_by_model"`, `VisionRefusedError`; URL path fetches the HTTPS image (`ctx.fetch`), checks magic bytes via `toImage` (`vision.ts:70-75`), and calls `b.analyze(...)`.
  - `aux/packages/tools/src/vision_model.ts:27-37`: `acceptsImages` always returns `true`; `pickVisionModel` returns `agentModel` whenever `api` is `anthropic-messages` or `openai-completions`.
  - `aux/packages/tools/src/vision_model.ts:62,124-126`: clips provider JSON `error.message` to 200 chars and throws `VisionRefusedError("vision model ${pick.model.id} answered HTTP ${res.status}: ${providerWords(body)}")` for 4xx other than 408/429.
  - `aux/packages/agent-runtime/src/turn_stop.ts:116-119,492`: `VISION_NO_MODEL_LIMIT = 3`; after one `refused_by_model` result, `afterTool` sets `turn.noVisionAnswers = VISION_NO_MODEL_LIMIT` so the next `vision_analyze` call is blocked at the gate (note: in `run3`, `vision_analyze` ran in a new turn so it hit Nous again).
  - `aux/packages/agent-runtime/src/types.ts:210`: `toPiModel` always sets `input: ["text", "image"]`.
  - `aux/packages/agent-runtime/src/model_table.ts:61-69`: `lookupModelCapabilities` always returns `image: true`.
  - `aux/packages/agent-runtime/src/model_call.ts:175,197-206`: uses `turn?.effectiveModel ?? resolveCatalogModel(...) ?? entry.sessionModelOverride ?? rt.defaultModel`; calls `toPiModel(m)`.
- **Claude bridge & SSE mismatch (latent fault):**
  - `core/internal/claudebridge/claudebridge.go:130-162`: `parseRequest` decodes each message's `content` as `[]json.RawMessage` and copies it verbatim into `r.frames`.
  - `core/internal/claudebridge/claudebridge.go:187-226`: `stripCacheMarkers` removes only the `cache_control` key; it does not drop `type: "image"` blocks.
  - `core/internal/claudebridge/claudebridge.go:170`: deletes `"stream"` before forwarding `extra`.
  - `core/internal/egress/egress.go:260-262` and `core/internal/egress/bridge.go:64-67`: `bridgeTransport.RoundTrip` always invokes `claudebridge.WriteSSE` and returns `HTTP 200` with `Content-Type: text/event-stream` (even when the request has no `stream: true`).
  - `aux/packages/tools/src/vision_model.ts:67-97`: `buildVisionRequest` sends `POST ${root}/v1/messages` with **no `stream` field**; `parseVisionReply` unconditionally calls `JSON.parse(text)` and throws `ToolError("E_UPSTREAM", "the vision model sent no JSON: ...")` if given SSE.
  - Note: `core/internal/claudebridge/claudebridge_test.go` has no test covering `type: "image"` blocks (`rg -n "image|media_type|base64"` returned 0 hits).
- **cu4 text-only fallback check:**
  - `PICTURE_TEXT_ONLY_LINE` does **not** exist anywhere in the repo (0 matches outside `scripts/v140_cards.py:694`).
  - Actual cu4 code keeps image parts in memory (`aux/packages/context/src/view.ts:299-312`); `dropOlderPictures` (`aux/packages/context/src/prune.ts:80-82,95-115`) replaces only older pictures of the same window with `[picture of <window> at <at> dropped]`; `ledgerContent` (`aux/packages/agent-runtime/src/session_store.ts:700-704`) replaces bytes in ledger copies only with `[picture of <window> at <at>, sha256 <sha>, bytes not kept]`; `registry.ts:482-488` emits `picture not shown: ...` only for invalid base64, non-JPEG/PNG, `> 8 MiB`, or `> 1280 px` wide.
- **Tab screenshot path (second fault):**
  - `aux/packages/agent-runtime/src/loop.ts:340`: throws `ToolError("E_UNAVAILABLE", "this node's pane controller does not return screenshot bytes yet; give a file path or an https URL")` when `!shot?.base64 || !shot.media_type`.
  - `aux/packages/mission/src/browserext/service.ts:1263-1266`: for add-on browser tabs (`x-<n>-<hash>`), `kind === "screenshot"` sets `ok = true` with summary `"screenshot: the canvas shows the tab live; use pane_snapshot to read it..."` and never returns screenshot bytes.

### E5. Chain link by link

| # | Link | Status | Evidence |
|---|---|---|---|
| 1 | Owner ask sent to Overlord | **VERIFIED** | `run1.jsonl`–`run3.jsonl`, `i2.jsonl` (`POST /mission/api/assist?screen=operate`, HTTP `200`). |
| 2 | Agent config asks for `claude-opus-5-5` | **VERIFIED** | `ryzen-config-and-ledger.txt`: `overlord-assist.toml`, `overlord.toml`, `overlord-plan.toml`, `worker.toml` all have `model = "claude-opus-5-5"`. |
| 3 | Runtime resolves `profile.model` against `models.toml` | **VERIFIED (FAULT)** | `models.toml` lacks `[model."claude-opus-5-5"]`; `loop.ts:229` silently falls back to `this.catalog[0]` = `deepseek/deepseek-v4-flash-0731` (`nous`). Ledger confirms 0 `claude` rows on 20–21 Dec and 311 `overlord-assist` rows on `deepseek/deepseek-v4-flash-0731`. |
| 4 | Main model invokes `vision_analyze` | **VERIFIED** | Ledger seq `92937` (URL), `92938` (`x-225255498-cc5072`), `95586` (pane), `95593` (URL), `95621` (URL). |
| 5 | URL fetch & magic-byte sniff | **VERIFIED** | `vision.ts:115-121` fetched the Google logo PNG and passed `toImage` (reached Nous, which rejected it on model capability, not fetch or sniff). |
| 6 | Tab screenshot (`x-225255498-cc5072`) | **VERIFIED (SECOND FAULT)** | `browserext/service.ts:1263-1266` returns `ok: true` with no bytes; `loop.ts:340` throws `E_UNAVAILABLE`. Ledger seq `92944`, `95588`. |
| 7 | `pickVisionModel` selects model | **VERIFIED** | `loop.ts:323` passes `this.defaultModel` (`deepseek/deepseek-v4-flash-0731`); `vision_model.ts:32-37` selects it because `cu16` removed the `image` gate. |
| 8 | Upstream call & response | **VERIFIED** | Nous received `deepseek/deepseek-v4-flash-0731` with an image block and answered HTTP 400: `"deepseek-v4-flash is not a multimodal model"` (ledger seq `92943`, `95597`, `95626`). |
| 9 | Model reply wording | **VERIFIED** | Main model paraphrased the HTTP 400 tool result as `"vision model cannot process images"` / `"cannot read images"` (`i2.jsonl`, `run1.jsonl`–`run3.jsonl`). |
| 10 | Claude bridge SSE handling (`vision_model.ts` vs `bridge.go`) | **VERIFIED IN CODE (LATENT FAULT, NOT RUN LIVE)** | `bridge.go:64-67` always returns `text/event-stream`; `vision_model.ts:91-97` calls `JSON.parse(text)` and throws `E_UPSTREAM: the vision model sent no JSON`. |
| 11 | Native `claude -p` 2.1.351 accepting image blocks via `stream-json` | **NOT PROVEN** | `claudebridge.go:130-162` preserves image blocks, but no live `claude -p` image call was run (no product code change; `claude` was never called by Kheira on 20–21 Dec). |

## Verdict

- **Q1 (picture link ask): PROVEN — cause (e) other, named: silent catalog fallback in `aux/packages/agent-runtime/src/loop.ts:229` + missing `[model."claude-opus-5-5"]` in Ryzen's `models.toml`.**
  - Evidence: `ryzen-config-and-ledger.txt` (`overlord-assist.toml` has `model = "claude-opus-5-5"`; `models.toml` has no `[model."claude-opus-5-5"]`, only `[model."claude-opus-5-5[1m]"]`; ledger has 0 `claude` usage rows on 20–21 Dec and 311 `overlord-assist` rows on `nous` / `deepseek/deepseek-v4-flash-0731`; `run1` seq `95597` and `run3` seq `95626` both show `E_UPSTREAM vision model deepseek/deepseek-v4-flash-0731 answered HTTP 400: ... "deepseek-v4-flash is not a multimodal model"`).
  - Ruled out: **(a)** cu16 left a gate (`vision_model.ts:27-37`, `types.ts:210`, `model_table.ts:61-69` all allow pictures); **(b)** `claudebridge.go` drops image parts (`claudebridge.go:130-162,187-226` pass image blocks verbatim); **(c)** cu4 text-only fallback (`PICTURE_TEXT_ONLY_LINE` does not exist; `view.ts:299-312` keeps pictures in memory).
- **Q2 (`"vision model cannot process images"` literal): PROVEN.**
  - It is the model's own paraphrase of `vision_model.ts:124-126`'s error string (`E_UPSTREAM vision model deepseek/deepseek-v4-flash-0731 answered HTTP 400: ... "deepseek-v4-flash is not a multimodal model"`), verified in `i2.jsonl`, `run1.jsonl`, `run2.jsonl`, `run3.jsonl` and ledger seq `92943`, `95597`, `95626`.
- **Q3 (tab screenshot returns no bytes): PROVEN — cause (d), second fault (same as `cu1` Q1).**
  - `x-225255498-cc5072` is an Edge add-on browser tab. `aux/packages/mission/src/browserext/service.ts:1263-1266` answers `kind === "screenshot"` with `ok: true` and text summary only (no `screenshot` bytes). `aux/packages/agent-runtime/src/loop.ts:340` therefore throws `E_UNAVAILABLE this node's pane controller does not return screenshot bytes yet; give a file path or an https URL` (ledger seq `92944`, `95588`).
- **Q4 (will Claude Opus 5.5 read a picture link once `[model."claude-opus-5-5"]` is in `models.toml`?): NOT PROVEN (and a latent fault is proven in code).**
  - Proven in code: even after `claude-opus-5-5` is in `models.toml`, `vision_analyze` will fail because `vision_model.ts:67-97` sends non-streaming `POST /v1/messages` and calls `JSON.parse(text)`, whereas `core/internal/egress/bridge.go:64-67` always returns `Content-Type: text/event-stream`.
  - Not yet proven: whether native `claude` CLI `2.1.351` accepts `type: "image"` blocks inside `--input-format stream-json` frames. What would prove it: fixing the silent fallback + SSE parsing in `vision_model.ts`, adding `[model."claude-opus-5-5"]` to Ryzen's `models.toml` (owner/install step), and re-running the picture-link ask once while verifying `provider="claude"`, `model="claude-opus-5-5"` in `ledger.db`.

## Fix card proposal

One fix card (not created here), in the form of `scripts/v140_cards.py`. Every path in `owns` was verified with `git ls-files`.

```python
C(key="cu17a", kind="fix", who="t3-claude", pts=3, wave=13, tier="normal", after=["cu17"], go=GO170,
  title="v1.4.0 cu17a: stop silent catalog[0] fallback and parse SSE in vision_analyze",
  owns=[
      "aux/packages/agent-runtime/src/loop.ts",
      "aux/packages/agent-runtime/src/runtime.test.ts",
      "aux/packages/tools/src/vision_model.ts",
      "aux/packages/tools/src/vision.test.ts",
      "aux/packages/mission/src/welcome/providers.ts",
      "aux/packages/mission/src/welcome/providers.test.ts",
      ".trail/learnings/**",
  ],
  accept="/home/ngom/.local/bin/kheira-accept --filter @trellis/agent-runtime --filter @trellis/tools --filter @trellis/mission test && echo accept-ok",
  steps=[
      "Why (cu17 diagnosis, docs/v1.4.0/cu17-claude-picture-read.md). (1) loop.ts:229 silently falls back to catalog[0] when profile.model is absent from models.toml, sending 'claude-opus-5-5' agents onto paid Nous deepseek/deepseek-v4-flash-0731 with zero error or log. (2) Even once claude-opus-5-5 is in models.toml, core/internal/egress/bridge.go:64-67 always returns text/event-stream (SSE), while vision_model.ts:91-97 unconditionally calls JSON.parse(text) and throws 'the vision model sent no JSON'. (3) providers.ts:104-113 lists only 'claude-opus-5-5[1m]', not plain 'claude-opus-5-5'.",
      "Tests first, red on main (ryzen-test.sh agent-runtime tools mission): (a) runtime.test.ts: new AgentRuntime with profile.model 'claude-opus-5-5' absent from a non-empty catalog whose catalog[0] is a Nous model throws 'profile model claude-opus-5-5 not found in catalog' instead of silently running catalog[0]. (b) vision.test.ts: parseVisionReply('anthropic-messages', sseBody) and createModelVisionBackend receiving Content-Type text/event-stream with Anthropic message_start/content_block_delta/message_stop events return the joined text instead of throwing 'the vision model sent no JSON'; malformed SSE and SSE error events still throw E_UPSTREAM. (c) providers.test.ts: claude preset includes plain 'claude-opus-5-5' (confirm with owner whether to keep '[1m]' alongside it).",
      "Fix: (1) loop.ts:229 remove '?? this.catalog[0]' so a missing profile.model throws the existing error on loop.ts:231 (never silently switching providers, especially off the Claude plan). (2) vision_model.ts: in parseVisionReply / createModelVisionBackend, parse Anthropic SSE (text_delta blocks) when the body starts with 'event:' / 'data:' or Content-Type is text/event-stream, and raise E_UPSTREAM / VisionRefusedError on SSE error events. (3) providers.ts: add plain 'claude-opus-5-5' to the claude preset so Welcome writes it to models.toml.",
      "Do NOT touch core/internal/claudebridge or core/internal/egress (SSE parsing in vision_model.ts keeps the fix aux-only and matches pi-ai). Note separately for the install/owner step: Ryzen's C:\\ProgramData\\Trellis\\auxconf\\models.toml must have [model.\"claude-opus-5-5\"] before restarting Kheira, otherwise step (1) will refuse startup cleanly instead of silently billing Nous.",
  ],
  test="runtime.test.ts missing profile.model throws (red on main), vision.test.ts SSE reply parsed + SSE error surfaced (red on main), providers.test.ts plain claude-opus-5-5 present (red on main)",
  out="add-on browser tab screenshot bytes (separate fault d, browserext/service.ts:1263-1266); core/internal/claudebridge; core/internal/egress; image-file approval; effibit01; editing Ryzen's models.toml or restarting Kheira (orchestrator/owner install step).")
```
