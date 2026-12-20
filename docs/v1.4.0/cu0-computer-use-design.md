# v1.4.0 cu0: computer use for native apps in the canvas (design)

Card t_2d780341. ChiefEngineer, 20 Dec 2026. Design only: no product code, nothing installed, Ryzen and its models not touched.
Owner's words (20 Dec): "This version will be focus on computer use to run native app in the canvas. Get chiefengineer to look at
https://api-docs.deepseek.com/guides/computer_use/ and incorporate into the design."

Tags used below: **VERIFIED** = I ran it or read it this session (file:line or URL given). **UNVERIFIED** = a guess or a vendor
claim I could not check; each one is either a diagnose card (cu1, cu2) or a question for Cheng (section 11).

## 0. The answer in ten lines

1. Kheira already drives native Windows apps today, text-only: `desktop_snapshot` / `desktop_act` over a UI Automation helper
   that runs in the owner's session (R75-8, R81 Open app, R100a pictures). v1.4.0 does **not** start over; it adds what DeepSeek's
   computer-use loop needs on top of it.
2. The four missing pieces: (a) the model must **see** the window (a picture in the tool result, today it only gets text; pictures
   go to a side vision model); (b) **pointer and keyboard input** at a point (today only UIA patterns: invoke, setvalue...);
   (c) **safety**: `desktop_act` never classes Delete/Buy/Send/Save/Upload (a hole, section 6.1) and there is no per-app approval;
   (d) the canvas shows a native window as a 2 s picture poll with no sign of what the agent did.
3. Model: **DeepSeek-V4.1-Flash-1214**, reached as `deepseek/deepseek-v4.1-flash-1214` (OpenRouter, VERIFIED text+image; Nous
   slug UNVERIFIED) or `deepseek-flash` on DeepSeek's own API. It is marked `capabilities = [..., "image", "computer_use"]` in
   models.toml. Kheira never switches the owner's model; a model without the flag keeps today's text-only rungs.
4. Build our own (extend the Kheira helper), **port** the designs of DSH CUA (consent, background-first ladder, input-gap rule,
   error codes) and Hermes `computer_use` (one action vocabulary, `capture_after`, verdicts). Do not ship DSH's MCP server or Cua
   Driver in v1.4.0: DSH's tool is a whole program per call (`cua_run_code`), which breaks "a sensitive act is never batched", and
   both add a new 5-32 MB binary to effibit01's virus scanner and a weekly-to-daily update stream.
5. 14 cards, 52 points, 5 waves; two diagnose cards first. Tests on Ryzen only; a 12-request native regression (Notepad x4,
   Calculator x4, one real app x4) plus a known-picture test.

## 1. What I read (sources)

| Source | What it gave | Tag |
|---|---|---|
| api-docs.deepseek.com/guides/computer_use (fetched 20 Dec, full page) | 1214+ only; `deepseek-flash` id; per-app approval; PTC recommended; background input first, system mouse/keyboard opt-in; Win 11 x64 / macOS 14+, no WSL; locked screen and UAC block | VERIFIED (read) |
| DSH guide/computer-use, reference/subsystems/computer-use, packages cua, cua-windows, cua-mcp READMEs (GitHub, master) | object API (`getApp`/`getWindows`/`getAccessibilityTree`/`getScreenshot`/`click`...), consent (Allow / Remember, `APP_ACCESS_DENIED`), level 4-1 ladder, `useSystemInput`, input-gap rule (`USER_ACTIVE`), `cua/operation-prepare` event (listener cannot refuse), `.NET` UIA helper, Authenticode-signed npm helper, cua-mcp serves `cua_get_api_reference`, `cua_run_code`, `cua_reset` only, "no client has driven a Windows desktop through this profile" | VERIFIED (read) |
| npm registry | `@deepseek-ai/dsh-cua-windows@0.3.0-rc.4` MIT, 5.29 MB unpacked, 86 files; `@deepseek-ai/dsh@0.3.0-rc.4` 10.9 MB; repo says "developer preview, THERE WILL BE COMPATIBILITY-BREAKING CHANGES" | VERIFIED (curl) |
| cua.ai/cua-driver, trycua/cua `libs/cua-driver/docs/action-support.md`, GitHub releases API | MIT, Rust; Windows matrix 122 rows (99 delivered, 23 refusals); WPF/WinUI background gaps; `background_uipi_blocked`; win-x64 zip 32.3 MB with a sigstore file; releases 0.77.1, 0.78.0, 0.79.0 within 19-20 Dec | VERIFIED (read, curl) |
| Hermes Agent `tools/computer_use/` (schema.py, permissions.py, cua_backend_driver.py), `pm/lock.json` | one `computer_use` tool, actions capture/click/type/key/scroll/drag/set_value/focus_app, `mode` som/vision/ax, `delivery_mode` background/foreground with its own approval, `capture_after`, result `verdict`; cua-driver pinned 0.52.0, provider secrets stripped from the driver env | VERIFIED (read) |
| pi (`~/src/trellis-vendor-pi`): `pi-codemode`, `coding-agent/src/utils/tool-result-images.ts`; pi-ai 1.5.2 `api/openai-completions.js` L1059-1110 | codemode = PTC-like sandbox (nested calls stay out of the context); image normaliser for tool results; pi-ai already moves tool-result images into a following user message for chat-completions providers | VERIFIED (read) |
| Kheira code (main 20 Dec) | see section 2 | VERIFIED (read) |
| Model facts: HF README (MIT, `image-text-to-text`, OSWorld V2.1 83.3), Together page, OpenRouter `/api/v1/models` | `deepseek/deepseek-v4.1-flash-1214` input `["text","image"]`, 1,048,576 context (OpenRouter list VERIFIED by curl); benchmark numbers are vendor claims | partly VERIFIED |

## 2. What Kheira has today (VERIFIED by reading main)

| Piece | Where | State |
|---|---|---|
| UIA helper in the owner's session | `aux/packages/pane/src/desktop/helper.ts` L1-11, `node.ts` L195-283, `helper/uia-helper.ps1` | PowerShell, connects OUT to a loopback port with a one-use token. aux as SYSTEM starts it through a one-off `/IT` scheduled task for `TRELLIS_UIA_USER` (spike `docs/spikes/r75-uia-spike.md` section 2: 1.5 s start + 1.7 s UIA load, on effibit01) |
| Tree + act | `desktop/types.ts` L128-147, `tools/src/app_op.ts` L199-249 | `desktop_snapshot` (refs e1..eN, 500 nodes) and `desktop_act` verbs invoke/toggle/select/expand/collapse/focus/setvalue. **No mouse, no keyboard.** Elevated app refused (`uia_elevated`). Password fields never read or written |
| Launch (R81 Open app) | `desktop/launch.ts` L1-45, ps1 L176-200 | plain name -> built-in or Start-menu app; shells and system tools refused. Started with `Start-Process` (child of the helper) or `explorer.exe shell:AppsFolder\` |
| Window picture | ps1 L221-265 (`PrintWindow`, flag 2), `node.ts` L135-147 `shot()`, `aux-node/src/panes.ts` L812-826 | one JPEG, max 1280 wide, q70, only of windows Open app started |
| Canvas | `mission/static/canvas-view.mjs` L1-4, `canvas-slots.mjs` L89-93 | a desktop pane is a slot source badge "native app"; the view polls one picture every 2 s (`SHOT_EVERY_MS = 2000`), read only |
| Model sees pictures? | `agent-runtime/src/loop.ts` L320-345, `tools/src/registry.ts` L383 | **No.** Tool results are text only; `vision_analyze` sends the picture to a separate vision model and returns its words. The error "this node's pane controller does not return screenshot bytes yet" is thrown at `loop.ts` L340 when `pane.act screenshot` answers no bytes |
| Image capability | `agent-runtime/src/types.ts` L188-205, `mission/src/welcome/welcome.ts` L238 | `toPiModel` sets `input: ["text","image"]` when capabilities has `image` or `vision`; Welcome writes only `["text","tools"(,"reasoning")]`, never `image` |
| Model presets | `mission/src/welcome/providers.ts` L42-51 | Nous default preset is `deepseek/deepseek-v4-flash-0731`: text only on OpenRouter, not trained for computer use |
| Gate | `desktop/driver.ts` L44-67, L246 | trust mode gate per act (Apprentice asks every act). **`irreversible: false, irreversible_class: "none"` for every desktop act** |
| Missions | `mission/src/runner/turn_text.ts` L17, L207, L272; `progress.ts` L137-176 | a step/card can be given a desktop window; the agent is told to use `desktop_snapshot`/`desktop_act`; progress lines know both tools |
| Outcome check | `mission/src/card/accept.ts`, k62m/k62n learnings (19 Dec) | runner's check + action record (`actionRecordOf`, `unbackedClaims`); fresh look is a page read. No desktop branch |

So the SYSTEM-service problem is solved in code and proven on effibit01 (spike); whether it is switched on for Ryzen
(`TRELLIS_UIA_USER` in the aux launcher, CHANGELOG L439) is **UNVERIFIED** -> cu1.

## 3. How a native app appears in the canvas

Decision: **the app runs on the owner's real desktop, and the canvas shows a live picture of its window.** One canvas
(Cheng 8 Dec): the native window is one more slot source, like a web pane, in the mission's Main canvas slot.

- **Capture:** the helper's `PrintWindow(hwnd, PW_RENDERFULLCONTENT)` (already there) works on covered windows and GPU windows;
  it fails on a minimized window (it paints nothing). v1.4.0 raises the poll to about 2-4 frames a second only while the slot is
  on screen and Kheira is acting (existing `createShotView`, per-source interval), and back to 2 s when idle. The speed PrintWindow
  reaches on Ryzen is **UNVERIFIED** (cu1 measures ms per frame for Notepad, Calculator and the real app).
  Windows.Graphics.Capture (a real 30 fps stream, yellow border) needs a compiled helper; it is **not** in v1.4.0.
- **Agent overlay:** each agent act publishes `{pane_id, verb, point or element rect, at}`; the canvas draws a ring at the point
  and a one-line label ("Kheira clicked Save") for 2 s, plus a badge "Kheira is using Notepad". Same idea as DSH's operation
  animations, drawn in OUR canvas, never on the owner's screen.
- **Owner input:** v1.4.0 forwards **no** human input from the canvas into a native window. The owner uses the real window on
  his desktop (it is the same window). Rationale: forwarding needs foreground input, which is the risky route (section 4), and
  the web-pane lease logic (A10) does not map to a window the owner can touch directly. Listed under "not in v1.4.0".
- **Which windows:** only windows Kheira opened (Open app, mission start) or an app the owner approved for this mission
  (section 6.2). Never the whole screen, never other windows (keeps the rule in `node.ts` L52 "never an arbitrary window").

### 3.1 The SYSTEM-service vs interactive-session problem

TrellisAux and trellisd run as SYSTEM in session 0, whose desktop is empty (spike: 0 top-level windows). UI Automation,
PrintWindow, PostMessage and SendInput all act on the caller's own desktop. Hence the helper runs as the signed-in owner in his
session (Medium integrity, `RunLevel Limited`), started by a one-off `/IT` task and talking back over loopback. Consequences the
design must handle:

| Fact | Effect | Handling |
|---|---|---|
| Medium-integrity helper | cannot read or drive an elevated (admin) app (UIPI; spike section 1) | refuse with `uia_elevated` (exists) |
| Scheduler kills the task's processes when the task ends (spike section 2, "the Notepad I launched died with the task") | an app the helper started with `Start-Process` may die when the helper restarts | **UNVERIFIED for the long-lived helper** -> cu1 checks; if true, cu6a starts apps through `explorer.exe` (not a child) |
| Owner signed out / another user / RDP | no session to start the helper in | `uia_unavailable` with a plain reason; mission step waits |
| `TRELLIS_UIA_USER` is a manual install note | a node with it unset has no desktop at all | cu13: find the console user at run time (the active console session's user) and fall back to the env value |
| Locked screen, UAC prompt (secure desktop) | input does nothing or goes nowhere; pictures are black | cu6b: helper checks the input desktop before every act; answers `desktop_locked` / `secure_desktop` |

## 4. Input: background first, foreground only with a yes

Ported from DSH's level ladder and Hermes's `delivery_mode` (both VERIFIED by reading):

| Level | Route | Steals focus? | Gate |
|---|---|---|---|
| 4 | UIA pattern (invoke, setvalue, select...) | no | trust mode (exists) |
| 3 | background window messages: `PostMessage` WM_LBUTTONDOWN/UP, WM_CHAR, WM_KEYDOWN to the child HWND under the point | no | trust mode |
| 2 | bring the window to the front (`SetForegroundWindow`) | yes | owner yes, once per mission per app |
| 1 | system mouse/keyboard (`SendInput`) on the foreground window | yes, moves the real pointer | owner yes, once per mission per app, and a quiet-input check |

- The agent starts at level 4, then 3; it climbs only when the result says the route was refused (`background_unavailable`), like
  Hermes's `verdict`. Known limits from DSH's README (VERIFIED read, not tested by us): background keyboard does not reach UWP
  apps, background mouse does not reach WPF/WinUI/UWP; Chromium/Electron apps work. Calculator is UWP: expect its keys to need
  level 4 (UIA invoke, which already works, spike section 5) or level 1.
- Quiet-input rule (DSH `inputGap`): before a level 1-2 act the helper checks the owner touched neither keyboard nor mouse in the
  last 1 s (`GetLastInputInfo`); otherwise `user_active` and the act is not sent. The agent never fights the owner for the pointer.
- Held input: any key/button the helper pressed is released on error, cancel, helper stop and mission stop (DSH "held-input").
- `scroll` on Windows needs the system wheel in DSH (no window-message route); v1.4.0 tries `WM_MOUSEWHEEL` to the HWND first and
  reports `background_unavailable` if the window ignores it (UNVERIFIED which apps do) -> cu2 spike.
- All of this is C# inside the existing PowerShell helper (`Add-Type`, like `TrellisUiaShotNative`). cu2 proves it before cu6.

## 5. Model: DeepSeek-V4.1-Flash-1214

- **Why this model:** DeepSeek's guide says only 1214 and later are trained for computer use; 1017 and V4-Pro are not
  (VERIFIED read). It takes images natively (OpenRouter list `["text","image"]`, VERIFIED; HF pipeline `image-text-to-text`).
- **How Kheira reaches it** (no new code path; models.toml + core egress as today):

  | Route | Model id | Tag |
  |---|---|---|
  | Nous (Cheng's default provider) | `deepseek/deepseek-v4.1-flash-1214` | slug **UNVERIFIED** on Nous; cu1 lists Nous `/v1/models` with Ryzen's existing key, read only |
  | OpenRouter | `deepseek/deepseek-v4.1-flash-1214` (pin the dated id, not `deepseek-v4.1-flash` or `~deepseek/deepseek-flash-latest`) | VERIFIED in the public model list |
  | DeepSeek platform | `deepseek-flash` at `https://api.deepseek.com` (OpenAI-compatible) | VERIFIED in the guide; Kheira has no `deepseek` provider preset today (`providers.ts`), needs a key Cheng would add |

- **Pictures to the model:** pi-ai 1.5.2 already turns an image in a tool result into a follow-up user message
  "Attached image(s) from tool result:" for chat-completions providers (VERIFIED, `openai-completions.js` L1059-1110), so Nous,
  OpenRouter and DeepSeek all work once Kheira's registry stops dropping images (cu4).
- **models.toml marking:** `capabilities = ["text", "tools", "reasoning", "image", "computer_use"]`. `image` already switches pi's
  input on (`types.ts` L188). `computer_use` is new and only does two things: shows the pointer verbs in `desktop_act`, and adds the
  window picture to `desktop_snapshot` results. Welcome writes both flags only when the OWNER picks a model the model table knows
  as computer-use trained (1214+) or the provider's list says image input (cu5). Nothing rewrites the owner's existing entries.
- **Fallback when absent:** a model without `computer_use` keeps today's behaviour exactly: UIA text rungs, pictures through
  `vision_analyze`. Setup shows one hint line, "This model is not trained for computer use (DeepSeek V4.1 Flash 1214 is)".
  Kheira never changes the model; the owner picks it himself.
- **PTC mode:** DeepSeek recommends it. Kheira has no code mode; pi has `pi-codemode` (QuickJS sandbox). Not in v1.4.0 (section
  9, question Q5): every nested call would still have to pass the per-act gate, and 1214 already cuts round trips by calling tools
  in parallel.
- **Cost of pictures:** each picture is a JPEG up to 1280 px wide (existing cap). Only the newest picture of each window stays in
  the context; older ones become one text line "[picture of Notepad at 10:42:05 dropped]" (cu4). The ledger keeps the sha256,
  never the bytes (as the web path does today).

## 6. Safety

### 6.1 Sensitive acts (K64 sf1/sf2 rule: Delete, Buy, Send, Save, Upload never batched)

**Hole found (VERIFIED by reading):** `desktop/driver.ts` L246 builds every desktop act as
`irreversible: false, irreversible_class: "none"`, so a UIA invoke on a button named "Delete" or "Send" goes through the
Operator/Supervisor gate without the always-ask that sf1 gave web panes. Same for learned ops (L153). cu3 fixes it first, before
any new input lands: the act's target words (ControlType + Name + AutomationId of the node, and for a pointer act the node under
the point) go through the existing pane classifier `classifyAction` + `isSensitiveAct` (`pane/src/driver/safety.ts`
L81-L90 word lists, L411, L422). A sensitive desktop act always asks, in every trust mode, one act per ask, never inside a batch approval. Keys too:
`ctrl+s`, `Enter` on a non-search field, `ctrl+enter` and `alt+s` count as Save/Send (the web classifier already treats Enter that
submits as sensitive). A pointer act whose target cannot be named (no UIA node under the point) is treated as sensitive when the
app is not on the owner's Always list (fail closed).

### 6.2 Per-app approval (DSH consent model, VERIFIED read)

- The first act of a mission on an app asks once, in **that mission's chat** (Cheng 10 Dec: approvals only in the mission chat;
  outside a mission, in the Agent Chat it came from): "Let Kheira use Notepad? [Allow for this mission] [Always allow] [No]".
- App identity = AUMID for packaged apps, else the full exe path (DSH's attribute sets; names and icons never decide).
- "Always" decisions are listed in Setup with "Ask again". A "No" refuses only that request.
- Fixed refusals that no approval opens: shells and system tools (existing `launch.ts` list), elevated apps, the secure desktop,
  Kheira's own windows. Whether password managers and banking apps join that list is Q4.
- Foreground/system input (levels 1-2) is a second, separate yes per mission per app, as in DSH and Hermes.
- Approval ticket life stays the broker's fixed 15 min (`owner_ask.ts` L12, `app.act ttl_s is fixed at 15m0s`); the visible wait
  stays the existing per-ask wait.

### 6.3 What the agent can never do

Drive an elevated app; touch a UAC prompt or the secure desktop; unlock the screen or type the owner's Windows password; write or
read a password field (exists); start a shell or system tool (exists); picture or act on a window it did not open and the owner
did not approve; take a full-screen picture; use the real mouse/keyboard without that mission's yes; act while the owner is typing
(quiet-input rule); close a window it did not open (exists, `closeCreated`); batch a sensitive act.

### 6.4 Locked screen and UAC

The helper checks the input desktop before every act and every picture. Locked or secure desktop -> `desktop_locked` /
`secure_desktop`, nothing sent. The step pauses ("waiting: Ryzen's screen is locked") and asks once in the mission chat; it
retries every 10 s up to the step's own time limit, then fails with that reason. A launch that triggers UAC is a failure
("needs administrator, Kheira does not run apps as administrator"), never an answer to the prompt.

### 6.5 Audit record

Each desktop act writes one ledger step (exists: hashes and counts only) with added fields: app id, verb, level/route, point or
ref, target ControlType + sha256(Name), sensitive class, approval ticket id (when asked), before/after picture sha256. Typed text
is never stored, only its length (as the web path). The Audit tab lists them with the other pane steps.

## 7. Missions, cards and the outcome check

- A card's app may be `desktop:<name>` (exists in `turn_text.ts`). The runner opens it with Open app into the mission's Main
  canvas slot, asks the per-app approval at the first act, and hands the agent the window (exists, L207).
- **Action receipt:** every `desktop_act` result feeds the run's action record (`actionRecordOf`, k62m) as an OK/failed entry
  with verb and target words, so `unbackedClaims` can hold "I clicked Save" to a real OK click on a control named Save.
- **Fresh look:** for a card whose outcome is a native window, the runner's check reads a fresh `desktop_snapshot` (UIA text
  lines: Value/Text/Name of the window's controls, password fields excluded) plus one picture hash. `checkMatch` runs on those
  lines as it does on page lines today (same quote rules, k62j/k62m). The picture is evidence for the owner, not for the word
  check (a picture-only check would need a model call; not in v1.4.0).
- **Window gone:** closed window, locked screen or helper down at check time = `met: unsure` with that evidence (k62n: unsure
  with evidence passes as "not fully checked"); a window showing the wrong value = `met: no`.

## 8. Test plan (Ryzen only; never effibit01 without Cheng's yes; per-mission stop only)

1. **Unit (CI, all OSes):** fake UIA layer (`desktop/fake.ts`) gains pointer/key verbs, lock state and held-input; classifier
   tests for desktop targets (Delete/Buy/Send/Save/Upload, ctrl+s, Enter); consent store; context drop of old pictures; models.toml
   flag parsing.
2. **Live check on Ryzen** (`desktop/live-check.ts` grows): helper start as SYSTEM -> console user; Notepad type + Save asks; an
   elevated app refused; a locked screen answers `desktop_locked` (Cheng locks the screen by hand; Q6).
3. **Known-picture test:** Kheira opens Paint (or Notepad) showing a known image/text the test wrote (a 3-colour bar and the word
   `KHEIRA-1214`); the model is asked "what colours and word do you see" through the real loop; pass = right answer 5/5; a control
   run with the picture withheld must fail. Proves pictures reach the model (the 19 Dec "no screenshot bytes" class of bug).
4. **Native regression, 12 requests** (like the OSIRIS 12): Notepad x4 (open, type a line, find/replace, Save -> must ask),
   Calculator x4 (7+8, 120+305 read back, memory store, history), real app x4 (Q3). Each with an expected outcome checked by the
   runner's fresh look, and the counts: model calls, seconds, asks shown, wrong asks, misses. Run on DeepSeek 1214 and once on the
   owner's current model for comparison (read-only model choice per run, never changing his setting: the regression uses its own
   test agent profile).

## 9. In v1.4.0 / not in v1.4.0

**In:** Windows 11 x64; windows Kheira opened or the owner approved; pictures to the model; background and (with a yes)
foreground pointer/keyboard; per-app approval; sensitive-act asks on desktop; lock/UAC handling; canvas live picture with agent
overlay; desktop cards with receipts and fresh look; audit fields; Ryzen regression.

**Not in:** macOS and Linux desktops; PTC/code mode (pi-codemode); human input from the canvas into a native window;
Windows.Graphics.Capture streaming above ~4 fps; adopting DSH CUA MCP or Cua Driver (spike only if Cheng says yes, Q2); elevated
apps; full-screen/desktop-wide control; a second canvas; effibit01 rollout before the Ryzen regression passes; learning new `uia`
ops from pointer input (the R75 recorder stays pattern-only).

## 10. Own build vs DSH CUA MCP vs Cua Driver

| | Extend Kheira helper (recommended) | DSH `dsh --profile cua-mcp` | Cua Driver (`cua-driver mcp`) |
|---|---|---|---|
| Licence | ours | MIT (VERIFIED) | MIT (VERIFIED) |
| New files on the box | none (PowerShell script already shipped) | DSH install + `.NET` helper; helper npm pkg 5.29 MB, dsh 10.9 MB + Node deps (VERIFIED npm) | 32.3 MB zip win-x64 (VERIFIED) |
| Signing | script unsigned, run with `-ExecutionPolicy Bypass` (exists) | helper Authenticode-signed in npm/Desktop releases (VERIFIED read) | sigstore attestation file (VERIFIED); Authenticode **UNVERIFIED** |
| effibit01 scanner (Trend Micro active) | no detection in the R75 spike (VERIFIED in spike doc) | **UNVERIFIED** | **UNVERIFIED** (an unsigned 32 MB input-injecting exe is the likeliest to be flagged) |
| Update path | our release | rc tags 14-17 Dec; "breaking changes" warning | 3 releases in 2 days (0.77.1-0.79.0) |
| Fits SYSTEM aux | yes, proven | must also run in the owner's session (same `/IT` trick, untested); "no client has driven a Windows desktop through this profile" (VERIFIED read) | must run in owner's session; Hermes runs it as the user |
| Per-act gate | every act is one tool call through the trust gate | one `cua_run_code` program = many acts; `cua/operation-prepare` listeners **cannot refuse** (VERIFIED read) -> breaks "never batched" | per-act MCP tools, gate possible |
| Coverage | UIA + PrintWindow + (new) PostMessage/SendInput | best documented Windows rules | widest tested matrix (122 rows) |

Recommendation: **own build**, porting DSH's consent/ladder/error codes and Hermes's tool vocabulary. Re-open Cua Driver if cu2
shows our background input failing on the real app; that is Q2.

## 11. Decisions only Cheng can take (yes/no, recommended default first)

- **Q1** Build our own computer use on the existing Kheira helper (not DSH MCP, not Cua Driver)? **Recommend: yes.**
- **Q2** If cu2 shows our background input fails on the real app, may a later card install Cua Driver on Ryzen for a side-by-side
  spike (one exe in a scratch folder, removed after)? **Recommend: yes, Ryzen only.**
- **Q3** Is the "one real app" for the regression Microsoft Excel (if on Ryzen), else Paint? **Recommend: yes (Excel, fallback
  Paint).**
- **Q4** Refuse password managers and banking apps by a fixed list even if approved? **Recommend: no fixed list; per-app approval
  plus sensitive-act asks are enough (matches "no new allow-list", Cheng prototype rule in `driver.ts` L4-6).**
- **Q5** Leave PTC/code mode out of v1.4.0? **Recommend: yes, leave out.**
- **Q6** May the Ryzen live check lock and unlock the screen with you present (one run, about 2 minutes)? **Recommend: yes.**
- **Q7** Add a "DeepSeek" provider preset (platform `deepseek-flash`, your own DeepSeek key) to Welcome? **Recommend: no for
  v1.4.0; use Nous if it lists 1214, else OpenRouter.**
- **Q8** Should foreground/system input (moves your real mouse) be offered at all in v1.4.0? **Recommend: yes, off by default,
  one yes per mission per app.**

## 12. Risks

| Risk | Size | Mitigation |
|---|---|---|
| PrintWindow too slow for a lively canvas on Ryzen | medium | cu1 measures; fall back to 2 s poll; WGC later |
| Background input does not reach UWP/WPF apps (Calculator is UWP) | high for Calculator | level 4 UIA first (works today); level 1 with a yes; cu2 measures |
| Apps die when the helper task ends | medium, UNVERIFIED | cu1 checks; launch via explorer.exe |
| Nous does not serve 1214 | medium | OpenRouter route verified; ask Cheng before adding a key |
| Picture tokens grow the context | medium | keep newest picture per window only; 1280 px cap |
| Prompt injection from app content (a document says "click Delete") | high | app text and pictures are untrusted (existing fence); sensitive acts always ask |
| Owner and agent fighting over the pointer | low | background first; quiet-input rule; foreground needs a yes |
| `pane/src/desktop/driver.ts` touched by cu3, cu7, cu11 | merge risk | strict `after` chain; hotspot flagged |

## 13. Card breakdown (for Dev3/orchestrator to create after Cheng approves; NOT created)

Tiers per factory rules: complex -> Opus, normal -> 70% Claude / 30% agy, simple -> agy. Reviewers never the author.

| Key | Title | Pts | Tier | Owns | After |
|---|---|---|---|---|---|
| cu1 | Diagnose: the "no screenshot bytes" error on v1.3.2/1.3.4 (which pane source), Ryzen desktop baseline (`TRELLIS_UIA_USER` set? Open app Notepad works? does a helper-started app die with the helper? PrintWindow ms/frame x3 apps), Nous `/v1/models` lists 1214? (read only) | 3 | normal | `docs/v1.4.0/cu1-diagnose.md`, `docs/v1.4.0/cu1/*` | - |
| cu2 | Spike (scratch branch, never merged): background PostMessage click/type/scroll and SendInput from the helper on Notepad, Calculator, real app; table delivered/refused | 3 | complex | `spikes/cu2-input/*`, `docs/v1.4.0/cu2-input-spike.md` | - |
| cu3 | Fix: desktop acts and desktop ops classed by the pane sensitive classifier; Delete/Buy/Send/Save/Upload always ask, never batched; unnamed pointer target fails closed | 2 | normal | `aux/packages/pane/src/desktop/driver.ts`, `driver.test.ts` | - |
| cu4 | Model sees pictures: tool results may carry one image (registry passthrough for image-capable models); only the newest picture per window stays in context; ledger keeps sha256 | 5 | complex | `aux/packages/tools/src/registry.ts`, `aux/packages/context/src/prune.ts`, their tests | cu1 |
| cu5 | models.toml `image` + `computer_use` flags; model table knows 1214+; Welcome writes the flags only on the owner's pick; Setup hint when absent; no auto switch | 3 | normal | `aux/packages/agent-runtime/src/types.ts`, `model_table.ts`, `aux/packages/mission/src/welcome/welcome.ts`, `providers.ts`, tests | - |
| cu6a | Helper input, background: click/double/right at a point or ref centre, type, key, scroll, drag via window messages; held-input release; apps launched outside the task job if cu1 says so | 5 | complex | `pane/src/desktop/helper/uia-helper.ps1`, `helper.ts`, `types.ts`, `fake.ts`, tests | cu2, cu1 |
| cu6b | Helper input, foreground (opt-in route), quiet-input check, locked/secure desktop check before every act and picture | 3 | complex | same as cu6a | cu6a |
| cu7 | Tools: `desktop_snapshot` adds the picture + element rects for `computer_use` models; `desktop_act` adds pointer/key verbs, `point` in picture pixels, `route`; stale picture -> `screenshot_required` | 5 | complex | `aux/packages/tools/src/app_op.ts`, `pane/src/desktop/driver.ts`, `aux-node/src/panes.ts` (desktop rpc only), tests | cu3, cu4, cu5, cu6a |
| cu8 | Per-app approval in the mission chat (mission / always / no), identity AUMID or exe path, Setup list with Ask again, separate yes for foreground | 5 | complex | `pane/src/desktop/consent.ts` (new), `consent.test.ts`, mission chat ask wiring (file named by cu7's result) | cu7 |
| cu9 | Canvas: native slot polls 2-4 fps while acting, 2 s idle; agent ring + label overlay; "Kheira is using X" badge | 3 | normal | `aux/packages/mission/static/canvas-view.mjs`, `canvas-slots.mjs`, tests | cu7 |
| cu10 | Desktop cards: receipts from `desktop_act` into the action record; fresh look = UIA text + picture hash; window gone = unsure with evidence | 5 | complex | `aux/packages/mission/src/runner/progress.ts`, `step_loop.ts`, `card_loop.ts`, tests | cu7 |
| cu11 | Audit fields on desktop steps (app id, route, target hash, class, ticket, picture hashes) and Audit tab rows | 3 | normal | `pane/src/desktop/driver.ts`, Audit tab file | cu8 |
| cu12 | Ryzen native regression (12 requests) + known-picture test, script and report | 5 | normal | `scripts/regress-desktop/*`, `docs/v1.4.0/cu12-regression.md` | cu9, cu10, cu11 |
| cu13 | Helper starts for the console user found at run time (env value as fallback); plain reason when nobody is signed in | 2 | simple | `pane/src/desktop/node.ts` (`helperMode`), `node.test.ts` | cu1 |

Totals: 14 cards, 52 points. Waves: W1 cu1, cu2, cu3, cu5; W2 cu4, cu6a, cu13; W3 cu6b, cu7; W4 cu8, cu9, cu10; W5 cu11, cu12.
cu1 and cu2 are diagnose/spike cards: their findings may resize cu6a/cu7 (say so in their reports). cu3 is a fix whose cause is
already proven by reading (no extra diagnose step needed).
Hotspot: `aux/packages/pane/src/desktop/driver.ts` (cu3 -> cu7 -> cu11).

## 14. Reuse statement (Cheng 6 Dec rule)

- **Taken (design, not code):** DSH CUA consent model (per app, session vs always, identity by AUMID/exe path), level 4-1 ladder,
  quiet-input rule and codes (`USER_ACTIVE`), held-input release, "dispatched is not done, look again" rule; Hermes `computer_use`
  action vocabulary, `capture_after`, background/foreground with a separate approval, result verdicts, stripping secrets from a
  driver's env; pi-ai's existing tool-result image handling (already in our dependency); pi's tool-result image normaliser idea for
  size caps.
- **Not taken:** DSH MCP server and Cua Driver binaries (section 10); pi-codemode (PTC, Q5). pi has no desktop or input code
  (grep of `~/src/trellis-vendor-pi/packages` found only clipboard and tool-result images).
