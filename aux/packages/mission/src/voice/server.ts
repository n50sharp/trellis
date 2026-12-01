// R77 (v0.11.2): the voice route of ONE node: the /mission/api/voice WebSocket (speech to text, text to speech) and the
// two HTTP routes next to it (status, the browser files of the voice pack). Speech stays on the node whose page the owner
// opened; only text crosses the fleet. Specification references:
// - CHANGELOG.md R77 (owner: speech in and voice out in Agent Chat, conversational, free and CPU-only)
// - protocol.ts (the frames), assets.ts (the voice pack folder), engine.ts (SenseVoice + Kokoro behind VoiceEngine)
//
// The node that serves the page mounts this once: the overlord canvas server (aux-node/src/wire_voice.ts) with an
// `authorize` that wants the front door's trellis-login header, a minion page server (aux-node/src/minion_pages.ts)
// after its own Host / Origin checks. The engine starts on the first hello and is closed ENGINE_IDLE_MS after the last
// voice connection ended.
import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import type { Duplex } from "node:stream";
import { acceptWebSocket, type WsConn } from "../browserext/ws.ts";
import { VOICE_FILES, resolveVoiceDir, voiceStatus, type VoiceStatus } from "./assets.ts";
import { createVoiceEngine, type VoiceEngine } from "./engine.ts";
import {
  ENGINE_IDLE_MS,
  MAX_SAY_CHARS,
  MAX_UTT_SAMPLES,
  MAX_VOICE_CONNECTIONS,
  TTS_RATE,
  VOICE_ASSETS_PREFIX,
  VOICE_LANGS,
  VOICE_MESSAGES,
  VOICE_STATUS_PATH,
  VOICE_SUBPROTOCOL,
  VOICE_WS_PATH,
  parsePageFrame,
  pcmFromBase64,
  pcmToBase64,
  type NodeFrame,
  type VoiceErrorCode,
  type VoiceId,
  type VoiceLang,
} from "./protocol.ts";

export interface VoiceServerOptions {
  /** The voice pack folder. Default: resolveVoiceDir(). */
  dir?: string;
  /** This machine's name in the "voice pack not installed on <machine>" line. Default: the host name. */
  machine?: string;
  /** Who may connect or fetch. Absent: everyone who reached this server (a minion page checks Host and Origin before it calls us). */
  authorize?: (req: http.IncomingMessage) => boolean;
  /** Tests: what is in the pack folder. Default: assets.voiceStatus(dir). */
  packStatus?: (dir: string) => VoiceStatus;
  /** Tests: the engine to use. Default: createVoiceEngine(dir). */
  createEngine?: (dir: string) => Promise<VoiceEngine>;
  /** Close the engine this long after the last connection ended. Default ENGINE_IDLE_MS (10 minutes). */
  idleMs?: number;
  onError?: (err: unknown) => void;
}

export interface VoiceServer {
  /** The WebSocket upgrade of /mission/api/voice. Returns false when the path is not ours; true once it took the socket. */
  upgrade(req: http.IncomingMessage, socket: Duplex, head?: Buffer): boolean;
  /** GET /mission/api/voice/status and GET /mission/api/voice/assets/<name>. True when it answered. */
  http(req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean>;
  /** Ends every connection and closes the engine. */
  close(): Promise<void>;
}

/** What the browser may fetch from the pack: the 'web' group's kept files, by bare file name (no licence texts). */
function webAssets(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const f of VOICE_FILES) {
    if (f.group !== "web" || !f.archive) continue;
    for (const k of f.archive.keep) {
      if (k.endsWith("/") || !/\.(js|mjs|wasm|onnx)$/.test(k)) continue;
      out.set(path.posix.basename(k), path.join(dir, ...f.relPath.split("/"), ...k.split("/")));
    }
  }
  return out;
}

const ASSET_TYPES: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".wasm": "application/wasm",
  ".onnx": "application/octet-stream",
};

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  res.end(JSON.stringify(body));
}

function sendError(res: http.ServerResponse, status: number, code: string, message: string): void {
  sendJson(res, status, { error: { code, message } });
}

interface SayJob {
  id: VoiceId;
  text: string;
  lang?: VoiceLang;
  cancelled: boolean;
}

interface Conn {
  ws: WsConn;
  helloed: boolean;
  queue: SayJob[];
  current: SayJob | null;
  pumping: boolean;
  utts: number;
}

/** Utterances one connection may have waiting at the engine. */
const MAX_PENDING_UTTS = 4;
/** Base64 text of a 30 s utterance is this long; anything longer is too long before it is decoded. */
const MAX_UTT_B64 = Math.ceil((MAX_UTT_SAMPLES * 2) / 3) * 4 + 4;

export function createVoiceServer(opts: VoiceServerOptions = {}): VoiceServer {
  const dir = opts.dir ?? resolveVoiceDir();
  const packStatus = opts.packStatus ?? ((d: string) => voiceStatus(d));
  const makeEngine = opts.createEngine ?? ((d: string) => createVoiceEngine(d));
  const idleMs = opts.idleMs ?? ENGINE_IDLE_MS;
  const onError = opts.onError ?? (() => {});
  const machine = (): string => {
    if (opts.machine) return opts.machine;
    try {
      return os.hostname() || "this machine";
    } catch {
      return "this machine";
    }
  };

  const conns = new Set<Conn>();
  let engineP: Promise<VoiceEngine> | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let sttTail: Promise<unknown> = Promise.resolve();

  const status = (): { available: boolean; stt: boolean; tts: boolean; langs: VoiceLang[]; reason?: string } => {
    const s = packStatus(dir);
    const base = { available: s.available, stt: s.engine && s.stt, tts: s.engine && s.tts, langs: [...VOICE_LANGS] };
    return s.available ? base : { ...base, reason: `voice pack not installed on ${machine()}` };
  };

  const getEngine = (): Promise<VoiceEngine> => {
    if (!engineP) {
      const p = makeEngine(dir);
      engineP = p;
      p.catch(() => {
        if (engineP === p) engineP = null; // a failed start is tried again on the next hello
      });
    }
    return engineP;
  };

  const closeEngineIfIdle = (): void => {
    idleTimer = null;
    if (conns.size > 0 || !engineP) return;
    const p = engineP;
    engineP = null;
    p.then((e) => e.close()).catch(() => {});
  };

  const send = (c: Conn, frame: NodeFrame): void => {
    c.ws.send(JSON.stringify(frame));
  };
  const fail = (c: Conn, code: VoiceErrorCode, id?: VoiceId): void => {
    send(c, { t: "error", code, message: VOICE_MESSAGES[code], ...(id !== undefined ? { id } : {}) });
  };

  const pump = async (c: Conn): Promise<void> => {
    if (c.pumping) return;
    c.pumping = true;
    try {
      while (c.queue.length > 0 && !c.ws.closed) {
        const job = c.queue.shift()!;
        c.current = job;
        const t0 = Date.now();
        try {
          const engine = await getEngine();
          let seq = 0;
          let lastSent = false;
          await engine.tts(job.text, {
            ...(job.lang ? { lang: job.lang } : {}),
            onChunk: (pcm, last) => {
              if (job.cancelled || c.ws.closed) return;
              if (last) lastSent = true;
              send(c, { t: "pcm", id: job.id, seq: seq++, rate: TTS_RATE, pcm16: pcmToBase64(pcm), last });
            },
          });
          if (job.cancelled) continue;
          if (!lastSent) send(c, { t: "pcm", id: job.id, seq: seq++, rate: TTS_RATE, pcm16: "", last: true });
          send(c, { t: "said", id: job.id, ms: Date.now() - t0 });
        } catch (err) {
          onError(err);
          if (!job.cancelled) fail(c, "E_ENGINE", job.id);
        } finally {
          c.current = null;
        }
      }
    } finally {
      c.pumping = false;
    }
  };

  const transcribe = (c: Conn, id: VoiceId, pcm: Int16Array): void => {
    c.utts++;
    const run = sttTail.then(async () => (await getEngine()).stt(pcm));
    sttTail = run.catch(() => {});
    run.then(
      (r) => send(c, { t: "text", id, text: r.text, lang: r.lang, ms: r.ms }),
      (err) => {
        onError(err);
        fail(c, "E_ENGINE", id);
      },
    ).finally(() => {
      c.utts--;
    });
  };

  const interrupt = (c: Conn): void => {
    for (const j of c.queue) j.cancelled = true;
    c.queue.length = 0;
    if (c.current) c.current.cancelled = true;
  };

  const onMessage = async (c: Conn, text: string): Promise<void> => {
    const p = parsePageFrame(text);
    if (!p.ok) return fail(c, "E_BAD_FRAME", p.id);
    const f = p.frame;
    switch (f.t) {
      case "hello": {
        if (idleTimer) {
          clearTimeout(idleTimer);
          idleTimer = null;
        }
        try {
          await getEngine();
        } catch (err) {
          onError(err);
          const off = (err as { code?: unknown })?.code === "E_VOICE_OFF";
          fail(c, off ? "E_VOICE_OFF" : "E_ENGINE");
          if (off) c.ws.close(1000, "voice off");
          return;
        }
        c.helloed = true;
        const s = status();
        send(c, { t: "ready", stt: s.stt, tts: s.tts, langs: s.langs });
        return;
      }
      case "bye":
        c.ws.close(1000, "bye");
        return;
      case "interrupt":
        interrupt(c);
        return;
      case "utt": {
        if (!c.helloed) return fail(c, "E_BAD_FRAME", f.id);
        if (f.pcm16.length > MAX_UTT_B64) return fail(c, "E_TOO_LONG", f.id);
        const pcm = pcmFromBase64(f.pcm16);
        if (!pcm || pcm.length === 0) return fail(c, "E_BAD_FRAME", f.id);
        if (pcm.length > MAX_UTT_SAMPLES) return fail(c, "E_TOO_LONG", f.id);
        if (c.utts >= MAX_PENDING_UTTS) return fail(c, "E_BUSY", f.id);
        transcribe(c, f.id, pcm);
        return;
      }
      case "say": {
        if (!c.helloed) return fail(c, "E_BAD_FRAME", f.id);
        if (Array.from(f.text).length > MAX_SAY_CHARS) return fail(c, "E_TOO_LONG", f.id);
        if (f.text.trim() === "") return fail(c, "E_BAD_FRAME", f.id);
        c.queue.push({ id: f.id, text: f.text, ...(f.lang ? { lang: f.lang } : {}), cancelled: false });
        void pump(c);
        return;
      }
    }
  };

  const accept = (req: http.IncomingMessage, socket: Duplex): void => {
    const ws = acceptWebSocket(req, socket, VOICE_SUBPROTOCOL);
    if (!ws) return;
    const c: Conn = { ws, helloed: false, queue: [], current: null, pumping: false, utts: 0 };
    const refuse = (code: VoiceErrorCode, close: number): void => {
      fail(c, code);
      ws.close(close, code);
    };
    if (opts.authorize && !opts.authorize(req)) return refuse("E_UNAUTHENTICATED", 1008);
    if (!status().available) return refuse("E_VOICE_OFF", 1000);
    if (conns.size >= MAX_VOICE_CONNECTIONS) return refuse("E_BUSY", 1013);
    conns.add(c);
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
    let chain: Promise<void> = Promise.resolve();
    ws.onMessage((text) => {
      // frames of one connection are handled in arrival order (hello finishes before the first utt is looked at)
      chain = chain.then(() => onMessage(c, text)).catch((err) => {
        onError(err);
        fail(c, "E_ENGINE");
      });
    });
    ws.onClose(() => {
      interrupt(c);
      conns.delete(c);
      if (conns.size === 0 && engineP && !idleTimer) {
        idleTimer = setTimeout(closeEngineIfIdle, idleMs);
        idleTimer.unref?.();
      }
    });
  };

  const sendAsset = (req: http.IncomingMessage, res: http.ServerResponse, name: string): void => {
    let file: string | undefined;
    try {
      file = webAssets(dir).get(decodeURIComponent(name));
    } catch {
      file = undefined;
    }
    let st: fs.Stats | null = null;
    try {
      st = file ? fs.statSync(file) : null;
    } catch {
      st = null;
    }
    if (!file || !st || !st.isFile()) return sendError(res, 404, "E_NOT_FOUND", "not found");
    const etag = `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
    const headers = {
      "Cache-Control": "max-age=86400",
      ETag: etag,
      "X-Content-Type-Options": "nosniff",
    };
    const inm = req.headers["if-none-match"];
    if (typeof inm === "string" && inm.split(",").some((t) => t.trim() === etag || t.trim() === `W/${etag}` || t.trim() === "*")) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
    res.writeHead(200, { ...headers, "Content-Type": ASSET_TYPES[path.extname(file)] ?? "application/octet-stream", "Content-Length": st.size });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    const stream = fs.createReadStream(file);
    stream.on("error", () => res.destroy());
    stream.pipe(res);
  };

  return {
    upgrade(req, socket) {
      const pathname = new URL(req.url ?? "/", "http://x").pathname;
      if (pathname !== VOICE_WS_PATH) return false;
      const offered = String(req.headers["sec-websocket-protocol"] ?? "").split(",").map((p) => p.trim());
      if (!offered.includes(VOICE_SUBPROTOCOL)) {
        socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
        return true;
      }
      accept(req, socket);
      return true;
    },

    async http(req, res) {
      const pathname = new URL(req.url ?? "/", "http://x").pathname;
      const isStatus = pathname === VOICE_STATUS_PATH;
      const isAsset = pathname.startsWith(VOICE_ASSETS_PREFIX);
      if (!isStatus && !isAsset) return false;
      if (opts.authorize && !opts.authorize(req)) {
        sendError(res, 401, "E_UNAUTHENTICATED", VOICE_MESSAGES.E_UNAUTHENTICATED);
        return true;
      }
      if (req.method !== "GET" && req.method !== "HEAD") {
        sendError(res, 405, "E_BAD_REQUEST", "method not allowed");
        return true;
      }
      if (isStatus) sendJson(res, 200, status());
      else sendAsset(req, res, pathname.slice(VOICE_ASSETS_PREFIX.length));
      return true;
    },

    async close() {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = null;
      for (const c of [...conns]) c.ws.close(1001, "going away");
      conns.clear();
      const p = engineP;
      engineP = null;
      if (p) await p.then((e) => e.close()).catch(() => {});
    },
  };
}
