# v0.11.2 part B plan: R76 JEV, R77 voice, R81 desktop apps, R86 chat knows the mission, R87 fair time limit

DRAFT, not created. Card script: `scripts/v0112b_cards.py` (dry run: `python3 scripts/v0112b_cards.py`; create: `--create`).
Approval: Cheng 1 Dec: "Build all three now inside v0.11.2, and install everything together when done". R86 and R87 were also approved on 1 Dec.
Part A (R83, R84, D52) is merged on main, so these cards do not clash with it.

**Totals:** 27 cards, 87 points, 8 waves. t3-claude has 17 cards and t3-agy has 10 (37%). Core, launch, egress, runner and trust cards stay on t3-claude. The script's `check()` enforces this, and also checks that no two cards that could run at the same time own the same file.

## Cards per item

### R76: JEV fast decisions (Option B, watch-only first), 8 cards, 25 pts
| key | lane | pts | waits for | what |
|---|---|---|---|---|
| jevkind | claude | 1 | none | core: new audit kind `fast_decision` (events.go, events_test.go, schema/v1/events.json) |
| jevcore | claude | 4 | none | agent-runtime `fast.ts`: pi-ai `typesafe-system-one` through core egress profile `jev`, privacy gate, floors, cap, settings file |
| jevslot | agy | 2 | jevcore | fills an op's slots only from values that are offered (pure module) |
| jevmon | claude | 5 | jevcore, r81open | watch jobs: read op + rule checked in code; JEV only for fuzzy rules; falls back to the agent turn |
| jevshadow | claude | 5 | jevmon, r86ctx | skill router in watch-only mode on the machine that runs the turn; agreement counted |
| jevact | claude | 3 | jevshadow, jevslot | mode `on` acts through `run_skill` with the same approvals; redo; settings routes; `on` is refused below 95% agreement over 50 cases |
| jevui | agy | 3 | jevact, vchat | ⚡ tag and Redo in Agent Chat; Team page settings and today's numbers |
| jevreport | agy | 2 | jevact | report script: cost of today's checks vs fast checks, agreement, PASS/FAIL for switching on |

### R77: voice in Agent Chat (free CPU stack), 9 cards, 27 pts
| key | lane | pts | waits for | what |
|---|---|---|---|---|
| vpack | claude | 2 | none | voice pack manifest (URL, size, SHA-256, licence), `fetch-voice.sh`, `voice-pack.sh`, no npm dependency |
| vengine | claude | 3 | vpack | SenseVoice STT and Kokoro TTS in a worker thread, loaded from the pack folder; `voice-bench.mjs` |
| vserve | claude | 5 | vengine, r81open | `/mission/api/voice` WebSocket and VAD asset route, on the overlord and on minion pages |
| vclient | agy | 5 | none | browser `voice.mjs` and `voice-player.mjs` (player idea ported from hermes-talk, MIT); not mounted yet |
| vchat | agy | 3 | vserve, vclient | Talk button in Agent Chat on both pages; voice files added to the minion page lists |
| vbarge | claude | 3 | vchat | barge-in: stop speaking at once, tell the agent what was heard, echo guard |
| vwork | agy | 3 | vbarge | "working on it", tool status, finished-job news only when nobody is talking |
| vtune | agy | 2 | vwork | endpointing benchmark port; VAD settings per language |
| vnotice | agy | 1 | vtune | THIRD_PARTY_NOTICES and docs/voice.md |

### R81: Open app starts Windows desktop apps, 3 cards, 10 pts
| key | lane | pts | waits for | what |
|---|---|---|---|---|
| r81launch | claude | 3 | none | the UIA helper (already in the owner's session) gets `apps` and `launch`; name rules and a refused list (shells, script hosts, admin tools) |
| r81open | claude | 5 | r81launch | Open app routes take `desktop_app` on the overlord (any machine, including ryzen) and on the minion page; pane_opened audit row; Linux machines answer "Desktop apps are Windows only" |
| r81form | agy | 2 | r81open | the form takes a web address or an app name; "started on <machine>" line |

### R86: Agent Chat knows the mission, 2 cards, 8 pts
| key | lane | pts | waits for | what |
|---|---|---|---|---|
| r86ctx | claude | 5 | r81open, r87msg | each chat turn to a machine's agent (overlord "talk to machine", minion page chat, the overlord's own machine) starts with a fresh block of at most 1500 chars: current and last 3 tasks, steps, state, the plain block line, last notes |
| r86mission | claude | 3 | r87msg | the overlord Chat agent and mission agent get each machine's task state for the selected mission (ChatTaskInfo is extended) |

### R87: fair time limit, plain cap message, Continue / Stop, 6 cards, 17 pts
| key | lane | pts | waits for | what |
|---|---|---|---|---|
| r87wall | claude | 5 | none | optional `wall_s` on aux.v1 `turn.run`; the mission runner sets steps × 600 s (minimum: the agent's default; maximum: 3600 s). Chat turns keep the default |
| r87msg | claude | 3 | r87wall | "Ran out of time on step N of M (...) after X minutes" (and the same for turn, tool and token caps) in task.blocked detail, the mission chat and the kanban card |
| r87vision | claude | 2 | r87wall | with no image model: say so once, then stop calling vision (blocked after the 3rd call in a turn) |
| r87resume | claude | 5 | r87msg, vserve | mission `block` field (approval, cap or error); POST continue (same machine, from step N, fresh time budget) and stop (ends as failed, closes panes); audit rows |
| r87bar | agy | 2 | r87resume, r81form | Start bar: approval text kept; for a cap or error it shows the reason with Continue and Stop mission buttons |

## Order (waves; the script computes them from `after`)
- W1: jevkind, jevcore, vpack, vclient, r81launch, r87wall
- W2: jevslot, vengine, r81open, r87msg, r87vision
- W3: jevmon, vserve, r81form, r86ctx, r86mission
- W4: jevshadow, vchat, r87resume
- W5: jevact, vbarge, r87bar
- W6: jevui, jevreport, vwork
- W7: vtune
- W8: vnotice

Shared files that force the chains:
- `aux-node/src/wire_ui_overlord.ts`: r81open → jevmon → jevshadow → jevact
- `wire_ui_minion.ts` and `agent_chat_route.ts`: r81open → r86ctx → jevshadow → jevact
- `minion_pages.ts` and `missions.ts`: r81open → vserve → vchat / r87resume
- `mission/src/runner/run.ts`: r87wall → r87msg → r87resume
- `assist-panel.mjs`: vchat → jevui
- `operate.mjs`: r81form → r87bar
- `voice.mjs`: vclient → vbarge → vwork → vtune

## Orchestrator-run steps (not builder steps; tell the owner before each one)
| # | when | machine | what runs | how long | what the owner may see |
|---|---|---|---|---|---|
| O1 voice speed test | after vengine merges (parallel with vserve) | ryzen (Windows overlord), effibit01 (Windows minion); Linux minion optional | copy the voice pack (built here with `scripts/voice-pack.sh`, about 350-450 MB) to a scratch folder; `node scripts/voice-bench.mjs --dir <pack>` in quick mode, then full; check `nvidia-smi` | about 10 min per machine; the CPU is busy for 2-5 min | nothing on screen; fans may spin up. The result goes to docs/research/voice-speed-v0112.md with go / no-go against: STT ≤ 0.6 s per 5 s, first audio ≤ 0.5 s, ≤ 1 core |
| O2 JEV key and profile | before jevmon or jevshadow is tried live | ryzen, effibit01, Linux minion (the router runs on the machine that runs the turn) | add egress profile `jev` and key the way docs/fast-decisions.md (jevcore) describes; set `fast.json` mode `shadow` | about 5 min | nothing; Team page later shows "Watch only" |
| O3 install | release install of v0.11.2 | all three | normal install plus unpacking the voice pack into `<aux state>/voice` (or setting `TRELLIS_VOICE_DIR`) | +5 min per machine for the pack copy | Talk button appears once the pack is present |
| O4 R81 live check | after r81form merges and is installed | ryzen, effibit01, Linux minion | from the overlord Operation page: notepad, calc and one installed program by name on effibit01 and on ryzen; the same from effibit01's minion page; then ask the agent for a desktop_snapshot of the window; Linux minion must answer "Windows only" | about 15 min | **Notepad, Calculator and one program open on the ryzen and effibit01 screens** (closed afterwards) |
| O5 voice live | after vtune is installed | ryzen overlord Agent Chat; effibit01 minion page | English and Chinese questions, barge-in over a long answer, a mission result arriving while talking | about 20 min | **the owner must speak** (or a fake mic file, via Chrome flags, for a dry pass); speakers play Trellis's voice |
| O6 R87 / R86 replay | after r87bar and r86ctx are installed | ryzen + effibit01 | rerun Testrun 7 (5 steps on effibit01); ask the agent "why are you blocked?"; press Continue | about 40 min | a mission runs on effibit01; with a forced short cap the Start bar shows Continue / Stop |
| O7 JEV shadow report | a few days after O2 | ryzen (plus minions' events) | export the ledger events, run `node auxiliary/packages/mission/src/fast/report.ts <events.jsonl>` | about 5 min | nothing; the owner gets the PASS/FAIL line before switching to On |

## Open decisions for the owner (plain words, recommended option first)
1. **Voice engine: dependency question.** The free voice stack needs sherpa-onnx (Apache-2.0) and model files. As drafted, nothing is added to npm: the cards use sherpa-onnx's **WebAssembly build**, fetched as a pinned file into a "voice pack" folder (like the MiniLM model) and loaded from that folder. It may be slower than the native build. If O1 shows it is too slow, the fix is the **native addon** (`sherpa-onnx-node`, prebuilt per OS). That would be a real native dependency: either a package.json/lockfile change or a prebuilt binary loaded from the voice pack. **This needs your OK and is not in these cards.** Recommended: try WebAssembly first, decide after O1.
2. **Voice pack delivery.** The pack is about 350-450 MB per machine (models plus the browser VAD files). Recommended: a separate pinned archive installed with each release (not inside the main bundle). The alternative is to put it in the release bundle, which makes every download bigger.
3. **Browser VAD files.** vad-web (ISC) and onnxruntime-web (MIT) are also pinned files served by the node, not npm dependencies. OK?
4. **SenseVoice licence.** FunASR Model License: commercial use is allowed with the attribution "SenseVoiceSmall by FunASR/FunAudioLLM" (in THIRD_PARTY_NOTICES and docs/voice.md). OK to ship to customers?
5. **Voice scope.** Agent Chat on the overlord and minion pages only; the Chrome extension side panel comes later (+2 pts). Talking over the agent stops its voice, but it does **not** cancel a running job (Agent Chat has no cancel, and hermes-talk's rule is that speech never kills an accepted job).
6. **JEV key.** Use the fleet's existing TypeSafe key on the beta machines (recommended for now), or set up a Zen/OpenRouter key that customer installs could also use (TypeSafe has closed new signups).
7. **JEV readings.** May fuzzy watch rules send a reduced reading (numbers and short status words only) to JEV? The default is no (the agent decides instead).
8. **One small core change for JEV.** The proposal said "no core change", but the audit's event list is closed in core, so the new `fast_decision` kind is one additive core card (jevkind). Without it, fast decisions would not show in the audit. Recommended: yes.
9. **JEV scope in v0.11.2.** The router covers Agent Chat turns, not mission task steps. Settings are per machine: the Team page sets the overlord, and the orchestrator sets minions' `fast.json`. "On" is allowed only after 95% agreement over 50 cases.
10. **R81 scope.** Only you start apps (agents cannot start desktop apps yet). It takes a name only, no arguments or paths. Shells, script hosts and admin tools are always refused. The app shows on the Windows screen, not inside the Trellis canvas. Trellis does not close desktop apps yet.
11. **R87 budget.** About 10 minutes per step with a 60-minute maximum per task; chat turns keep the agent default. Continue re-runs from the step it stopped at, on the same machine, with a fresh budget for the remaining steps.
12. **R87 protocol change.** `turn.run` gains an optional `wall_s` (aux.v1 schema, additive; no core Go change).

## Risks
- **Voice CPU speed** (main risk): WebAssembly may miss the targets. O1 checks this early, and decision 1 is the fallback.
- **Voice echo:** Trellis's own voice could trigger barge-in through laptop speakers. vbarge raises the VAD threshold while speaking; a headset is advised if O5 still shows it.
- **Wrong pins:** the vpack builder downloads about 500 MB once on the dev machine to record the hashes. A pin it cannot verify is left out and named; nothing is guessed.
- **JEV wrong skill:** the router is watch-only first, with a high floor, redo, and an automatic switch-off after 2 misses. "On" is refused below 95% agreement.
- **JEV egress profile becoming the chat model:** jevcore must document a way to add it that does not change the agents' model. If none exists, it says so, and the orchestrator handles it before O2.
- **Long serial chains** (wire_ui_overlord.ts and the minion wiring files): JEV reaches wave 6. They overlap with voice, R86 and R87 waves, so the total is about 8 waves.
- **R81 UWP apps** (Calculator) open under ApplicationFrameHost, so the window is matched by title as well as pid. An app that asks for admin rights shows a UAC prompt on screen and gets a "no window in 15 s" answer.
- **R86 context leaking untrusted text:** quoted task text keeps the existing fencing, and the block is capped (1500 / 1200 chars).
- **R87 step tracking** depends on the agent writing "Step N:" in its progress. If it never does, the message says step 1, and Continue restarts from step 1 (the safe direction).
- **Builder timeouts:** cards of 5 pts or more say "commit after each step".
