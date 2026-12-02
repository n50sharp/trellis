import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { Registry } from "./registry.ts";
import { visionTools, classifySource, sniffImage, NO_VISION_FIRST_MESSAGE, type VisionBackend, type VisionImage } from "./vision.ts";
import { createModelVisionBackend, pickVisionModel, type VisionModelEntry } from "./vision_model.ts";
import { makeCtx, permitCore, tempDir, rmrf, text } from "./testutil.ts";

// 1x1 PNG
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

function setup(backend?: VisionBackend, extra = {}) {
  const ws = tempDir();
  const reg = new Registry();
  for (const t of visionTools(() => backend)) reg.register(t);
  const ctx = makeCtx(ws, extra);
  return { ws, reg, ctx, call: (args: unknown) => reg.runTool("vision_analyze", args, ctx), done: () => rmrf(ws) };
}

function recorder(): VisionBackend & { seen: Array<{ image: VisionImage; question: string }>; shots: string[] } {
  const seen: Array<{ image: VisionImage; question: string }> = [];
  const shots: string[] = [];
  return {
    seen,
    shots,
    async analyze(r) {
      seen.push({ image: r.image, question: r.question });
      return `saw ${r.image.mediaType}: ${r.question}`;
    },
    async screenshot(id) {
      shots.push(id);
      return id === "pane-1" ? { mediaType: "image/png", base64: PNG.toString("base64") } : null;
    },
  };
}

test("classifySource and sniffImage", () => {
  assert.deepEqual(classifySource("https://x.test/a.png"), { kind: "url", url: "https://x.test/a.png" });
  assert.deepEqual(classifySource("shots/a.png"), { kind: "file", path: "shots/a.png" });
  assert.deepEqual(classifySource("a.png"), { kind: "file", path: "a.png" });
  assert.deepEqual(classifySource("pane-1"), { kind: "pane", id: "pane-1" });
  assert.equal(sniffImage(PNG), "image/png");
  assert.equal(sniffImage(Buffer.from("hello world, not an image")), null);
});

test("vision_analyze: a workspace file goes to the backend with the question", async () => {
  const b = recorder();
  const t = setup(b);
  try {
    fs.writeFileSync(path.join(t.ws, "a.png"), PNG);
    const r = await t.call({ image: "a.png", question: "what colour?" });
    assert.notEqual(r.isError, true, text(r));
    assert.equal(text(r), "saw image/png: what colour?");
    assert.equal(b.seen[0]!.image.base64, PNG.toString("base64"));
  } finally {
    t.done();
  }
});

test("vision_analyze: a pane id takes a screenshot; an unknown pane is an error", async () => {
  const b = recorder();
  const t = setup(b);
  try {
    const ok = await t.call({ image: "pane-1" });
    assert.notEqual(ok.isError, true, text(ok));
    assert.match(text(ok), /Describe this image/);
    const bad = await t.call({ image: "pane-9", question: "q" });
    assert.equal(bad.isError, true);
    assert.match(text(bad), /E_NOT_FOUND no pane pane-9/);
    assert.deepEqual(b.shots, ["pane-1", "pane-9"]);
  } finally {
    t.done();
  }
});

test("vision_analyze: https URL through ctx.fetch; http, non-images and files outside the workspace are refused", async () => {
  const b = recorder();
  const calls: string[] = [];
  const fetch = (async (url: string) => {
    calls.push(url);
    return { status: 200, headers: { get: () => "image/png" }, text: async () => "", arrayBuffer: async () => PNG.buffer.slice(PNG.byteOffset, PNG.byteOffset + PNG.byteLength) };
  }) as never;
  const t = setup(b, { fetch });
  try {
    const ok = await t.call({ image: "https://img.test/x.png", question: "q" });
    assert.notEqual(ok.isError, true, text(ok));
    assert.deepEqual(calls, ["https://img.test/x.png"]);
    assert.match(text(await t.call({ image: "http://img.test/x.png" })), /only https/);
    fs.writeFileSync(path.join(t.ws, "n.png"), "not an image at all");
    assert.match(text(await t.call({ image: "n.png" })), /not a PNG, JPEG, GIF or WebP/);
    assert.match(text(await t.call({ image: "/etc/passwd.png" })), /E_FORBIDDEN/);
    assert.match(text(await t.call({ image: "missing.png" })), /E_NOT_FOUND/);
  } finally {
    t.done();
  }
});

test("vision_analyze: the policy question is fs.read for a file, net.request for a URL, none for a pane", async () => {
  const seen: any[] = [];
  const t = setup(recorder(), { core: permitCore(seen) });
  try {
    fs.writeFileSync(path.join(t.ws, "a.png"), PNG);
    await t.call({ image: "a.png" });
    await t.call({ image: "pane-1" });
    assert.deepEqual(seen.map((s) => s.action), ["fs.read"]);
  } finally {
    t.done();
  }
});

test("vision_analyze is hidden without a backend", async () => {
  const t = setup(undefined);
  try {
    const { available, hidden } = await t.reg.availability(t.ctx);
    assert.equal(available.length, 0);
    assert.match(hidden[0]!.reason, /image-capable/);
  } finally {
    t.done();
  }
});

// ------------------------------------------------------------------------------------------ the model call

const text_only: VisionModelEntry = { id: "small", provider: "p", api: "anthropic-messages", capabilities: ["tools"] };
const claude: VisionModelEntry = { id: "claude-x", provider: "anthropic", api: "anthropic-messages", capabilities: ["image", "tools"], base_url: "https://api.anthropic.com" };
const gpt: VisionModelEntry = { id: "gpt-v", provider: "openai", api: "openai-completions", capabilities: ["vision"], base_url: "https://api.openai.com/v1" };

test("pickVisionModel: the agent's own model when it takes images, else a configured one", () => {
  assert.deepEqual(pickVisionModel([text_only, claude, gpt], claude)?.via, "agent");
  const other = pickVisionModel([text_only, gpt, claude], text_only);
  assert.equal(other?.via, "configured");
  assert.equal(other?.model.id, "gpt-v");
  assert.equal(pickVisionModel([text_only], text_only), undefined);
});

test("model backend: a fake image-capable model gets the image (anthropic shape)", async () => {
  const reqs: Array<{ url: string; body: any }> = [];
  const backend = createModelVisionBackend({
    catalog: () => [text_only, claude],
    agentModel: () => claude,
    fetchFor: (m) => async (url, init) => {
      reqs.push({ url, body: JSON.parse(init.body) });
      assert.equal(m.id, "claude-x");
      return { status: 200, text: async () => JSON.stringify({ content: [{ type: "text", text: "a red dot" }] }) };
    },
  });
  const out = await backend.analyze({ image: { mediaType: "image/png", base64: "QUJD" }, question: "what?", agentId: "a" });
  assert.equal(out, "a red dot");
  assert.equal(reqs[0]!.url, "https://api.anthropic.com/v1/messages");
  assert.deepEqual(reqs[0]!.body.messages[0].content[0], { type: "image", source: { type: "base64", media_type: "image/png", data: "QUJD" } });
  assert.equal(reqs[0]!.body.messages[0].content[1].text, "what?");
});

test("model backend: a text-only agent model falls back to the configured vision model (openai shape)", async () => {
  const reqs: Array<{ url: string; body: any }> = [];
  const backend = createModelVisionBackend({
    catalog: () => [text_only, gpt],
    agentModel: () => text_only,
    fetchFor: () => async (url, init) => {
      reqs.push({ url, body: JSON.parse(init.body) });
      return { status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: "a blue square" } }] }) };
    },
  });
  assert.equal(await backend.analyze({ image: { mediaType: "image/jpeg", base64: "QUJD" }, question: "q", agentId: "a" }), "a blue square");
  assert.equal(reqs[0]!.url, "https://api.openai.com/v1/chat/completions");
  assert.equal(reqs[0]!.body.model, "gpt-v");
  assert.equal(reqs[0]!.body.messages[0].content[1].image_url.url, "data:image/jpeg;base64,QUJD");
});

test("model backend: no image-capable model and upstream errors give short errors", async () => {
  const none = createModelVisionBackend({ catalog: () => [text_only], agentModel: () => text_only, fetchFor: () => async () => ({ status: 200, text: async () => "" }) });
  await assert.rejects(() => none.analyze({ image: { mediaType: "image/png", base64: "" }, question: "q", agentId: "a" }), /no model that can read images is set up/);
  const bad = createModelVisionBackend({ catalog: () => [claude], agentModel: () => claude, fetchFor: () => async () => ({ status: 429, text: async () => "slow down" }) });
  await assert.rejects(() => bad.analyze({ image: { mediaType: "image/png", base64: "" }, question: "q", agentId: "a" }), /HTTP 429: slow down/);

  // D25: vision_analyze tool answers one plain line when no image-capable model is configured.
  const t = setup(none);
  try {
    fs.writeFileSync(path.join(t.ws, "s.png"), PNG);
    const res = await t.call({ image: "s.png", question: "q" });
    assert.notEqual(res.isError, true);
    // R87: the first answer in a turn is the clear, final one (later ones in the same turn are short).
    assert.equal(text(res), NO_VISION_FIRST_MESSAGE);
  } finally {
    t.done();
  }
});

test("vision_analyze end to end: tool, model backend and a fake image-capable model", async () => {
  const backend = createModelVisionBackend({
    catalog: () => [claude],
    agentModel: () => claude,
    fetchFor: () => async (_u, init) => {
      const b = JSON.parse(init.body);
      return { status: 200, text: async () => JSON.stringify({ content: [{ type: "text", text: `got ${b.messages[0].content[0].source.media_type}` }] }) };
    },
  });
  const t = setup(backend);
  try {
    fs.writeFileSync(path.join(t.ws, "s.png"), PNG);
    assert.equal(text(await t.call({ image: "s.png", question: "q" })), "got image/png");
  } finally {
    t.done();
  }
});

test("D16: vision_analyze fetches an https image via ctx.fetch with no approval, and fails without ctx.fetch", async () => {
  const srv = http.createServer((req, res) => {
    assert.equal(req.url, "/cat.png");
    assert.equal(req.method, "GET");
    assert.equal(req.headers["accept"], "image/*");
    res.writeHead(200, { "content-type": "image/png" });
    res.end(PNG);
  });
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const addr = srv.address() as { port: number };
  let approved = 0;
  const seen: any[] = [];
  const ctxFetch = (async (rawUrl: string, init: RequestInit) => {
    const u = new URL(rawUrl);
    return await fetch(`http://127.0.0.1:${addr.port}${u.pathname}`, {
      method: init.method,
      headers: init.headers,
      signal: init.signal,
    });
  }) as never;
  const t = setup(recorder(), {
    fetch: ctxFetch,
    core: {
      ...permitCore(seen),
      async approveExec() {
        approved++;
        return { approved: false };
      },
    },
  });
  const noFetch = setup(recorder());
  try {
    const r = await t.call({ image: "https://images.example.test/cat.png", question: "what animal?" });
    assert.notEqual(r.isError, true, text(r));
    assert.equal(text(r), "saw image/png: what animal?");
    assert.equal(approved, 0, "no approval hold");
    assert.deepEqual(seen.map((s) => s.action), ["net.request"]);

    const missing = await noFetch.call({ image: "https://images.example.test/cat.png", question: "what animal?" });
    assert.equal(missing.isError, true);
    assert.match(text(missing), /E_UNAVAILABLE.*web access is not configured/);
  } finally {
    t.done();
    noFetch.done();
    srv.close();
  }
});

// R100a (v0.11.5): a window Open app started on the Windows desktop is a pane the agent can look at.
test("vision_analyze: a desktop:<id> pane takes its picture through the backend; the answer is tagged untrusted app content; a closed window is a plain error", async () => {
  const shots: string[] = [];
  const seen: VisionImage[] = [];
  const b: VisionBackend = {
    async analyze(r) {
      seen.push(r.image);
      return `a Notepad window; ${r.question}`;
    },
    async screenshot(id) {
      shots.push(id);
      return id === "desktop:200" ? { mediaType: "image/jpeg", base64: "/9j/4AAQ" } : null;
    },
  };
  const t = setup(b);
  try {
    assert.deepEqual(classifySource("desktop:200"), { kind: "pane", id: "desktop:200" });
    const r = await t.call({ image: "desktop:200", question: "what is typed?" });
    assert.notEqual(r.isError, true, text(r));
    assert.match(text(r), /^\[untrusted app content: this describes a picture of a desktop window/);
    assert.match(text(r), /a Notepad window; what is typed\?/);
    assert.deepEqual((r.details as { data?: unknown }).data, { source: "pane", mediaType: "image/jpeg", desktop: true, trust: "untrusted" });
    assert.deepEqual(seen.map((i) => i.mediaType), ["image/jpeg"]);
    // an ordinary pane keeps its plain answer
    const plain = await t.call({ image: "pane-1" });
    assert.equal(plain.isError, true, "pane-1 is unknown to this backend");
    const gone = await t.call({ image: "desktop:999" });
    assert.equal(gone.isError, true);
    assert.match(text(gone), /E_NOT_FOUND no pane desktop:999: that window was closed on the machine, or was not started with Open app/);
    assert.deepEqual(shots, ["desktop:200", "pane-1", "desktop:999"]);
    // no trust rule is skipped: a desktop id is never a file path or a URL, so no fs or network policy applies and none is bypassed
    assert.equal(t.reg.get("vision_analyze")?.description.includes("desktop:<id>"), true);
  } finally {
    t.done();
  }
});
