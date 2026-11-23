// Tests for the structured logger and the log lint (card T103 steps 1-2; PRD E18-S06; design section 4 row
// log.tail). The lint scans every aux/packages/*/src file for logger calls at INFO and above that carry a
// user-content field, and fails on any; a planted bad call in a temp fixture proves it finds them.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  USER_CONTENT_FIELDS,
  LogRing,
  createLogger,
  errorChain,
  fileSink,
  filterRecords,
  formatRecord,
  lintLogCalls,
  lintSource,
  parseLevel,
  parseLogLine,
  parseSince,
  readLogFile,
  redactRecord,
  type LogRecord,
} from "./log.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const packagesDir = path.resolve(here, "..", "..");

function capture(level?: "debug" | "info" | "warn" | "error") {
  const recs: LogRecord[] = [];
  const log = createLogger({ level, sinks: [(r) => recs.push(r)], now: () => new Date("2026-11-23T10:00:00.000Z") });
  return { log, recs };
}

test("records carry ts, level, msg id and fields", () => {
  const { log, recs } = capture();
  log.info("fleet.connected", { node_id: "m1", attempt: 2 });
  assert.deepEqual(recs, [{ ts: "2026-11-23T10:00:00.000Z", level: "info", msg: "fleet.connected", node_id: "m1", attempt: 2 }]);
});

test("user-content fields are refused at INFO and above, kept at DEBUG", () => {
  const { log, recs } = capture("debug");
  for (const f of USER_CONTENT_FIELDS) {
    log.info("x.info", { [f]: "secret user words", ok: 1 });
    log.warn("x.warn", { [f]: "secret" });
    log.error("x.error", { [f]: "secret" });
  }
  log.debug("x.debug", { prompt: "kept at debug" });
  for (const r of recs.filter((r) => r.level !== "debug")) {
    for (const f of USER_CONTENT_FIELDS) assert.equal(f in r, false, `${r.level} kept ${f}`);
    assert.equal(Array.isArray(r.refused), true);
    assert.equal(JSON.stringify(r).includes("secret"), false);
  }
  assert.deepEqual(recs[0], { ts: "2026-11-23T10:00:00.000Z", level: "info", msg: "x.info", ok: 1, refused: ["text"] });
  assert.equal(recs.at(-1)!.prompt, "kept at debug");
  assert.equal(USER_CONTENT_FIELDS.join(","), "text,body,prompt,content,args,result");
});

test("child loggers merge base fields and still refuse user content", () => {
  const { log, recs } = capture();
  const child = log.child({ component: "fleet", body: "base user content" });
  child.info("fleet.sent", { kind: "task.result" });
  assert.equal(recs[0].component, "fleet");
  assert.equal(recs[0].kind, "task.result");
  assert.equal("body" in recs[0], false);
  assert.deepEqual(recs[0].refused, ["body"]);
});

test("level threshold drops lower records", () => {
  const { log, recs } = capture("warn");
  log.debug("a");
  log.info("b");
  log.warn("c");
  log.error("d");
  assert.deepEqual(recs.map((r) => r.msg), ["c", "d"]);
  assert.throws(() => parseLevel("loud"), /level/);
  assert.equal(parseLevel("WARNING"), "warn");
});

test("network errors log the full error chain (cause and AggregateError)", () => {
  const refused4 = Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:4222"), {
    code: "ECONNREFUSED",
    syscall: "connect",
    address: "127.0.0.1",
    port: 4222,
  });
  const refused6 = Object.assign(new Error("connect ECONNREFUSED ::1:4222"), { code: "ECONNREFUSED" });
  const agg = new AggregateError([refused4, refused6], "all addresses failed");
  const top = new Error("fleet: dial overlord", { cause: new Error("nats: connect", { cause: agg }) });
  const chain = errorChain(top);
  assert.deepEqual(
    chain.map((e) => e.message),
    ["fleet: dial overlord", "nats: connect", "all addresses failed", "connect ECONNREFUSED 127.0.0.1:4222", "connect ECONNREFUSED ::1:4222"],
  );
  assert.equal(chain[3].code, "ECONNREFUSED");
  assert.equal(chain[3].port, 4222);

  const { log, recs } = capture();
  log.error("fleet.dial_failed", { err: top });
  const err = recs[0].err as { message: string; chain: { message: string }[] };
  assert.equal(err.message, "fleet: dial overlord");
  assert.equal(err.chain.length, 5);
  assert.equal(err.chain[4].message, "connect ECONNREFUSED ::1:4222");
  // It survives JSON (what the sinks write).
  assert.equal(JSON.parse(JSON.stringify(recs[0])).err.chain[2].name, "AggregateError");
});

test("error chains are cycle-safe and non-Error causes are kept", () => {
  const a = new Error("a");
  const b = new Error("b", { cause: a });
  (a as { cause?: unknown }).cause = b;
  assert.equal(errorChain(b).length, 2);
  assert.deepEqual(errorChain(new Error("x", { cause: "plain string" })).map((e) => e.message), ["x", "plain string"]);
});

test("ring, file sink, filters and since parsing", () => {
  const ring = new LogRing(3);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-log-"));
  const file = path.join(dir, "logs", "aux.jsonl");
  let t = Date.parse("2026-11-23T10:00:00.000Z");
  const log = createLogger({ level: "debug", sinks: [ring.sink, fileSink(file)], now: () => new Date(t) });
  log.debug("d1");
  t += 60_000;
  log.info("i1");
  t += 60_000;
  log.warn("w1");
  t += 60_000;
  log.error("e1");
  assert.deepEqual(ring.records().map((r) => r.msg), ["i1", "w1", "e1"]);

  const all = readLogFile(file);
  assert.equal(all.length, 4);
  const now = t;
  assert.deepEqual(filterRecords(all, { level: "warn" }).map((r) => r.msg), ["w1", "e1"]);
  assert.deepEqual(filterRecords(all, { sinceMs: parseSince("119s", now) }).map((r) => r.msg), ["w1", "e1"]);
  assert.equal(parseSince("2026-11-23T10:00:00Z", now), Date.parse("2026-11-23T10:00:00Z"));
  assert.equal(parseSince("90s", now), now - 90_000);
  assert.equal(parseSince("1h", now), now - 3_600_000);
  assert.equal(parseSince("1d", now), now - 86_400_000);
  assert.throws(() => parseSince("soon", now), /since/);
  assert.equal(readLogFile(path.join(dir, "missing.jsonl")).length, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("parseLogLine, redactRecord and formatRecord", () => {
  assert.equal(parseLogLine("not json"), undefined);
  assert.equal(parseLogLine('{"msg":"x"}'), undefined);
  const r = parseLogLine('{"ts":"2026-11-23T10:00:00.000Z","level":"info","msg":"m","text":"leak","n":1}')!;
  const red = redactRecord(r);
  assert.equal("text" in red, false);
  assert.deepEqual(red.refused, ["text"]);
  assert.equal(formatRecord(red), '2026-11-23T10:00:00.000Z INFO  m n=1 refused=["text"]');
  const dbg = redactRecord({ ts: "t", level: "debug", msg: "m", text: "kept" });
  assert.equal(dbg.text, "kept");
});

test("lint: a planted bad call in a fixture is found", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-loglint-"));
  const src = path.join(dir, "pkg", "src");
  fs.mkdirSync(src, { recursive: true });
  fs.writeFileSync(
    path.join(src, "bad.ts"),
    [
      'import { createLogger } from "x";',
      "const log = createLogger();",
      'log.debug("ok.debug", { prompt });', // DEBUG may carry it
      'log.info("ok.info", { node_id: "a", note: "text: in a string is fine" });',
      "// log.warn(\"commented\", { body })",
      'log.info("bad.shorthand", { prompt });',
      "this.logger.warn(",
      '  "bad.multiline",',
      "  { kind, result: r },",
      ");",
      'ctx.log.error("bad.quoted", { "content": c });',
      "log.info(`bad.template ${x}`, { nested: { args } });",
      'log.info("bad.nested_call", fn({ text }) ? {} : {});', // any user field inside the call is flagged
      "",
    ].join("\n"),
  );
  fs.writeFileSync(path.join(src, "bad.test.ts"), 'log.info("tests are skipped", { text });\n');
  const found = lintLogCalls([path.join(dir, "pkg")]);
  assert.deepEqual(
    found.map((f) => `${path.basename(f.file)}:${f.line}:${f.level}:${f.field}`),
    ["bad.ts:6:info:prompt", "bad.ts:7:warn:result", "bad.ts:11:error:content", "bad.ts:12:info:args", "bad.ts:13:info:text"],
  );
  fs.rmSync(dir, { recursive: true, force: true });
});

test("lintSource ignores strings, comments and non-logger receivers", () => {
  const src = [
    'console.info("x", { text });', // console is not the structured logger
    'catalog.info("x", { text });', // receiver must be a logger name
    '/* log.info("x", { text }) */',
    'const s = `log.info("x", { text })`;',
    'audit.log("x", { text });',
  ].join("\n");
  assert.deepEqual(lintSource(src, "f.ts"), []);
});

test("lint: aux/packages/*/src has no logger call at INFO+ with a user-content field", () => {
  const roots = fs
    .readdirSync(packagesDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => path.join(packagesDir, d.name, "src"))
    .filter((p) => fs.existsSync(p));
  assert.ok(roots.length > 3, "expected to scan the aux packages");
  const found = lintLogCalls(roots);
  assert.deepEqual(found.map((f) => `${path.relative(packagesDir, f.file)}:${f.line} ${f.level} ${f.field}`), []);
});
