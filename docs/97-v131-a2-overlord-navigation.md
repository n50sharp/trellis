# v1.3.1 A2: the Overlord page "reloaded once". It did not.

Card t_4765ca8a, 17 Dec 2026, Kheira 1.3.0 on the Ryzen Overlord. Probe scripts, full logs, screenshots and the script
diff are in `/home/ngom/fleet-workspaces/trellis-harness/docs/97-v131-a2-overlord-navigation/` (outside the repo: the card
owns this file only).

**Result.** Case (b), a same-document URL update. The page is unchanged; check A2 is changed to count new documents.

## 1. What the probe saw

`probe_nav.py`, headless Chrome 1440x900 on `http://trellis-overlord-ryzen:4443/mission/`, nobody touching the page.
`probe-1.log` (240 s), stacks shortened only by dropping the host:

```
+   0.01s  REQ      GET http://trellis-overlord-ryzen:4443/mission/
+   0.03s  RES      308 .../mission/  -> Location: https://trellis-overlord-ryzen.tail0abc12.ts.net/mission/
+   0.27s  RES      302 .../mission/  -> Location: /mission/static/operate.html
+   0.28s  RES      200 .../mission/static/operate.html
+   0.40s  NAV      .../operate.html  NEW document (timeOrigin None -> 1797472254297.7)
+   2.09s  LOADED   .../operate.html
+   3.13s  NAVIGATE type push, hashChange true, userInitiated false, to .../operate.html#tab=alerts
                     at show          static/tabs.mjs:124:41
                     at mountTabs     static/tabs.mjs:129:26
                     at mountTabs     static/operate-drawer.mjs:73:16
                     at selectMission static/operate.mjs:758:12
                     at async refresh static/operate.mjs:797:9
+   3.31s  HASH     .../operate.html -> .../operate.html#tab=alerts
+   3.76s  NAV      .../operate.html#tab=alerts  SAME document (timeOrigin 1797472254297.7 -> 1797472254297.7)
+ 242.12s  END      framenavigated 2, document requests 3 (the goto and its two redirects), new documents 1
```

`probe-2.log` (180 s) is the same list with the same stack; only the time differs: the hash was written at **+8.06 s**.
No `pushState`, no `replaceState`, no document request after the load in either run.

## 2. Decision

**(b) A same-document URL update.** `auxiliary/packages/mission/static/tabs.mjs:124` runs `loc.hash = "#tab=alerts"`. It is
reached from `operate.mjs:797` (`refresh`) -> `operate.mjs:758` (`selectMission`) -> `operate-drawer.mjs:73` (`mountTabs`),
once, when the page's first refresh finishes. Same document, no document request.

The two named suspects, checked:

- Server-side flow forward (`routes.ts:401-424`): not it. The only 302 is the one the initial `GET /mission/` gets; the page
  never requests a flow page again.
- Client navigation helpers (`operate.mjs:304`, `page-kit.mjs:28`, reset and mission-menu controllers): not it. None is on
  the stack, and none made a request.

It is intended, so the page keeps it: the drawer's open tab lives in `#tab=` so that a reload or a saved link opens the
same tab (`tabs.mjs:4`, pinned since before this card by `tabs.test.mjs:43`).

### Why it failed A2 on 17 Dec (differs from the card)

The card reads the navigation as happening 2-5 minutes after load, behind A5 and A3. In those two runs A5 and A3 did not
run: A1 to A2 is 3 min 18 s in `run.log`. So the counting window opened about 5 s after the Overlord page loaded, and the
first refresh takes 1-6 s after load on this Overlord. When it is the slower one, the hash write lands inside the window.
Reproduced with the unmodified script's own `pages_checks()` (`a2-before.log`):

```
09:59:25.6  in page m (overlord page 1): load .../operate.html
09:59:26.9  in page o (overlord page 2): load .../operate.html
09:59:28.2  in page m (overlord page 1): push hash change .../operate.html#tab=alerts     before the window
09:59:32.3  counting window opens
09:59:36.1  in page o (overlord page 2): push hash change .../operate.html#tab=alerts     inside the window
10:02:37.0  [A2] FAIL Pages stay put, no reload, light polling (3 min) :: reloads {'m': 0, 'o': 1}, requests/s {'m': 0.66, 'o': 0.82}, 'slow' notes 0
```

## 3. The fix (in the orchestrator's script, not in this repo)

`/home/ngom/trellis-demo/e2e-effibit01.py` is outside the repo, so this change is **not in the branch diff**. It is already
applied; backup `e2e-effibit01.py.bak-20261217-1003` and diff `e2e-a2.diff` are in the folder above. Two things changed:

1. A reload is a main-frame document request that is not a redirect hop. Same-document URL changes are printed in the line.
2. A second bug in the same count: sync Playwright delivers events only inside its own calls, and A2 waited with
   `time.sleep`. Nothing from the last 90 s had arrived when `reloads` was computed, so **a real reload in the second half
   passed**. It now waits with `page.wait_for_timeout`. This also makes `requests/s` cover all 180 s: the same pages read
   about 1.3-1.4/s where the old count said 0.68 (limit unchanged, 3/s).

New function, above `pages_checks`:

```python
def a2_watch(page, key, reqs, navs, same):
    """A2's counters for one page. A reload is a NEW document: a document request of the main frame (a 302 chain is one).
    A hash change or pushState sends no request, though playwright fires framenavigated for it: those URLs go in `same`
    and are printed in the check's line. (Kheira card t_4765ca8a)"""
    committing = [False]

    def on_request(r):
        reqs[key] += 1
        if r.resource_type == "document" and r.frame == page.main_frame and r.redirected_from is None:
            navs[key] += 1
            committing[0] = True

    def on_navigated(f):
        if f != page.main_frame:
            return
        if not committing[0]:
            same[key].append(f.url)
        committing[0] = False

    page.on("request", on_request)
    page.on("framenavigated", on_navigated)
```

In `pages_checks`, the four `page.on(...)` lines become:

```python
        same = {"m": [], "o": []}
        pm = ctx.new_page()
        a2_watch(pm, "m", reqs, navs, same)
        ...
        a2_watch(po, "o", reqs, navs, same)
```

The changed `a2`:

```python
            def a2():
                # sync playwright hands over events only inside its own calls: take the older ones first, and wait with
                # wait_for_timeout (after a time.sleep a reload in the last 90 s was never counted)
                po.wait_for_timeout(100)
                r0, n0, s0 = dict(reqs), dict(navs), {k: len(v) for k, v in same.items()}
                t = 180
                for page in (pm, po):
                    page.bring_to_front(); page.wait_for_timeout(t / 2 * 1000)
                rate = {k: round((reqs[k] - r0[k]) / t, 2) for k in reqs}
                reloads = {k: navs[k] - n0[k] for k in navs}
                urls = {k: v[s0[k]:] for k, v in same.items()}
                slow = pm.locator("text=slow to answer").count() + po.locator("text=slow to answer").count()
                pm.screenshot(path=os.path.join(OUT, "A2-effibit01-page.png")); po.screenshot(path=os.path.join(OUT, "A2-overlord-page.png"))
                return all(v == 0 for v in reloads.values()) and max(rate.values()) < 3 and slow == 0, f"reloads {reloads}, same-document URL changes {urls}, requests/s {rate}, 'slow' notes {slow}"
```

## 4. Proof

**Failing before, passing after.** `a2_selftest.py <script>` runs the script's own `pages_checks()` in real Chrome against
two local pages (window shortened to 16 s), one case per run.

Before (backup script):

```
FAIL hash change          want reloads o=0 and #tab=alerts in the line  ->  FAIL reloads {'m': 0, 'o': 1}, requests/s {'m': 0.0, 'o': 0.0}, 'slow' notes 0
FAIL pushState            want reloads o=0 and ?x=1 in the line  ->  FAIL reloads {'m': 0, 'o': 1}, requests/s {'m': 0.0, 'o': 0.0}, 'slow' notes 0
ok   302 chain            want reloads o=1  ->  FAIL reloads {'m': 0, 'o': 1}, requests/s {'m': 0.0, 'o': 0.19}, 'slow' notes 0
ok   reload, first half   want reloads o=1  ->  FAIL reloads {'m': 0, 'o': 1}, requests/s {'m': 0.0, 'o': 0.06}, 'slow' notes 0
FAIL reload, second half  want reloads o=1  ->  PASS reloads {'m': 0, 'o': 0}, requests/s {'m': 0.0, 'o': 0.0}, 'slow' notes 0
2/5 cases right
```

After:

```
ok   hash change          want reloads o=0 and #tab=alerts in the line  ->  PASS reloads {'m': 0, 'o': 0}, same-document URL changes {'m': [], 'o': ['http://127.0.0.1:40357/mission/#tab=alerts']}, requests/s {'m': 0.0, 'o': 0.0}, 'slow' notes 0
ok   pushState            want reloads o=0 and ?x=1 in the line  ->  PASS reloads {'m': 0, 'o': 0}, same-document URL changes {'m': [], 'o': ['http://127.0.0.1:40357/mission/?x=1']}, requests/s {'m': 0.0, 'o': 0.0}, 'slow' notes 0
ok   302 chain            want reloads o=1  ->  FAIL reloads {'m': 0, 'o': 1}, same-document URL changes {'m': [], 'o': []}, requests/s {'m': 0.0, 'o': 0.19}, 'slow' notes 0
ok   reload, first half   want reloads o=1  ->  FAIL reloads {'m': 0, 'o': 1}, same-document URL changes {'m': [], 'o': []}, requests/s {'m': 0.0, 'o': 0.06}, 'slow' notes 0
ok   reload, second half  want reloads o=1  ->  FAIL reloads {'m': 0, 'o': 1}, same-document URL changes {'m': [], 'o': []}, requests/s {'m': 0.0, 'o': 0.06}, 'slow' notes 0
5/5 cases right
```

`probe_nav.py --selftest` has the same four base cases for its own helper (hash 0, pushState 0, 302 chain 1, reload 1).

**The same probe on the Overlord afterwards**, 180 s (`probe-3-after.log`):

```
+   4.43s  NAVIGATE type push, hashChange true, to .../operate.html#tab=alerts   (same stack, tabs.mjs:124)
+   4.65s  NAV      .../operate.html#tab=alerts  SAME document (timeOrigin 1797473510464.7 -> 1797473510464.7)
+ 182.51s  END      .../operate.html#tab=alerts  reloads 0 (the goto itself is not one), framenavigated 2, document requests 3, requests/s 1.72
```

Screenshot at the end of it: `97-v131-a2-overlord-navigation/overlord-after-probe.png`.

**A2 itself on the Overlord afterwards**, 3 min, both pages (`a2-after.log`). The hash write landed inside the window again,
the case that failed before:

```
10:08:25.7  counting window opens
10:08:27.0  in page o (overlord page 2): push hash change .../operate.html#tab=alerts
10:11:28.1  [A2] PASS Pages stay put, no reload, light polling (3 min) :: reloads {'m': 0, 'o': 0}, same-document URL changes {'m': [], 'o': ['https://trellis-overlord-ryzen.tail0abc12.ts.net/mission/static/operate.html#tab=alerts']}, requests/s {'m': 1.31, 'o': 1.41}, 'slow' notes 0
```

`a2_check.py` ran it with **both** pages on the Overlord (effibit01 was never contacted), so `m` here is a second Overlord
page. effibit01's own page under the new count is for the orchestrator's next e2e run.

## 5. Tests in the repo

No page code changed, so these are pins and pass before and after:

- `operate.test.mjs`, "A2: the page's own refresh, feed and timers never navigate or reload; its only URL write is #tab= once".
- `routes.test.ts`, "GET /mission/static/operate.html answers 302 to the join page while the flow step is join". The other
  302 cases (`/mission/` on all five steps, `operate.html` on the rest) were already pinned in `ui_pages.test.ts`.

## 6. Seen, not fixed (outside this card)

- `tabs.mjs:124` writes the hash with `location.hash =`, which **pushes a history entry** (`type: push` in the log). After
  opening the Operation page, the owner's first Back press only removes `#tab=alerts`. `history.replaceState` would avoid
  that. `tabs.mjs` is not owned by this card.
- Every probe run logs on load two 404s, one 503 and `Refused to apply style from '.../mission/static/undefined'`, so
  something on the Operation page builds a stylesheet URL from `undefined`. Not related to navigation.
