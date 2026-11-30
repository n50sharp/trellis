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
