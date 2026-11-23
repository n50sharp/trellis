# Spike O8a (and O8g): chrome-headless-shell inside the Trellis sandbox

Run 2026-11-23 by the orchestrator. Throwaway LXD container `trellis-spike-o8a` (deleted at the end, `lxc list` confirmed).
Scripts (not in the repo): `/home/ngom/.hermes/cache/scratch/o8a/scripts/` (`chromelib.py` launcher + CDP pipe client,
`t1_matrix.py`, `t4_perf.py`, `t5_auth.py`, `proxy.py`, `anim.html`).

## O8g: pinned browser

| field | value |
|---|---|
| binary | chrome-headless-shell, Chrome for Testing **Stable 158.0.8127.36** (revision 1727472), linux64 |
| url | https://storage.googleapis.com/chrome-for-testing-public/158.0.8127.36/linux64/chrome-headless-shell-linux64.zip |
| SHA-256 of the zip | `2d3a23017323c54fd457a678e4351f895c4076d8050e39d5aa6247f93448b73a` (132,087,165 bytes) |
| source | `last-known-good-versions-with-downloads.json`, fetched once on the build box, 2026-11-23 |

Recorded in `packaging/platform-pack.json`. Note this is the SHA of the zip; the launch-time hash check (T086) needs a
hash of the extracted `chrome-headless-shell` binary, which the pack step must compute once and record too. Not done here.

## Test rig (what was replicated)

- Container: Ubuntu 24.04.5, kernel 7.0.0-44-generic (host kernel), 6 cores, cgroup v2, `bubblewrap 0.9.0`, `fonts-dejavu-core`,
  Chromium libs from apt. Root in the container; agent user `agent` uid 1001.
- **Container needed `security.nesting=true`.** Without it `bwrap --proc /proc` fails with
  `Can't mount proc on /newroot/proc: Operation not permitted` (LXD masks /proc). This is an artifact of the test
  container, not of a real minion; the repo's own `probeBwrap` uses the same `--proc` and would need the same on LXD.
- bwrap argv as in `sandbox_linux.go:203-230`: `--unshare-all --share-net --die-with-parent --proc /proc --dev /dev --tmpfs /tmp`,
  `--ro-bind` of `/usr /lib /lib64 /bin /etc/ssl`, plus `--ro-bind /opt/chs` (browser) and `/etc/fonts`, `--bind` of
  workspace and home (`/home/agent/...`), then `--seccomp N`.
- Seccomp program: the repo's own `SeccompBPF()` (184 bytes, 23 instructions), dumped by a throwaway `go test -overlay`
  file (no repo file touched), fed through a pipe like `SeccompFilterPipe()`.
- cgroup `/sys/fs/cgroup/trellis-agent` (`memory.max=2G`, `pids.max=2048`, no cpu cap), joined in the child before exec.
- Fence: the exact `fence.Render` rules for uid 1001 (loopback tcp/udp ports 20000-20099 only, else drop). Direct connect
  from inside bwrap to a public IP timed out (blocked). Everything below that needs the internet went through a local
  authenticated CONNECT proxy (port 20001, root, outside the sandbox).
- Chromium flags: `--user-data-dir=/home/agent/profile --window-size=1280,800 --no-first-run --disable-gpu --hide-scrollbars
  --mute-audio --remote-debugging-pipe`, `--no-sandbox` where stated. Child env: `HOME`, `PATH`, `LANG` only.
- CPU is the whole agent cgroup (`cpu.stat usage_usec` delta), shown as % of one core. RSS from `/proc/<pid>/smaps_rollup`
  for every process in the cgroup.

## (1) fds for the CDP pipe under bwrap

**Answer: `--remote-debugging-io-pipes` does not exist in this build; remap the seccomp fd instead.**

- `grep -a -o 'remote-debugging-[a-z-]*'` on the 158 binary finds only `remote-debugging-pipe` and `remote-debugging-port`.
  `--remote-debugging-io-pipes=4,5` alone: browser starts, no CDP answers. With `--remote-debugging-pipe` as well:
  `headless_content_main_delegate.cc:250 Remote debugging pipe file descriptors are not open`. Dead end.
- fd 3 as seccomp plus `--remote-debugging-pipe` (config A1): same fatal error. Confirmed collision.
- **bwrap does not close inherited fds** (checked with `ls -l /proc/self/fd` inside; only the `--seccomp` fd is closed after
  it is read). So the browser inherits whatever the launcher passes.
- **Working layout (A3): CDP command pipe on fd 3 (browser reads), CDP response pipe on fd 4 (browser writes),
  seccomp program on fd 5 with `bwrap --seccomp 5`.** `Browser.getVersion` returns `HeadlessChrome/158.0.8127.36`,
  page `Runtime.evaluate` works. For the Go launcher: `cmd.ExtraFiles = [cdpIn, cdpOut, seccompPipe]` (fds 3,4,5) and
  `SeccompFD` must become a parameter (5 for kind `pane`, 3 for everything else). Every other fd in the supervisor must
  stay close-on-exec (Go default), since bwrap leaks the rest.
- Framing: JSON messages terminated by a NUL byte, both directions.

## (2) Chromium's own sandbox inside bwrap

**Answer: it starts inside bwrap, but NOT under the repo's seccomp filter.** Matrix (all with CDP on fds 3/4):

| config | result |
|---|---|
| A3: repo seccomp, `--no-sandbox` | works |
| B1: repo seccomp, sandbox ON | **FATAL** `zygote_host_impl_linux.cc:144 No usable sandbox!` (exit 133) |
| B4: as B1 but the (non-working) io-pipes layout | same FATAL (the sandbox check runs before the pipe is used) |
| B2: no seccomp, sandbox ON | works |
| B3: repo seccomp **minus** the `CLONE_NEWUSER` check on `unshare`/`clone` (everything else identical), sandbox ON | works; zygote/renderer in a second user namespace (`/proc/<pid>/ns/user` 4026532731 vs 4026532730 for the browser), all processes `Seccomp: 2`, `NoNewPrivs: 1` |

Cause of B1: `SeccompFilters()` returns EPERM for `clone`/`unshare` with `CLONE_NEWUSER`, which is exactly what
Chromium's namespace sandbox does. The nested user namespace itself is fine inside bwrap (B2, B3).

Costs of B3 versus A3 (same page): RSS +8 MB, CPU about the same (178% vs 166% at 55 fps); no measurable difference.

**Recommendation, decision B:** ship the slice with **`--no-sandbox`** and the repo seccomp unchanged (plan's fallback). Reason:
keeping Chromium's sandbox requires a pane-only seccomp profile that allows user-namespace creation, which removes the
filter's own `CLONE_NEWUSER` denial for a process that renders hostile pages; that trade deserves its own review, not a
last-minute flag in the slice. The profile is proven to work (B3, about a 6-line change in `SeccompFilters`), so the R2
follow-up is small: add a `SeccompPane` variant and turn the sandbox on. Accepted risk as in plan decision B. If the
owner prefers defense in depth now, B3 is ready: same cost, one extra filter variant and one golden test.

## (3) Screencast fps and CPU (1280x800, JPEG q70, `Page.startScreencast` over the pipe)

Page: `anim.html`, three rotating, hue-rotating boxes (CSS animation with `filter`) plus one sliding box and text. The real
shop test page was not available, so this is a stand-in; `filter: hue-rotate` is heavy in software.
Software rendering only (`--disable-gpu`, no GPU in the container), 6 cores, config A3, frames acked immediately.

| setting | frames/s | frame size | bandwidth | CPU (whole cgroup) | median gap / p95 |
|---|---|---|---|---|---|
| no screencast, page animating | n/a | n/a | n/a | 35% of one core | n/a |
| `everyNthFrame=1` (20 s) | **54.6 fps** (1092 frames) | 21 KB avg (18 to 22) | 1.10 MB/s | **166%** | 16 ms / 31 ms |
| `everyNthFrame=5` (15 s) | **10.8 fps** (162 frames) | 21 KB avg | 0.22 MB/s | **123%** | 87 ms / 129 ms |

- The fps target (10 to 15) is met with `everyNthFrame=5`; the compositor will deliver about 55 fps if left alone, so the
  pane must set `everyNthFrame` (or drop frames in the relay) or it will burn a core and a half per watched pane.
- Frames are 18 to 22 KB because the page is mostly flat color; the plan's 40 to 90 KB per frame is for real pages (see (6)).
- CPU stays high even at 10 fps because the animation itself costs about 0.35 core without any screencast and software
  raster of the filter dominates. Cap the cgroup `cpu.max` for panes with this in mind. [Not measured: a static page.]
- Text renders with DejaVu even without `/etc/fonts` bound (verified by screenshot); fontconfig falls back to built-in
  defaults. Binding `/etc/fonts` is not required.

## (4) RSS per pane

One browser instance with one page (A3, animated page, sum over the cgroup, 8 processes: 2 bwrap, browser, 2 zygote-class, GPU, network, renderer):

- RSS sum **462 MB** before screencast, **491 MB** after; **PSS sum 184 MB before, 211 MB after** (RSS double-counts shared libraries).
- cgroup `memory.peak` 114 MB (page cache and shared file pages are not all charged; do not use it for sizing).
- Largest processes: browser 111 MB RSS, renderer 115 MB, GPU 85 MB, network 78 MB.
- Plan guess was 150 to 300 MB per pane: **PSS 200 MB on a light page confirms it; RSS looks like 490 MB. Size the agent
  `memory.max` by RSS if the cgroup counts only private memory, otherwise by PSS plus margin.** Heavy page: see (6).

## (5) Proxy auth challenge over CDP `Fetch.authRequired` for CONNECT

**Answer: works, with two conditions.** Local authenticated HTTP proxy (`proxy.py`, CONNECT only, Basic realm `trellis`,
returns 407 first), browser started with `--proxy-server=http://127.0.0.1:20001`, target `https://example.com/` and others.

- With `Fetch.enable {handleAuthRequests: true, patterns: [{urlPattern: "*"}]}`: browser fires
  `Fetch.authRequired {source: "Proxy", origin: "http://127.0.0.1:20001", scheme: "basic", realm: "trellis"}` for the
  HTTPS request; `Fetch.continueWithAuth {response: ProvideCredentials, username, password}` makes the CONNECT succeed
  (`407` then `200` in the proxy log), page loads, title `Example Domain`, TLS is end to end (no interception).
- **Condition 1:** with a non-matching pattern (`http://never.invalid/*`) the challenge is NOT delivered; the load fails
  with `net::ERR_TUNNEL_CONNECTION_FAILED`. The catch-all pattern pauses every request (`Fetch.requestPaused`), which
  the relay must `continueRequest` at once, a cost on every request.
- **Condition 2 (mitigation):** after one challenge is answered, Chromium caches the proxy credentials for the session.
  `Fetch.disable` afterwards and navigating to new HTTPS hosts (`www.iana.org`, Google endpoints) sent the credentials
  preemptively: no further 407 in the proxy log. So the pane can enable `Fetch` only until the first `authRequired`
  is answered (the pane starts with a priming request), then disable it.
- Also observed: the browser itself makes unprompted CONNECTs to `*.google.com` (`clients1.google.com`,
  `www.google.com`) shortly after page loads. The tunnel's default-deny will refuse them; that is expected and harmless,
  but the audit log will show them as refused.

## (6) Heavy WebGL app: public https://godseye.watch (measured; the owner then asked to use the local install instead)

**Note: this loaded the public site, once, before the owner's change of plan.** Local install
(`github.com/bilawalsidhu/gods-eye-view`, container `trellis-gev`) is for the orchestrator to measure. Numbers below are
kept as a first reading only.

- Flags needed for WebGL with no GPU: `--use-angle=swiftshader --enable-unsafe-swiftshader --ignore-gpu-blocklist`
  (the exact minimal set was not bisected). Page loaded (title `God's Eye`, load event at 5.1 s), via the proxy, config A3.
- Render result by screenshot (`godseye.png` after about 25 s, `godseye_60s.png` at 60 s, in the scratch dir):
  the Cesium UI and HUD render, but the globe itself is a blown-out white disc with no imagery and the HUD says
  `RENDER: IDLE`, `GPU: --`. **The 3D globe did not visibly render in 60 s under software GL. Not verified why**
  (imagery tiles still loading, or a Cesium bloom problem under SwiftShader; two `401` responses came from
  `api.cesium.com` asset endpoints, an access-token problem of the public site that may differ in a local install).
- Screencast (`everyNthFrame=1`): **2 frames in 20 s (0.1 fps)**, 69 KB per frame. The page is starved on 6 CPU cores.
- CPU: **327% of one core** with no screencast, 297% during. RSS sum **920 MB** before, **1,111 MB** after;
  PSS 618 MB / 805 MB; renderer alone 610 MB RSS; cgroup `memory.peak` 677 MB.
- Distinct hostnames in the first 60 s (CDP `Network.requestWillBeSent`, 49 requests), matching the proxy CONNECT log:
  `godseye.watch` (32), `fonts.googleapis.com` (2), `fonts.gstatic.com` (7 requests, 6 CONNECTs), `api.cesium.com` (4),
  `services.arcgisonline.com` (2), plus `blob:` URLs (internal). Policy would need these five hosts.
- Verdict: a heavy WebGL globe is not usable at 5+ fps in software GL on 6 cores; the plan's 5 fps gate would fail.
  Needs a GPU or a lighter 2D mode (the HUD offers `TILES: 2D IMAGERY`) in the test.

## Answers in one line each

1. fds: `--remote-debugging-io-pipes` is absent in 158; use CDP on fds 3/4 and move seccomp to fd 5 (`--seccomp 5`).
2. Chromium sandbox: fails under the repo seccomp (blocks `CLONE_NEWUSER`); works inside bwrap with no seccomp or with that one check removed.
3. Screencast: 54.6 fps at 166% CPU unthrottled, 10.8 fps at 123% with `everyNthFrame=5`; 21 KB/frame on the test page.
4. RSS per pane: 462 to 491 MB RSS, 184 to 211 MB PSS (light page), 8 processes.
5. Proxy auth over CDP works for CONNECT (needs a catch-all `Fetch` pattern for the first challenge; credentials are then cached).
6. Public godseye.watch: loads, UI renders, globe does not visibly render in software GL, 0.1 fps, 327% CPU, 920 to 1,111 MB RSS, 5 hosts.

## Not verified

- A real Trellis minion kernel/host (test ran in LXD with `security.nesting=true`, host kernel 7.0.0-44).
- The shop test page (stand-in used), a GPU path, multiple panes at once, behavior on a crashed browser, memory under `memory.max` pressure.
- `--remote-debugging-io-pipes` in full Chrome (only the headless shell binary was checked).
- The exact minimal swiftshader flag set for WebGL.
