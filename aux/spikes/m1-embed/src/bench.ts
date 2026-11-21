// Spike M1 bench: every model x runtime candidate in its own child process, then a table and results.json.
//   node bench.ts [--quick] [--offline] [--only key1,key2] [--out file.json]
// --quick (or M1_QUICK=1): only all-MiniLM-L6-v2 on onnxruntime-node, full corpus, about 30 s plus a 23 MB download;
// this is the run for the Windows host. A full run (about 38 min on the 6-cpu Linux box) writes results.json; a
// partial run (--quick or --only) writes results.local.json (gitignored) unless --out names a file.
// Downloads missing model files into models/ unless --offline. Prints M1_BENCH_DONE at the end.
// Spec: docs/spec/01-prd.md E03-S02; docs/spec/research/13-memory-context-selfmod.md section 1.4.

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { buildCorpus } from "./corpus.ts";
import { CANDIDATES, SPIKE_DIR, download, missingFiles } from "./models.ts";
import type { CandidateResult } from "./run.ts";
import type { RecallScores } from "./retrieval.ts";

const QUICK_KEY = "minilm-l6/onnx-int8";

const CHILD_TIMEOUT_MS = 240_000;

function runChild(key: string): Promise<CandidateResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(SPIKE_DIR, "src", "run.ts"), key], {
      cwd: SPIKE_DIR,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    const timer = setTimeout(() => child.kill("SIGKILL"), CHILD_TIMEOUT_MS);
    child.on("close", (code) => {
      clearTimeout(timer);
      const line = out.split(/\r?\n/).find((l) => l.startsWith("M1_RESULT "));
      if (code === 0 && line) resolve(JSON.parse(line.slice("M1_RESULT ".length)));
      else reject(new Error(`exit ${code ?? "killed after timeout"}: ${(err || out).trim().split(/\r?\n/).slice(-5).join(" | ")}`));
    });
  });
}

const pct = (x: number) => (x * 100).toFixed(1);
const fmt = (s: RecallScores) => `${pct(s.r5)}/${pct(s.r10)} (p ${pct(s.r10Paraphrase)}, x ${pct(s.r10Exact)})`;

async function main() {
  const args = process.argv.slice(2);
  const offline = args.includes("--offline");
  const onlyIdx = args.indexOf("--only");
  const quick = args.includes("--quick") || process.env.M1_QUICK === "1";
  const only = quick ? new Set([QUICK_KEY]) : onlyIdx >= 0 ? new Set(args[onlyIdx + 1].split(",")) : null;
  const outIdx = args.indexOf("--out");
  const outFile = path.resolve(SPIKE_DIR, outIdx >= 0 ? args[outIdx + 1] : only ? "results.local.json" : "results.json");
  const started = performance.now();
  const corpus = buildCorpus();
  const db = new DatabaseSync(":memory:");
  const sqliteVersion = (db.prepare("SELECT sqlite_version() AS v").get() as { v: string }).v;
  db.close();
  console.log(`M1 bench: node ${process.version} ${process.platform}-${process.arch}, sqlite ${sqliteVersion}, ` +
    `${os.cpus().length} cpus, ${corpus.items.length} items, ${corpus.queries.length} queries`);

  const results: CandidateResult[] = [];
  const failures: Array<{ key: string; error: string }> = [];
  for (const c of CANDIDATES) {
    if (only && !only.has(c.key)) continue;
    try {
      if (missingFiles(c).length > 0) {
        if (offline) throw new Error(`model files missing (offline): ${missingFiles(c).join(", ")}`);
        await download(c, (s) => console.log(`  ${s}`));
      }
      const t = performance.now();
      const r = await runChild(c.key);
      results.push(r);
      console.log(`  ok ${c.key} in ${((performance.now() - t) / 1000).toFixed(1)} s`);
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      failures.push({ key: c.key, error });
      console.log(`  FAIL ${c.key}: ${error}`);
    }
  }

  console.log("\nCost (load ms, RSS delta after load / peak MB, ms per embedding at batch 1 / batch 16, weights MB)");
  console.log("| candidate | dim | load ms | RSS load/peak MB | ms/emb b1 / b16 | weights MB |");
  console.log("|---|---:|---:|---:|---:|---:|");
  for (const r of results) {
    console.log(`| ${r.key} | ${r.dim} | ${r.loadMs} | ${r.rssLoadMB} / ${r.rssPeakMB} | ${r.msPerEmbedBatch1} / ${r.msPerEmbedBatch16} | ${r.weightsMB} |`);
  }
  console.log("\nRecall@5/@10 in % (p = @10 on 45 paraphrase queries, x = @10 on 15 exact-identifier queries)");
  if (results[0]) console.log(`BM25 only (FTS5 porter): ${fmt(results[0].eval.bm25)}`);
  console.log("| candidate | variant | vector only | hybrid RRF k=60 |");
  console.log("|---|---|---|---|");
  for (const r of results) {
    for (const name of Object.keys(r.eval.vector)) {
      console.log(`| ${r.key} | ${name} | ${fmt(r.eval.vector[name])} | ${fmt(r.eval.hybrid[name])} |`);
    }
  }
  console.log("\nFusions at full dim, int8 (BM25 weight : vector weight; gated = BM25 joins only for identifier-like queries)");
  for (const r of results) {
    const fusion = r.eval.fusion?.[`int8-${r.dim}`];
    if (!fusion) continue;
    for (const [name, sc] of Object.entries(fusion)) console.log(`| ${r.key} | ${name} | ${fmt(sc)} |`);
  }
  for (const f of failures) console.log(`FAILED ${f.key}: ${f.error}`);

  const report = {
    date: new Date().toISOString(),
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
    cpus: os.cpus().length,
    cpuModel: os.cpus()[0]?.model ?? "",
    sqlite: sqliteVersion,
    items: corpus.items.length,
    queries: corpus.queries.length,
    mode: quick ? "quick" : only ? "only" : "full",
    totalSeconds: Math.round((performance.now() - started) / 1000),
    results,
    failures,
  };
  fs.writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`\nwrote ${outFile} in ${report.totalSeconds} s`);
  console.log("M1_BENCH_DONE");
}

await main();
