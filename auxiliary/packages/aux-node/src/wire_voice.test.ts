// R77 (v0.11.2): the overlord's voice route is wired the way the real overlord is: HTTP through the missions chain on the
// canvas server, the socket through the canvas server's one upgrade handler (browser extension first, then voice).
// Real servers and sockets, FakeVoiceEngine, no network beyond loopback / a unix socket.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { startCanvasServer } from "../../canvas/src/server/index.ts";
import type { CoreBridge } from "../../canvas/src/server/types.ts";
import { FakeVoiceEngine } from "../../mission/src/voice/fake_engine.ts";
import type { FleetDelivery } from "./fleet.ts";
import { createVoiceServer } from "../../mission/src/voice/server.ts";
import { startMinionPages } from "./minion_pages.ts";
import { mountMissionHttp, startMissions, type MissionsCorePort, type MissionsHandle } from "./missions.ts";
import { overlordVoiceUpgrade, wireVoiceOverlord } from "./wire_voice.ts";

const PACK = { engine: true, stt: true, tts: true, web: true, available: true, missing: [] };

function wsOpen(url: string): Promise<{ ws: WebSocket; frames: Array<Record<string, unknown>> }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, ["trellis-voice.v1"]);
    const frames: Array<Record<string, unknown>> = [];
    ws.onmessage = (e) => frames.push(JSON.parse(String(e.data)));
    ws.onopen = () => resolve({ ws, frames });
    ws.onerror = () => reject(new Error("socket refused"));
  });
}

async function until<T>(f: () => T | undefined, ms = 3000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = f();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
}

test("wireVoiceOverlord: the socket is offered after the browser extension, and needs the owner's login", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wvoice-"));
  const voice = wireVoiceOverlord({ dir, machine: "ovl", packStatus: () => PACK, createEngine: async () => new FakeVoiceEngine({ texts: { 320: "good morning" } }) });
  const login = (req: http.IncomingMessage): void => {
    if (new URL(req.url ?? "/", "http://x").searchParams.get("login")) req.headers["trellis-login"] = "owner";
  };
  let extSaw = 0;
  const server = http.createServer((req, res) => {
    login(req);
    void voice.http(req, res).then((done) => {
      if (!done) res.writeHead(404).end();
    });
  });
  // what panes.ts mounts: browser extension first, then voice
  server.on("upgrade", (req, socket, head) => {
    login(req);
    extSaw++;
    if (!overlordVoiceUpgrade(req, socket, head)) socket.destroy();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const anon = await wsOpen(`ws://${base}/mission/api/voice`);
    const e = await until(() => anon.frames.find((f) => f.t === "error"));
    assert.equal(e.code, "E_UNAUTHENTICATED");
    const owner = await wsOpen(`ws://${base}/mission/api/voice?login=1`);
    owner.ws.send(JSON.stringify({ t: "hello", lang: "auto" }));
    assert.deepEqual(await until(() => owner.frames.find((f) => f.t === "ready")), { t: "ready", stt: true, tts: true, langs: ["en", "zh"] });
    owner.ws.send(JSON.stringify({ t: "utt", id: "1", rate: 16000, pcm16: Buffer.alloc(640).toString("base64") }));
    assert.equal((await until(() => owner.frames.find((f) => f.t === "text"))).text, "good morning");
    owner.ws.close();
    assert.equal(extSaw, 2);
  } finally {
    await voice();
    assert.equal(overlordVoiceUpgrade({ url: "/mission/api/voice", headers: {} } as never, {} as never), false, "after dispose nothing answers");
    server.closeAllConnections();
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- the real overlord chain: canvas server + startMissions + mountMissionHttp over a unix socket ------------------

class FakeCore implements MissionsCorePort {
  ledger: Array<{ seq: number; event_id: string; kind: string; ts: string; payload: Record<string, unknown> }> = [];
  async hello() {
    return { role: "overlord" };
  }
  async call<T>(method: string): Promise<T> {
    if (method === "fleet.status") return { nodes: [] } as T;
    throw new Error(`unexpected ${method}`);
  }
  subscribe(_kinds: string[], _cb: (d: FleetDelivery) => void) {
    return () => {};
  }
  async ledgerAppend(events: Array<{ kind: string; payload?: unknown }>) {
    return events.map((e) => {
      const seq = this.ledger.length + 1;
      this.ledger.push({ seq, event_id: `ev-${seq}`, kind: e.kind, ts: new Date().toISOString(), payload: (e.payload ?? {}) as Record<string, unknown> });
      return { event_id: `ev-${seq}`, seq, hash: "h" };
    });
  }
  async ledgerRead(from: number, limit: number) {
    return this.ledger.filter((e) => e.seq >= from).slice(0, limit);
  }
  async reply() {}
}

const bridge = {
  async fleetStatus() {
    return { nodes: [] } as never;
  },
  async publishWatch() {
    return true;
  },
  async subscribeLive() {
    return { close() {} };
  },
} as CoreBridge;

function get(sock: string, p: string, login: boolean): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    http
      .get({ socketPath: sock, path: p, headers: login ? { "Trellis-Login": "owner" } : {} }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }));
      })
      .on("error", reject);
  });
}

/** One upgrade over the unix socket; returns the text frames the node sent before it closed. */
function voiceFrames(sock: string, login: boolean): Promise<Array<Record<string, any>>> {
  return new Promise((resolve, reject) => {
    const req = http.request({
      socketPath: sock,
      path: "/mission/api/voice",
      headers: {
        Connection: "Upgrade",
        Upgrade: "websocket",
        "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": randomBytes(16).toString("base64"),
        "Sec-WebSocket-Protocol": "trellis-voice.v1",
        ...(login ? { "Trellis-Login": "owner" } : {}),
      },
    });
    req.on("error", reject);
    req.on("upgrade", (res, socket, head) => {
      assert.equal(res.headers["sec-websocket-protocol"], "trellis-voice.v1");
      const out: Array<Record<string, any>> = [];
      let buf: Buffer = Buffer.alloc(0);
      const feed = (d: Buffer): void => {
        buf = Buffer.concat([buf, d]);
        for (;;) {
          if (buf.length < 2) return;
          let len = buf[1]! & 0x7f;
          let off = 2;
          if (len === 126) {
            if (buf.length < 4) return;
            len = buf.readUInt16BE(2);
            off = 4;
          }
          if (buf.length < off + len) return;
          if ((buf[0]! & 0x0f) === 1) out.push(JSON.parse(buf.subarray(off, off + len).toString("utf8")));
          buf = buf.subarray(off + len);
        }
      };
      socket.on("data", feed);
      if (head.length) feed(head); // the first frame can arrive with the handshake answer
      socket.on("close", () => resolve(out));
      setTimeout(() => socket.destroy(), 2000).unref();
    });
    req.end();
  });
}

test("the overlord chain: status and assets answer through the missions chain; the socket through the canvas upgrade", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wvoice-chain-"));
  const sock = path.join(dir, "canvas.sock");
  const prev = process.env.TRELLIS_VOICE_DIR;
  process.env.TRELLIS_VOICE_DIR = path.join(dir, "no-voice-pack-here");
  const canvas = await startCanvasServer({ core: bridge, socketPath: sock });
  const missions = (await startMissions({ core: null, missionsCore: new FakeCore(), pollMs: 60_000 })) as MissionsHandle;
  mountMissionHttp(canvas, missions);
  canvas.mountUpgrade((req, socket, head) => overlordVoiceUpgrade(req, socket, head));
  try {
    assert.equal((await get(sock, "/mission/api/voice/status", false)).status, 401);
    const st = await get(sock, "/mission/api/voice/status", true);
    assert.equal(st.status, 200, st.text);
    const body = JSON.parse(st.text);
    assert.equal(body.available, false);
    assert.match(body.reason, /^voice pack not installed on .+/);
    assert.equal((await get(sock, "/mission/api/voice/assets/bundle.min.js", true)).status, 404);
    const anon = await voiceFrames(sock, false);
    assert.equal(anon[0]?.code, "E_UNAUTHENTICATED");
    const owner = await voiceFrames(sock, true);
    assert.equal(owner[0]?.code, "E_VOICE_OFF");
  } finally {
    if (prev === undefined) delete process.env.TRELLIS_VOICE_DIR;
    else process.env.TRELLIS_VOICE_DIR = prev;
    await missions.close();
    await canvas.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- a minion: its own page server offers voice after the same Host / Origin checks as the browser extension ----------

test("a minion page serves voice status, browser files and the socket; a foreign Origin or Host is refused", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wvoice-minion-"));
  const web = path.join(dir, "voice", "web", "vad-web-0.0.31", "dist");
  fs.mkdirSync(web, { recursive: true });
  fs.writeFileSync(path.join(web, "bundle.min.js"), "export const v = 1;\n");
  const voice = createVoiceServer({
    dir: path.join(dir, "voice"),
    machine: "minion-1",
    packStatus: () => PACK,
    createEngine: async () => new FakeVoiceEngine({ texts: { 320: "hi from the minion" } }),
  });
  const h = await startMinionPages({ stateDir: dir, port: 0, join: async () => ({ state: "joined" }), login: () => "sam", voice });
  const base = `127.0.0.1:${h.port}`;
  try {
    const st = await fetch(`http://${base}/mission/api/voice/status`);
    assert.deepEqual(await st.json(), { available: true, stt: true, tts: true, langs: ["en", "zh"] });
    const js = await fetch(`http://${base}/mission/api/voice/assets/bundle.min.js`);
    assert.equal(js.status, 200);
    assert.equal(await js.text(), "export const v = 1;\n");
    assert.equal((await fetch(`http://${base}/mission/api/voice/assets/..%2f..%2fstate.json`)).status, 404);
    const c = await wsOpen(`ws://${base}/mission/api/voice`);
    c.ws.send(JSON.stringify({ t: "hello", lang: "en" }));
    await until(() => c.frames.find((f) => f.t === "ready"));
    c.ws.send(JSON.stringify({ t: "utt", id: "m", rate: 16000, pcm16: Buffer.alloc(640).toString("base64") }));
    assert.equal((await until(() => c.frames.find((f) => f.t === "text"))).text, "hi from the minion");
    c.ws.close();
    // another site's page cannot open the socket, and neither can a request with a Host this page does not answer on
    for (const headers of [{ Origin: "http://evil.example" }, { Host: "evil.example" }]) {
      const refused = await new Promise<boolean>((resolve) => {
        const r = http.request({
          host: "127.0.0.1",
          port: h.port,
          path: "/mission/api/voice",
          headers: { Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": randomBytes(16).toString("base64"), "Sec-WebSocket-Protocol": "trellis-voice.v1", ...headers },
        });
        r.on("upgrade", () => resolve(false));
        r.on("error", () => resolve(true));
        r.on("response", () => resolve(true));
        r.end();
      });
      assert.equal(refused, true, JSON.stringify(headers));
    }
  } finally {
    await h.close();
    await voice.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
