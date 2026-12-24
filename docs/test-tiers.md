# Test tiers: test what a change can break (v1.2.0 T8, R209)

Cheng 12 Dec: "not everything needs to go through a full test every time". A full run is 446 s on all 24 Ryzen
cores. Most changes touch one package, so a card's accept and the merge check test **the packages a change
touches plus the packages that depend on them**, not a fixed list.

## The pieces

| File | What it is |
|---|---|
| `scripts/test_tiers.json` | The map. For each of the 15 workspace packages: its source dir and its direct `@trellis/*` dependencies. Plus the lanes below. Reviewed like code. |
| `scripts/test_tiers.py` | The helper (standard library only). Turns changed paths into the packages to test. |
| `scripts/test_test_tiers.py` | Its tests. Also checks the map against the real `package.json` files and the real imports. |

## The lanes

| Lane | Paths | What a change there runs |
|---|---|---|
| package | `auxiliary/packages/<name>/` | that package and everything that depends on it, through any number of steps |
| core | `core/` | `go` only |
| shared | `auxiliary/contracts/`, `schema/`, `policy/`, `testdata/` (both sides read them) | every package and `go` |
| ignore | `.trail/`, `.sf/`, `scripts/v*_cards.py` (kanban plan files), `docs/test-tiers.md` | nothing (no package test reads them) |
| anything else | `auxiliary/package.json`, `auxiliary/pnpm-lock.yaml`, `scripts/*.sh`, **every other `scripts/*.py` and `scripts/test_tiers.json`**, `docs/` ... | **every package and `go`** (fail safe, never a silent skip) |

The map (`scripts/test_tiers.json`), the helper and the runner library (`scripts/ryzen_test_lib.py`) are deliberately
NOT ignored: they decide which tests run, and neither gate runs the `scripts/test_*.py` tests, so a map or runner edit
must run every package, never none. `docs/` and `scripts/*.sh` stay in "anything else" on purpose: package and go tests read `docs/spec/*`,
`docs/78-v110-design.md`, `scripts/release.sh` and others. Narrow a path only after checking no test reads it.

## Using it

```
python3 scripts/test_tiers.py --changed-from <sha>                 # names, one per line (ryzen-test.sh style)
python3 scripts/test_tiers.py --changed-from <sha> --package tools # plus the packages a card owns, and their dependents
python3 scripts/test_tiers.py --paths auxiliary/packages/pane/src/a.ts   # paths given by hand
python3 scripts/test_tiers.py ... --filter-args                    # "--filter" / "@trellis/<name>" lines for kheira-accept
python3 scripts/test_tiers.py --check                              # map vs package.json; exit 2 on any difference
```

`--changed-from <sha>` compares `<sha>` with the working tree (committed, staged and unstaged changes). A commit
git cannot read exits 2 and prints nothing; a caller must treat that as a failure, never as "nothing to test".
An empty output with exit 0 means the change touches only the ignore lane.

`--check` exits 2 when: a package exists that the map lacks; a dependency in a `package.json` is missing from the
map (or the map lists one that is gone); a package's sources import an `@trellis/*` package its `package.json`
does not declare. When you add a package or a dependency, update the map in the same commit.

## Wiring (two files outside this repo; the orchestrator applies them)

### 1. `~/.local/bin/kheira-accept`: a new `--affected` flag

A card keeps naming the packages it owns with `--filter`; `--affected` adds their dependents and whatever the
diff against `main` touched. If the helper is missing or fails, it falls back to every package.

```diff
@@ kheira-accept
   case $1 in
     --filter) shift; PKGS="$PKGS ${1#@trellis/}";;
     --filter=*) PKGS="$PKGS ${1#--filter=@trellis/}";;
+    --affected) AFFECTED=1;;
   esac
@@ after: [ -n "$PKGS" ] || { echo "kheira-accept: no --filter packages"; exit 2; }
+if [ -n "${AFFECTED:-}" ] && [ -f scripts/test_tiers.py ]; then   # owned + dependents + what the diff touched
+  PKGS=$( { python3 -I scripts/test_tiers.py --changed-from "$(git merge-base HEAD main)" $(printf -- '--package %s ' $PKGS) || python3 -I scripts/test_tiers.py --paths unknown; } | tr '\n' ' ')
+fi
```

### 2. The merge check: the fixed list becomes the affected set

Today (`chain-*.sh`): `ryzen-test.sh $R go skills memory fleet mission aux-node canvas agent-runtime tools pane browser-ext`.
Change to:

```bash
(cd $R && python3 -I scripts/test_tiers.py --check) || fail "tiers map is stale"   # 1 s, every merge: a stale map would under-test all later merges
SET=$(python3 -I $R/scripts/test_tiers.py --changed-from "$(git -C $R merge-base HEAD main)") || fail "affected set"
[ -n "$SET" ] && bash $T/ryzen-test.sh $R $SET    # empty = only the ignore lane changed: nothing to run
```

(`--changed-from` runs git in the current directory: `cd $R` first, or run the helper from the worktree.)

## What it saves (measured on the real history)

The last merges before T8, run through `--paths` with each merge's own file list (this is what the new rule would
have run, of 16 lanes = 15 packages + go):

| Merge | Lanes run |
|---|---|
| 9d5436d6 (a `scripts/*.py` plan file) | none |
| 5a6c5524, ee34441f, b102c61d, a43e4e64, 78c56ca7 (core only) | `go` |
| 0989be3c, b581308c | `aux-node` |
| 11e5ae44 | `aux-node`, `memory` |
| cf393b91 | `aux-node`, `mission` |
| f5abbf2f | `aux-node`, `mission`, `scheduler` |
| c79410df, f6122305, bbaafff6, bbb9076c, 66302223 (touched `scripts/ci.sh`, `docs/` or another unmapped path) | all 16 (fail safe) |

Of these 16 merges: 11 would have run 3 lanes or fewer, 1 would have run nothing, 5 still run everything. Most
of the 5 were a single shell script or doc: narrowing `scripts/*.sh` or `docs/` is a later, per-file decision.

One commit (3633dda8), the same Ryzen script, a change in `tools` (its set is `agent-runtime aux-node skills tools`):

| Run | Lanes | Seconds | Result |
|---|---|---|---|
| all | 16 | 420 (13:44:47 to 13:51:47) | every package `fail 0` |
| affected | 4 | 116 (13:42:35 to 13:44:31) | `fail 0` (agent-runtime 403, aux-node 1067, skills 177, tools 289 passed) |

Same pass/fail, 304 s (72 %) less. The seconds come from the log timestamps (the `testrun` line is not in this table).
The repo's `scripts/ryzen-test.sh` (T7, merged in this base) does print the `testrun` line, but the harness copy the
cards must run (`/home/ngom/trellis-demo/ryzen-test.sh`) does not have the call yet, so these two runs show
`RYZEN_TEST_END` only. Once the orchestrator syncs the harness copy, the same two runs print the `testrun` line
with the smaller set and the seconds saved.
