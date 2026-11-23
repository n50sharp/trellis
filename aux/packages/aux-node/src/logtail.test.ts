// Tests for the minion log.tail handler (card T103 step 4; PRD E18-S06; design section 4 row log.tail).

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { LogRing, createLogger, fileSink } from "../../aux-sdk/src/log.ts";
import { LOG_TAIL_KIND, attachLogTail, createLogTailHandler, type InboundRequest, type LogTailReply } from "./logtail.ts";

const T0 = Date.parse("2026-11-23T10:00:00.000Z");

function seeded(ring: LogRing, file?: string) {
  let t = T0;
  const sinks = [ring.sink, ...(file ? [fileSink(file)] : [])];
  const log = createLogger({ level: "debug", sinks, now: () => new Date(t) });
  log.debug("d.old");
  t += 60_000;
  log.info("i.old", { node_id: "m1" });
  t += 10 * 60_000;
  log.warn("w.new", { attempt: 3 });
  t += 60_000;
  log.error("e.new", { err: new Error("dial", { cause: new Error("ECONNREFUSED") }) });
  return t;
}

const msgs = (r: LogTailReply) => r.lines.map((l) => JSON.parse(l).msg);

test("filters by level (default info) and since on the minion clock", async () => {
  const ring = new LogRing();
  const now = seeded(ring);
  const h = createLogTailHandler(ring, { now: () => now });
  assert.deepEqual(msgs(await h({})), ["i.old", "w.new", "e.new"]);
  assert.deepEqual(msgs(await h({ level: "debug" })), ["d.old", "i.old", "w.new", "e.new"]);
  assert.deepEqual(msgs(await h({ level: "warn" })), ["w.new", "e.new"]);
  assert.deepEqual(msgs(await h({ since: "5m", level: "debug" })), ["w.new", "e.new"]);
  const e = JSON.parse((await h({ level: "error" })).lines[0]);
  assert.equal(e.err.chain[1].message, "ECONNREFUSED");
});

test("limit keeps the newest lines and marks truncation", async () => {
  const ring = new LogRing();
  const now = seeded(ring);
  const r = await createLogTailHandler(ring, { now: () => now, maxLines: 2 })({ level: "debug", limit: 5 });
  assert.deepEqual(msgs(r), ["w.new", "e.new"]);
  assert.equal(r.truncated, true);
});

test("bad requests reply E_BAD_REQUEST instead of throwing", async () => {
  const h = createLogTailHandler(new LogRing());
  for (const p of [{ level: "loud" }, { since: "soon" }, { limit: 0 }, [1]]) {
    const r = await h(p);
    assert.equal(r.error?.code, "E_BAD_REQUEST", JSON.stringify(p));
    assert.deepEqual(r.lines, []);
  }
});

test("file source re-refuses user content at INFO+ and accepts JSON or base64 payloads", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-logtail-"));
  const file = path.join(dir, "aux.jsonl");
  const now = seeded(new LogRing(), file);
  // A foreign writer slipped user content into the file.
  fs.appendFileSync(file, JSON.stringify({ ts: new Date(now).toISOString(), level: "info", msg: "foreign", prompt: "user words" }) + "\n");
  fs.appendFileSync(file, "garbage line\n");
  const h = createLogTailHandler({ file }, { now: () => now });
  const r = await h(Buffer.from(JSON.stringify({ level: "info", since: "30s" })).toString("base64"));
  assert.deepEqual(msgs(r), ["e.new", "foreign"]);
  assert.equal(r.lines.join("").includes("user words"), false);
  assert.deepEqual(JSON.parse(r.lines[1]).refused, ["prompt"]);
  assert.deepEqual(msgs(await h('{"level":"warn"}')), ["w.new", "e.new"]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("attachLogTail replies on the request's corr_id and detaches", async () => {
  const ring = new LogRing();
  const now = seeded(ring);
  let cb: ((m: InboundRequest) => void) | undefined;
  let kinds: string[] = [];
  const replies: [string, LogTailReply][] = [];
  let done!: () => void;
  const replied = new Promise<void>((r) => (done = r));
  const detach = attachLogTail(
    {
      subscribe(k, f) {
        kinds = k;
        cb = f;
        return () => (cb = undefined);
      },
      async reply(corr, payload) {
        replies.push([corr, payload]);
        done();
      },
    },
    createLogTailHandler(ring, { now: () => now }),
  );
  assert.deepEqual(kinds, [LOG_TAIL_KIND]);
  cb!({ header: { corr_id: "c-1", kind: LOG_TAIL_KIND }, body: { level: "error" } });
  await replied;
  assert.equal(replies[0][0], "c-1");
  assert.deepEqual(msgs(replies[0][1]), ["e.new"]);
  detach();
  assert.equal(cb, undefined);
});
