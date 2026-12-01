# Third-party notices

Trellis Harness includes material from the third-party projects below. Each is used under its own license,
reproduced here. Go module and pnpm dependencies are pinned in `core/go.mod` and `aux/pnpm-lock.yaml` and
keep their own license files; this file covers code and test data copied into this repository.

## hermes-browser-extension

- Version: 0.4.1 (commit b4caa298483ad8d68694f6ba4c4b8a073230a7c8)
- Used in: `core/internal/egress/testdata/urlguard.json` (cloud-metadata address spellings and URL-guard test
  cases from `companion-plugin/control_tools.py` and `tests/companion-plugin-control.test.mjs`); the App Canvas
  action classifier ported from `browser-control-safety.mjs` (specs/008-app-control-slice, spec item 8) carries
  the same attribution.
- License: MIT

```
MIT License

Copyright (c) 2026 Jon Komet

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## api-anything

- Source: https://github.com/goodnight000/api-anything (MIT)
- Pinned commit: 5787947 (all code below was read from this one commit).
- Used in:
  - the op file format of learned app ops (`aux/packages/skills/src/ops.ts`, `docs/app-ops.md`): the key names `name`,
    `description`, `params`, `request`, `slots`, `response`, `checks`, `readOnly`, `public`, `trigger`, `match`, `minTier`,
    `volatile` and `learnedLoggedIn` come from its site spec.
  - R75-2 Learn API capture filter (`aux/packages/pane/src/driver/netcapture.ts`, ported from `src/learn.ts`): the asset
    extension list, the denied resource types and MIME types, the analytics address list and the rule that only scripted
    XHR / fetch calls are data calls. It runs on the pane's own CDP session (A10), not on a browser of its own.
  - R75-3 op synthesis and check replay (`aux/packages/mission/src/learn/ops_synth.ts`, `ops_verify.ts`): the ideas of finding
    an argument by looking for its value inside the request (path, query, body; `learnOperation` in `src/learn.ts`) and of
    pacing requests to one host (about 1 s, +-30%, stop on a 429). The code is written for Trellis's own captured calls and
    runs only in the app's own pane; no code of `src/learn.ts` beyond the R75-2 noise filter above was copied.
  - R75-5 drift and fallback (`aux/packages/pane/src/driver/op_call.ts`, rewritten from `src/checks.ts` `judgeCase` and
    `src/execute.ts` `coolDown` / `markStale`): only a changed answer (failed check, missing extract, no longer JSON, a 4xx
    that is not a login, refusal or rate limit) marks an op stale; a challenge page, a sign-in page, a 429, a refusal or a
    failing server says nothing about the op ("inconclusive"); a 429 or a challenge cools the host down for its
    `Retry-After` (kept between 5 s and 10 min) and nothing is sent until it is over. A challenge is never solved. Nothing
    of its heal logic (re-recording an op by itself) is used: a stale op stays stale until it is re-learned. All network goes
    through the pane's own fetch or core egress.
  - Its ready-made site specs (`sites/*.json`) are not used (Cheng, 30 Nov). Any other API-Anything code added later must
    be listed here with its pinned commit, and must never run its own browser, import browser cookies or call its registry.
- License: MIT

```
MIT License

Copyright (c) 2026 Tianjun Zheng

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## hermes-talk

- Used in:
  - `aux/packages/mission/static/voice-player.mjs`: gapless 24 kHz PCM player, generation guard, and stateful resampler.
  - `aux/packages/mission/static/voice.mjs`: barge-in order (stop audio first, cancel pending TTS, then notify server) and speech timing.
  - `aux/packages/mission/src/voice/endpointing.ts`: integer-ms endpointing benchmark idea (ported from `talk_endpointing_benchmark.py`).
- License: MIT

```
MIT License

Copyright (c) 2026 SmokeDev

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## hermes-jev

- Used in: `aux/packages/agent-runtime/src/fast_privacy.ts` (`is_sensitive()` and `redact()` from `jevkit/privacy.py`, ported to `gateStrings()` / `fastRedact()`).
- License: MIT

```
MIT License

Copyright (c) Steve Darlow

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Voice pack (`aux/packages/mission/src/voice/assets.ts`)

The voice pack files are downloaded at install time by `scripts/fetch-voice.sh` / `scripts/voice-pack.sh` into the machine's voice folder (not bundled as npm dependencies). Exact pinned versions and licences:

### sherpa-onnx

- Version: `2.0.3` (`engine/sherpa-onnx-2.0.3`)
- Source: https://registry.npmjs.org/sherpa-onnx/-/sherpa-onnx-2.0.3.tgz
- License: Apache-2.0

### SenseVoiceSmall

- Version: `2024-07-17` (`stt/sense-voice-zh-en-ja-ko-yue-int8-2024-07-17`, int8)
- Source: https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17.tar.bz2
- Attribution: SenseVoiceSmall by FunASR/FunAudioLLM
- License: FunASR Model License v1.1 (commercial use allowed with attribution; `LICENSE` is kept inside the unpacked model folder)

### Kokoro-82M

- Version: `v1.0` (`tts/kokoro-int8-multi-lang-v1_0`, int8 multi-lang)
- Source: https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/kokoro-int8-multi-lang-v1_0.tar.bz2
- License: Apache-2.0 (`LICENSE` is kept inside the unpacked model folder)

### vad-web

- Version: `0.0.31` (`web/vad-web-0.0.31`, `@ricky0123/vad-web`)
- Source: https://registry.npmjs.org/@ricky0123/vad-web/-/vad-web-0.0.31.tgz
- License: ISC (`dist/bundle.min.js.LICENSE.txt` is kept inside the unpacked folder)

### Silero VAD

- Version: `v5` (`dist/silero_vad_v5.onnx`, bundled inside `web/vad-web-0.0.31`)
- License: MIT

### onnxruntime-web

- Version: `1.22.0` (`web/onnxruntime-web-1.22.0`)
- Source: https://registry.npmjs.org/onnxruntime-web/-/onnxruntime-web-1.22.0.tgz
- License: MIT
