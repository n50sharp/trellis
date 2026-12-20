import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { obj, str, int, opt } from "@earendil-works/pi-schema";
import { Registry, capText, crossToolsetMentions, ToolError, TOOL_IMAGE_MAX_BYTES, TOOL_IMAGE_MAX_WIDTH, type ToolSpec } from "./registry.ts";
import { VISION_MAX_IMAGE_BYTES } from "./vision.ts";
import { builtinTools } from "./index.ts";
import { makeCtx, text, tempDir, rmrf } from "./testutil.ts";

function spec(over: Partial<ToolSpec> = {}): ToolSpec {
  return {
    name: "echo",
    description: "Echo a value.",
    schema: obj({ v: str(), n: opt(int()) }),
    toolset: "test",
    available: () => true,
    timeoutMs: 1000,
    maxResultBytes: 1000,
    parallelSafe: true,
    async run(args: any) {
      return `echo ${args.v}`;
    },
    ...over,
  };
}

test("register, list, forAgent by toolset, duplicate and bad names refused", () => {
  const r = new Registry();
  r.register(spec());
  r.register(spec({ name: "other", toolset: "x" }));
  assert.deepEqual(r.list().map((t) => t.name), ["echo", "other"]);
  assert.deepEqual(r.forAgent(["x"]).map((t) => t.name), ["other"]);
  assert.deepEqual(r.forAgent([]).length, 0);
  assert.throws(() => r.register(spec()), /already registered/);
  assert.throws(() => r.register(spec({ name: "Bad-Name" })), /must match/);
});

test("toAgentTools: pi-agent-core shape, execution mode, unavailable tools hidden", async () => {
  const r = new Registry();
  r.register(spec());
  r.register(spec({ name: "seq", parallelSafe: false, replay: "safe" }));
  r.register(spec({ name: "nope", available: () => "missing binary" }));
  r.register(spec({ name: "off", available: () => false }));
  r.register(spec({ name: "boom", available: () => { throw new Error("x"); } }));
  const ctx = makeCtx("/tmp");
  const tools = await r.toAgentTools(ctx);
  assert.deepEqual(tools.map((t) => t.name), ["echo", "seq"]);
  assert.equal(tools[0]!.executionMode, "parallel");
  assert.equal(tools[1]!.executionMode, "sequential");
  assert.equal(tools[1]!.replay, "safe");
  assert.equal(tools[0]!.label, "echo");
  assert.equal((tools[0]!.parameters as any).type, "object");
  const res = await tools[0]!.execute("call-1", { v: "hi" });
  assert.equal(text(res), "echo hi");
  assert.equal(res.isError, undefined);
  const av = await r.availability(ctx);
  assert.deepEqual(av.hidden.map((h) => h.name), ["nope", "off", "boom"]);
  assert.equal(av.hidden[0]!.reason, "missing binary");
  assert.deepEqual((await r.toAgentTools(ctx, ["none"])).length, 0);
});

test("invalid arguments become an error result", async () => {
  const r = new Registry().register(spec());
  const res = await r.runTool("echo", { v: 3 }, makeCtx("/tmp"));
  assert.equal(res.isError, true);
  assert.match(text(res), /^E_BAD_REQUEST invalid arguments for echo/);
});

test("unknown tool becomes an error result", async () => {
  const res = await new Registry().runTool("ghost", {}, makeCtx("/tmp"));
  assert.equal(res.isError, true);
  assert.match(text(res), /E_NOT_FOUND unknown tool ghost/);
});

test("timeout -> error result 'timed out after Ns' and the tool signal is aborted", async () => {
  let sawAbort = false;
  const r = new Registry().register(
    spec({
      timeoutMs: 200,
      run: (_a, _c, signal) =>
        new Promise((resolve) => {
          signal.addEventListener("abort", () => {
            sawAbort = true;
            resolve("late");
          });
        }),
    }),
  );
  const res = await r.runTool("echo", { v: "x" }, makeCtx("/tmp"));
  assert.equal(res.isError, true);
  assert.equal(text(res), "E_TIMEOUT echo timed out after 0.2s");
  assert.equal(sawAbort, true);
});

test("exceptions become error results, never thrown; ToolError keeps its code", async () => {
  const r = new Registry()
    .register(spec({ name: "throws", run: async () => { throw new Error("kaput"); } }))
    .register(spec({ name: "sync_throws", run: (() => { throw new TypeError("sync"); }) as any }))
    .register(spec({ name: "tool_err", run: async () => { throw new ToolError("E_CONFLICT", "two of them"); } }));
  const a = await r.runTool("throws", { v: "1" }, makeCtx("/tmp"));
  assert.equal(a.isError, true);
  assert.equal(text(a), "E_INTERNAL throws failed: kaput");
  const b = await r.runTool("sync_throws", { v: "1" }, makeCtx("/tmp"));
  assert.match(text(b), /E_INTERNAL sync_throws failed: sync/);
  const c = await r.runTool("tool_err", { v: "1" }, makeCtx("/tmp"));
  assert.equal(text(c), "E_CONFLICT two of them");
});

test("outer abort ends the call with an error result", async () => {
  const r = new Registry().register(spec({ run: (_a, _c, s) => new Promise((res) => s.addEventListener("abort", () => res("x"))) }));
  const ac = new AbortController();
  const p = r.runTool("echo", { v: "x" }, makeCtx("/tmp"), ac.signal);
  setTimeout(() => ac.abort(), 20);
  const res = await p;
  assert.equal(res.isError, true);
  assert.match(text(res), /E_STOPPED/);
});

test("result cap without blob store: cut note says full result not stored", async () => {
  const big = "a".repeat(5000);
  const r = new Registry().register(spec({ maxResultBytes: 300, run: async () => big }));
  const res = await r.runTool("echo", { v: "x" }, makeCtx("/tmp"));
  const t = text(res);
  assert.ok(Buffer.byteLength(t) < 400, `got ${Buffer.byteLength(t)} bytes`);
  assert.match(t, /\[cut: 4700 bytes, full result not stored\]/);
  assert.ok(t.startsWith("a".repeat(200)));
  assert.ok(t.endsWith("a".repeat(100)));
  assert.equal(res.details.cut?.totalBytes, 5000);
});

test("result cap with blobPut: full text stored, note carries the sha", async () => {
  const big = "b".repeat(3000);
  const stored: string[] = [];
  const core = {
    async blobPut(data: string | Uint8Array) {
      stored.push(String(data));
      return { sha256: createHash("sha256").update(String(data)).digest("hex") };
    },
  };
  const r = new Registry().register(spec({ maxResultBytes: 300, run: async () => big }));
  const res = await r.runTool("echo", { v: "x" }, makeCtx("/tmp", { core }));
  const sha = createHash("sha256").update(big).digest("hex");
  assert.equal(stored[0], big);
  assert.match(text(res), new RegExp(`\\[cut: 2700 bytes, full result in blob ${sha}\\]`));
  assert.equal(res.details.cut?.blob, sha);
});

test("result cap: failing blobPut falls back to 'not stored'; error bodies are capped too", async () => {
  const core = { blobPut: async () => { throw new Error("E_UNAVAILABLE"); } };
  const r = new Registry().register(spec({ maxResultBytes: 200, run: async () => { throw new Error("x".repeat(2000)); } }));
  const res = await r.runTool("echo", { v: "x" }, makeCtx("/tmp", { core }));
  assert.equal(res.isError, true);
  assert.match(text(res), /full result not stored/);
  assert.ok(Buffer.byteLength(text(res)) < 300);
});

test("capText never splits a UTF-8 character", async () => {
  const s = "é".repeat(1000); // 2 bytes each
  const r = await capText(s, 101);
  assert.ok(!r.text.includes("�"));
  assert.ok(r.cut);
  assert.equal((await capText("short", 100)).text, "short");
});

test("built-in descriptions and schemas never name tools of other toolsets", () => {
  assert.deepEqual(crossToolsetMentions(builtinTools()), []);
  // the check itself works
  const bad = [spec({ name: "alpha", toolset: "a", description: "use beta first" }), spec({ name: "beta", toolset: "b" })];
  assert.deepEqual(crossToolsetMentions(bad), [{ tool: "alpha", mentions: "beta" }]);
});

test("endSession runs cleanups once", async () => {
  const r = new Registry();
  let n = 0;
  r.session("s1").cleanups.push(() => void n++);
  await r.endSession("s1");
  await r.endSession("s1");
  assert.equal(n, 1);
});

test("timeout message formats whole seconds", async () => {
  const ws = tempDir();
  try {
    const r = new Registry().register(spec({ timeoutMs: 1000, run: () => new Promise(() => {}) }));
    const res = await r.runTool("echo", { v: "x" }, makeCtx(ws));
    assert.equal(text(res), "E_TIMEOUT echo timed out after 1s");
  } finally {
    rmrf(ws);
  }
});

test("R75-4: a tool marked untrusted tags every result it returns, errors included; others carry no tag", async () => {
  const reg = new Registry();
  reg.register(spec({ name: "plain" }));
  reg.register(spec({ name: "from_app", untrusted: true, async run(args: any) { if (args.v === "boom") throw new ToolError("E_X", "bad"); return `data ${args.v}`; } }));
  const ws = tempDir();
  const ctx = { ...makeCtx(ws), toolCallId: "t1" };
  assert.equal((await reg.runTool("from_app", { v: "a" }, ctx)).details.untrusted, true);
  assert.equal((await reg.runTool("from_app", { v: "boom" }, ctx)).details.untrusted, true);
  assert.equal((await reg.runTool("plain", { v: "a" }, ctx)).details.untrusted, undefined);
  rmrf(ws);
});

// ---- v1.4.0 cu4: a tool result may carry one picture (docs/v1.4.0/cu0-computer-use-design.md 5 "Pictures to the model") ----

/** A PNG header (signature + IHDR) with the given size, padded to `total` bytes. */
function png(width: number, height: number, total = 64): Buffer {
  const b = Buffer.alloc(Math.max(total, 33));
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]).copy(b, 0);
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b;
}

/** A JPEG start (SOI, APP0, SOF0) with the given size. */
function jpeg(width: number, height: number): Buffer {
  const app0 = [0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 1, 1, 0, 0, 1, 0, 1, 0, 0];
  const sof0 = [0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1];
  return Buffer.from([0xff, 0xd8, ...app0, ...sof0, 0xff, 0xd9]);
}

function pictureTool(image: { base64: string; mediaType: string; window: string; at?: string }, over: Partial<ToolSpec> = {}): ToolSpec {
  return spec({
    name: "snap",
    schema: obj({}),
    async run() {
      return { text: `window ${image.window}`, image };
    },
    ...over,
  });
}

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

test("cu4: every agent gets the picture next to the text, no model gate (owner 20 Dec: all models take pictures)", async () => {
  const bytes = png(800, 600);
  const b64 = bytes.toString("base64");
  const r = new Registry().register(pictureTool({ base64: b64, mediaType: "image/png", window: "Notepad", at: "10:42:05" }));
  const res = await r.runTool("snap", {}, makeCtx("/nowhere"));
  assert.equal(res.isError, undefined);
  assert.equal(res.content.length, 2);
  assert.deepEqual(res.content[0], { type: "text", text: "window Notepad" }, "no 'picture not shown' line");
  assert.deepEqual(res.content[1], { type: "image", data: b64, mimeType: "image/png" });
  assert.deepEqual(res.details.picture, { window: "Notepad", at: "10:42:05", sha256: sha(bytes), mediaType: "image/png", bytes: bytes.length, width: 800, height: 600, shown: true });
});

test("cu4: the picture never goes into the text cut or the blob store", async () => {
  const bytes = png(1280, 720, 40_000);
  const b64 = bytes.toString("base64");
  const puts: Array<string | Uint8Array> = [];
  const core = { blobPut: async (d: string | Uint8Array) => (puts.push(d), "sha-of-text") };
  const short = new Registry().register(pictureTool({ base64: b64, mediaType: "image/png", window: "Paint", at: "09:00:00" }, { maxResultBytes: 100 }));
  const a = await short.runTool("snap", {}, makeCtx("/nowhere", { core }));
  assert.equal(a.details.cut, undefined, "a big picture does not count against the text cap");
  assert.equal((a.content[1] as { data: string }).data, b64);
  assert.equal(puts.length, 0);

  const long = new Registry().register(
    spec({ name: "snap", schema: obj({}), maxResultBytes: 100, run: async () => ({ text: "x".repeat(500), image: { base64: b64, mediaType: "image/png", window: "Paint", at: "09:00:01" } }) }),
  );
  const b = await long.runTool("snap", {}, makeCtx("/nowhere", { core }));
  assert.ok(b.details.cut, "the text is cut");
  assert.equal(puts.length, 1);
  assert.equal(puts[0], "x".repeat(500), "only the text goes to the blob store");
  assert.equal((b.content[1] as { data: string }).data, b64, "the picture is passed whole");
});

test("cu4: pictures over the width or byte cap, or not JPEG/PNG, are not shown", async () => {
  assert.equal(TOOL_IMAGE_MAX_BYTES, VISION_MAX_IMAGE_BYTES);
  assert.equal(TOOL_IMAGE_MAX_WIDTH, 1280);
  const gif = Buffer.from("GIF89a\x01\x00\x01\x00\x00\x00\x00", "latin1");
  const cases: Array<[Buffer, string, string]> = [
    [png(1920, 1080), "image/png", "picture not shown: 1920 px wide, over the 1280 px cap"],
    [jpeg(1281, 700), "image/jpeg", "picture not shown: 1281 px wide, over the 1280 px cap"],
    [png(100, 100, TOOL_IMAGE_MAX_BYTES + 1), "image/png", `picture not shown: ${TOOL_IMAGE_MAX_BYTES + 1} bytes, over the ${TOOL_IMAGE_MAX_BYTES} byte cap`],
    [gif, "image/gif", "picture not shown: not a JPEG or PNG"],
    [Buffer.from("not an image at all"), "image/png", "picture not shown: not a JPEG or PNG"],
  ];
  for (const [bytes, mediaType, line] of cases) {
    const b64 = bytes.toString("base64");
    const r = new Registry().register(pictureTool({ base64: b64, mediaType, window: "W", at: "10:00:00" }));
    const res = await r.runTool("snap", {}, makeCtx("/nowhere"));
    assert.equal(res.content.length, 1, line);
    assert.equal(text(res), `window W\n${line}`);
    assert.equal(res.details.picture?.shown, false);
    assert.ok(!JSON.stringify(res).includes(b64));
  }
  const bad = new Registry().register(pictureTool({ base64: "@@not base64@@", mediaType: "image/png", window: "W", at: "10:00:00" }));
  assert.equal(text(await bad.runTool("snap", {}, makeCtx("/nowhere"))), "window W\npicture not shown: not valid base64");

  const ok = jpeg(1280, 800);
  const r = new Registry().register(pictureTool({ base64: ok.toString("base64"), mediaType: "image/png", window: "W", at: "10:00:00" }));
  const res = await r.runTool("snap", {}, makeCtx("/nowhere"));
  assert.deepEqual(res.content[1], { type: "image", data: ok.toString("base64"), mimeType: "image/jpeg" }, "the media type comes from the bytes");
  assert.equal(res.details.picture?.width, 1280);
});

// v1.4.0 cu7 step 5: a tool may carry a `computerUse` variant (same name); a turn whose model is flagged computer_use
// (ctx.computerUse) gets that variant's description, schema, validator and run; every other turn gets today's tool.
function cuSpec(): ToolSpec {
  return spec({
    name: "dual",
    description: "Plain tool.",
    schema: obj({ v: str() }),
    async run(a: any) {
      return `plain ${a.v}`;
    },
    computerUse: spec({
      name: "dual",
      description: "Computer use tool.",
      schema: obj({ v: str(), x: opt(int()) }),
      async run(a: any) {
        return `cu ${a.v} ${a.x ?? "-"}`;
      },
    }),
  });
}

test("cu7: a computer_use turn gets the variant's description, schema, validator and run", async () => {
  const r = new Registry().register(cuSpec());
  const [t] = await r.toAgentTools(makeCtx("/tmp", { computerUse: true }));
  assert.equal(t!.description, "Computer use tool.");
  assert.ok("x" in ((t!.parameters as any).properties ?? {}), "the variant's schema");
  assert.equal(text(await t!.execute("c1", { v: "a", x: 3 })), "cu a 3", "the variant's validator accepts x and its run answers");
  assert.equal(text(await r.runTool("dual", { v: "b", x: 4 }, makeCtx("/tmp", { computerUse: true }))), "cu b 4");
});

test("cu7: a model without the flag sees exactly today's tool (schema, validator, run)", async () => {
  const r = new Registry().register(cuSpec());
  const ctx = makeCtx("/tmp");
  const [t] = await r.toAgentTools(ctx);
  assert.equal(t!.description, "Plain tool.");
  assert.deepEqual(t!.parameters, obj({ v: str() }));
  assert.equal(text(await t!.execute("c1", { v: "a" })), "plain a");
  const bad = await r.runTool("dual", { v: "a", x: 3 }, makeCtx("/tmp", { computerUse: false }));
  assert.equal(bad.isError, true, "the plain validator refuses the variant-only field");
  assert.match(text(bad), /E_BAD_REQUEST/);
});

test("cu7: the variant follows the turn's model: a getter read at each schema read and call", async () => {
  const r = new Registry().register(cuSpec());
  let cu = false;
  const ctx = { ...makeCtx("/tmp"), get computerUse() { return cu; } };
  const [t] = await r.toAgentTools(ctx);
  assert.equal(t!.description, "Plain tool.");
  cu = true;
  assert.equal(t!.description, "Computer use tool.", "the model switched to a computer_use model mid-session");
  assert.ok("x" in ((t!.parameters as any).properties ?? {}));
  assert.equal(text(await t!.execute("c2", { v: "z", x: 1 })), "cu z 1");
});
