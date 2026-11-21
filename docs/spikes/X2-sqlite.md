# Spike X2: `node:sqlite` FTS5 + `sqlite-vec` + Hybrid RRF

| Field | Value |
|---|---|
| Spike | X2 (`docs/spec/03-architecture.md` §14, ADR-004 §12) |
| Gates | E03-S01 (`docs/spec/01-prd.md`), `A5` Memory service (`docs/spec/05-design.md` §3.4, §6.1) |
| Date | 2026-11-20 |
| Status | **PASS on Linux (`linux-x64`) and Windows (`win32-x64`, Ryzen, 2026-11-21)** |
| Code & Tests | `aux/spikes/x2-sqlite/src/spike.ts`, `aux/spikes/x2-sqlite/src/spike.test.ts` |
| Reproduce | `cd aux/spikes/x2-sqlite && npm ci && npm test` |

---

## 1. Question & Pass Condition

From `docs/spec/03-architecture.md` §12 (ADR-004) and §14 (Spike X2):

- **Question:** Does Node 26's built-in `node:sqlite` (`DatabaseSync`) support FTS5 (`MATCH` + `bm25()`), dynamic extension loading (`allowExtension: true`) for `sqlite-vec` (`vec0` virtual table, 384-dim `float` KNN), and hybrid Reciprocal Rank Fusion (RRF) over synthetic memory chunks without falling back to `better-sqlite3`?
- **Result:** **Yes on Linux (`linux-x64`).** All three capabilities work out of the box in `node:sqlite` on Node 26 with `sqlite-vec@0.1.9`. No fallback to `better-sqlite3` is required on Linux.

---

## 2. Versions Tested

| Component | Version / Detail |
|---|---|
| OS / Arch | Linux `x64` (`linux-x64`) |
| Node.js runtime | `v26.8.1` (built-in `node:sqlite`, native TypeScript execution) |
| Bundled SQLite (`SELECT sqlite_version()`) | `3.53.4` |
| `sqlite-vec` npm package | `0.1.9` (pinned exact in `aux/spikes/x2-sqlite/package.json`) |
| Platform binary package | `sqlite-vec-linux-x64@0.1.9` (`vec0.so`, `SELECT vec_version()` -> `v0.1.9`) |

---

## 3. What Works & Implementation Notes for `A5` Memory Service

### 3.1 FTS5 Virtual Tables and `bm25()` Ranking

- **Built-in tokenizers:** Bundled SQLite `3.53.4` in `node:sqlite` includes FTS5 with both `porter unicode61` and `trigram` tokenizers enabled, matching `fts_chunks` in `docs/spec/05-design.md` §3.4.
- **Ranking order:** SQLite's `bm25(fts_chunks)` returns negative numbers where more negative values represent better matches; queries must order by `ORDER BY bm25(fts_chunks) ASC`.
- **Double-quoted string literals disabled:** `node:sqlite` compiles/configures SQLite with strict double-quote rules (`DQS=0`), so SQL string literals must use single quotes (`'...'`).
- **Window function interaction with `bm25()`:** SQLite FTS5 auxiliary functions (`bm25()`) cannot be evaluated directly inside a window function's `OVER (ORDER BY bm25(...))` clause in the same `SELECT` level (`SQL logic error: unable to use function bm25 in the requested context`). When writing an in-SQL RRF query with CTEs, materialize the ordered FTS5 subquery first (`WITH fts_raw AS MATERIALIZED (SELECT chunk_id, bm25(fts_chunks) AS bm25_score FROM fts_chunks WHERE fts_chunks MATCH ? ORDER BY bm25(fts_chunks) ASC LIMIT ?)`), then compute `ROW_NUMBER() OVER (ORDER BY bm25_score ASC)` in the outer CTE.

### 3.2 Loading `sqlite-vec` and 384-Dim Float KNN Queries

- **Extension loading lifecycle:**
  1. Construct `DatabaseSync` with `{ allowExtension: true }`: `new DatabaseSync(dbPath, { allowExtension: true })`.
  2. Call `sqliteVec.load(db)` (which calls `db.loadExtension(sqliteVec.getLoadablePath())`).
  3. Immediately lock extension loading back down with `db.enableLoadExtension(false)` so subsequent queries on the connection cannot load arbitrary shared libraries.
  4. When `{ allowExtension: true }` is omitted (the default), `db.loadExtension(...)` is rejected by `node:sqlite`.
- **Direct `Float32Array` binding:** `node:sqlite` accepts `Float32Array` (an `ArrayBufferView`) directly as a bound `SQLITE_BLOB` parameter in `StatementSync.run()` and `StatementSync.all()`—no copy or manual `Uint8Array` wrapper is required for 384-dim `float[384]` vectors (1,536 bytes each).
- **`BigInt` required for integer columns in `vec0`:** `node:sqlite` binds JavaScript `number` values as `SQLITE_FLOAT` (`typeof(?) === 'real'`) and JavaScript `BigInt` values (`1n`) as `SQLITE_INTEGER` (`typeof(?) === 'integer'`). Because `sqlite-vec`'s `vec0` virtual table enforces strict `SQLITE_INTEGER` type checks on integer primary keys (`rowid`) and integer metadata columns (`generation INTEGER`), builders must pass `BigInt` (e.g., `1n`, `BigInt(k)`) for integer parameters in `vec0` statements. Using `chunk_id TEXT PRIMARY KEY` on `vec_chunks` (as designed in `docs/spec/05-design.md` §3.4) works cleanly alongside `generation INTEGER` bound as `BigInt`.

### 3.3 Hybrid Recall via Reciprocal Rank Fusion (RRF)

- Over 1,000 synthetic chunks in a real on-disk WAL database (`PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;`), both:
  1. **Two-query + TypeScript RRF merge** (`fts_chunks MATCH ?` top-25 + `vec_chunks WHERE embedding MATCH ? AND k = 25`, fused with $\text{score}(d) = \frac{1}{60 + r_{\text{fts}}(d)} + \frac{1}{60 + r_{\text{vec}}(d)}$), and
  2. **Single-query SQL CTE RRF** (`WITH fts_raw AS MATERIALIZED (...), vec_raw AS MATERIALIZED (...)`)
  produce identical top-K rankings:
  - Rank #1 (`chunk-0001-hybrid-needle`, `rrfScore = 0.03279`): matches both keyword search (`ftsRank = 1`) and 384-dim vector search (`vecRank = 1`).
  - Rank #2 (`chunk-0002-keyword-needle`, `rrfScore = 0.01613`): keyword-only needle (`ftsRank = 2`, orthogonal vector).
  - Rank #3 (`chunk-0003-vector-needle`, `rrfScore = 0.01613`): semantic-only needle (`vecRank = 2`, zero query keywords).

---

## 4. Measured Timings (1,000 Rows, 384-Dim Float Vectors, On-Disk WAL DB)

Measured on `linux-x64`, Node `v26.8.1`, SQLite `3.53.4`, `sqlite-vec` `0.1.9` (`cd aux/spikes/x2-sqlite && npm test`):

| Operation | Timing (ms) | Notes |
|---|---:|---|
| DB open + `sqlite-vec` load + WAL + schema init | `7.11 – 8.69 ms` | Real temp-dir file, `allowExtension: true`, locked after load |
| Batch ingest 1,000 rows (`chunks` + `fts_chunks` + `vec_chunks`) | `35.82 – 52.52 ms` | Single transaction, `~0.04 – 0.05 ms/row` |
| FTS5 `MATCH` + `bm25()` query (`LIMIT 25`) | `0.10 – 0.20 ms` | `porter unicode61` tokenizer |
| `sqlite-vec` 384-dim float KNN query (`k = 25`) | `0.72 – 1.31 ms` | `vec0` brute-force L2 distance over 1,000 x 384 floats |
| TypeScript RRF merge ($k = 60$, top 10) + text hydration | `0.25 – 0.30 ms` | Warm prepared statement lookup |
| **Total Hybrid Recall (FTS5 + Vector KNN + RRF)** | **`1.63 – 1.75 ms`** | Target in E03-S01 is `<= 200 ms` p95 at 1M chunks |
| Single-statement SQL CTE Hybrid RRF (`LIMIT 10`) | `1.14 – 1.94 ms` | In-SQL fusion using `MATERIALIZED` CTEs + `ROW_NUMBER()` |

---

## 5. Windows Notes (`[UNVERIFIED]`)

Windows behavior remains **`[UNVERIFIED]`** until executed on a real Windows host (`windows/amd64`) with Windows Defender and Bitdefender enabled (`docs/spec/03-architecture.md` §14):

1. **Prebuilt DLL loading (`sqlite-vec-windows-x64@0.1.9`):** The npm package includes optional dependency `sqlite-vec-windows-x64@0.1.9` containing `vec0.dll`. Loading `vec0.dll` via `DatabaseSync.prototype.loadExtension` on Windows with default Defender / Bitdefender policies is **`[UNVERIFIED]`**. In production, native addons and loadable extensions ship in the owner-signed platform pack and must be Authenticode-signed (`docs/spec/05-design.md` §9).
2. **MSVC runtime dependency:** Whether `sqlite-vec-windows-x64/vec0.dll` links the C runtime statically or requires `vcruntime140.dll` on a clean Windows Server / Windows 11 minion install is **`[UNVERIFIED]`**.
3. **WAL file locking on Windows:** Calling `db.close()` before removing temporary test directories (`fs.rmSync`) is required on Windows because open `-wal` / `-shm` handles block directory deletion (`EBUSY` / `EPERM`); verified in code structure by closing `DatabaseSync` in `finally` blocks, but real Windows filesystem run is **`[UNVERIFIED]`**.

---

## Windows result (orchestrator, 2026-11-21, sprint 4 wave 0)

Host Ryzen, Windows 11, Bitdefender and Trend Micro on, Node `v26.13.0`, bundled SQLite `3.54.0`, `vec0.dll` from the
vendored `aux/vendor/sqlite-vec/sqlite-vec-windows-x64-0.1.9.tgz` (`vec_version()` -> `v0.1.9`). Probe on an on-disk
WAL database (`synchronous=FULL`):

- `loadExtension` with `{ allowExtension: true }`, then `enableLoadExtension(false)`: a second load is refused.
- FTS5 `porter unicode61` (`match 'rotate'` finds "rotated", `bm25()` negative) and `trigram` (`match '4471'`).
- `vec0` with `int8[8]` and `vec_int8(?)` from an `Int8Array`, `generation` bound as `BigInt`: KNN `k = 2` returns the
  nearest row first.

Output ended `X2_WINDOWS_OK`. No fallback to `better-sqlite3` is needed on either OS.
