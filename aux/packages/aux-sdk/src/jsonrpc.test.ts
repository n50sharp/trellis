// Tests for bidirectional LF-framed JSON-RPC 2.0 peer in @trellis/aux-sdk.
// Specification references:
// - docs/spec/05-design.md section 2.1 (LF-only framing, U+2028 survives)
// - docs/spec/05-design.md section 5.1 (Shared error enum in error.data.code)
// - schema/v1/aux-api.json (JSON-RPC 2.0 one object per line, LF only, both directions)

import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { CoreError, JsonRpcPeer } from "./index.ts";

let pipeSeq = 0;

async function createSocketPair(): Promise<{
  a: net.Socket;
  b: net.Socket;
  close: () => Promise<void>;
}> {
  const tmpDir =
    process.platform === "win32" ? "" : fs.mkdtempSync(path.join(os.tmpdir(), "trellis-jsonrpc-"));
  const endpoint =
    process.platform === "win32"
      ? `\\\\.\\pipe\\trellis-test-jsonrpc-${process.pid}-${++pipeSeq}`
      : path.join(tmpDir, "rpc.sock");

  let serverSide!: net.Socket;
  const accepted = new Promise<net.Socket>((resolve) => {
    const srv = net.createServer((sock) => {
      serverSide = sock;
      srv.close();
      resolve(sock);
    });
    srv.listen(endpoint);
  });

  // Wait briefly for server.listen before connecting on Unix; listen callback isn't awaited above so use event loop.
  const srvReady = await new Promise<{ srv: net.Server; accept: Promise<net.Socket> }>((resolve, reject) => {
    // Re-create cleanly with listen callback
    void accepted;
    const ep2 =
      process.platform === "win32"
        ? `\\\\.\\pipe\\trellis-test-jsonrpc-${process.pid}-${++pipeSeq}`
        : path.join(tmpDir, "rpc2.sock");
    let resolveAccept!: (s: net.Socket) => void;
    const accept = new Promise<net.Socket>((res) => {
      resolveAccept = res;
    });
    const srv = net.createServer((sock) => {
      resolveAccept(sock);
    });
    srv.once("error", reject);
    srv.listen(ep2, () => {
      srv.removeListener("error", reject);
      // overwrite endpoint via closure
      const client = net.createConnection({ path: ep2 });
      client.once("connect", async () => {
        const b = await accept;
        resolve({ srv, accept: Promise.resolve(b) });
      });
      void client;
    });
  }).catch(() => null);
  void srvReady;
  void serverSide;
  void endpoint;
  throw new Error("unreachable");
}

async function openConnectedPair(): Promise<{
  clientSocket: net.Socket;
  serverSocket: net.Socket;
  close: () => Promise<void>;
}> {
  const tmpDir =
    process.platform === "win32" ? "" : fs.mkdtempSync(path.join(os.tmpdir(), "trellis-jsonrpc-"));
  const endpoint =
    process.platform === "win32"
      ? `\\\\.\\pipe\\trellis-test-jsonrpc-${process.pid}-${++pipeSeq}`
      : path.join(tmpDir, "rpc.sock");

  let resolveServerSock!: (s: net.Socket) => void;
  const serverSockPromise = new Promise<net.Socket>((resolve) => {
    resolveServerSock = resolve;
  });

  const server = net.createServer((sock) => {
    resolveServerSock(sock);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(endpoint, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const clientSocket = await new Promise<net.Socket>((resolve, reject) => {
    const s = net.createConnection({ path: endpoint });
    s.once("error", reject);
    s.once("connect", () => {
      s.removeListener("error", reject);
      resolve(s);
    });
  });

  const serverSocket = await serverSockPromise;

  const close = async (): Promise<void> => {
    clientSocket.destroy();
    serverSocket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  };

  return { clientSocket, serverSocket, close };
}

void createSocketPair;

test("JsonRpcPeer supports bidirectional calls, notifications, and U+2028/U+2029", async () => {
  const { clientSocket, serverSocket, close } = await openConnectedPair();
  const a = new JsonRpcPeer(clientSocket);
  const b = new JsonRpcPeer(serverSocket);

  try {
    b.handle("echo", (params) => params);
    a.handle("ping_from_server", (params) => ({ pong: params }));

    const receivedNotes: Array<{ method: string; params: unknown }> = [];
    a.onNotification("event", (params) => {
      receivedNotes.push({ method: "event", params });
    });

    const textWithSeps = "line1\u2028line2\u2029end";
    const res = await a.call<{ msg: string }>("echo", { msg: textWithSeps });
    assert.equal(res.msg, textWithSeps);

    const revRes = await b.call<{ pong: { v: number } }>("ping_from_server", { v: 42 });
    assert.deepEqual(revRes, { pong: { v: 42 } });

    b.notify("event", { type: "delta", text: textWithSeps });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(receivedNotes.length, 1);
    assert.deepEqual(receivedNotes[0], {
      method: "event",
      params: { type: "delta", text: textWithSeps },
    });
  } finally {
    a.close();
    b.close();
    await close();
  }
});

test("JsonRpcPeer processes initialBuffer bytes before new socket data", async () => {
  const { clientSocket, serverSocket, close } = await openConnectedPair();
  const helloLine = Buffer.from(
    JSON.stringify({ jsonrpc: "2.0", id: "h1", method: "bus.hello", params: { agent: "a1" } }) + "\n",
    "utf8",
  );
  const a = new JsonRpcPeer(clientSocket, { initialBuffer: helloLine });
  const b = new JsonRpcPeer(serverSocket);

  try {
    const seen: unknown[] = [];
    a.handle("bus.hello", (params) => {
      seen.push(params);
      return { ok: true };
    });

    const resLine = await new Promise<string>((resolve) => {
      let buf = "";
      serverSocket.on("data", (d: Buffer) => {
        buf += d.toString("utf8");
        const nl = buf.indexOf("\n");
        if (nl >= 0) {
          resolve(buf.slice(0, nl));
        }
      });
    });

    assert.deepEqual(JSON.parse(resLine), { jsonrpc: "2.0", id: "h1", result: { ok: true } });
    assert.deepEqual(seen, [{ agent: "a1" }]);
  } finally {
    a.close();
    b.close();
    await close();
  }
});

test("JsonRpcPeer replies with parse error on non-JSON line and keeps connection usable", async () => {
  const { clientSocket, serverSocket, close } = await openConnectedPair();
  const serverPeer = new JsonRpcPeer(serverSocket);

  try {
    serverPeer.handle("ok.method", () => ({ ok: true }));

    clientSocket.write("not valid json at all\n");
    clientSocket.write('{"jsonrpc":"2.0","id":"r1","method":"ok.method","params":{}}\n');

    const lines = await new Promise<string[]>((resolve) => {
      let buf = "";
      const out: string[] = [];
      clientSocket.on("data", (d: Buffer) => {
        buf += d.toString("utf8");
        let idx: number;
        while ((idx = buf.indexOf("\n")) !== -1) {
          const line = buf.slice(0, idx);
          buf = buf.slice(idx + 1);
          if (line) out.push(line);
          if (out.length >= 2) {
            resolve(out);
            return;
          }
        }
      });
    });

    const errObj = JSON.parse(lines[0]) as {
      jsonrpc: string;
      id: null;
      error: { code: number; data: { code: string } };
    };
    assert.equal(errObj.jsonrpc, "2.0");
    assert.equal(errObj.id, null);
    assert.equal(errObj.error.code, -32700);
    assert.equal(errObj.error.data.code, "E_BAD_REQUEST");

    const okObj = JSON.parse(lines[1]) as { jsonrpc: string; id: string; result: { ok: boolean } };
    assert.equal(okObj.id, "r1");
    assert.deepEqual(okObj.result, { ok: true });
  } finally {
    serverPeer.close();
    await close();
  }
});

test("JsonRpcPeer maps CoreError and unknown methods, supports afterResponse ordering, and handles close/timeout", async () => {
  const { clientSocket, serverSocket, close } = await openConnectedPair();
  const client = new JsonRpcPeer(clientSocket);
  const server = new JsonRpcPeer(serverSocket);

  try {
    server.handle("fail.stopped", () => {
      throw new CoreError({ code: "E_STOPPED", message: "stop file active" });
    });

    server.handle("start.stream", (_params, ctx) => {
      ctx.afterResponse(() => {
        server.notify("event", { seq: 1 });
      });
      return { turn_id: "t-1" };
    });

    server.handle("slow.method", async () => {
      await new Promise((r) => setTimeout(r, 300));
      return { ok: true };
    });

    await assert.rejects(
      () => client.call("fail.stopped"),
      (err: unknown) => err instanceof CoreError && err.code === "E_STOPPED",
    );

    await assert.rejects(
      () => client.call("no.such.method"),
      (err: unknown) => err instanceof CoreError && err.code === "E_NOT_FOUND",
    );

    const trace: string[] = [];
    client.onNotification("event", (params) => {
      trace.push(`event:${JSON.stringify(params)}`);
    });
    const streamRes = await client.call<{ turn_id: string }>("start.stream");
    trace.push(`resp:${streamRes.turn_id}`);
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(trace, ["resp:t-1", 'event:{"seq":1}']);

    await assert.rejects(
      () => client.call("slow.method", {}, { timeoutMs: 30 }),
      (err: unknown) => err instanceof CoreError && err.code === "E_TIMEOUT",
    );

    const pendingPromise = client.call("slow.method", {}, { timeoutMs: 5000 });
    server.close();
    await assert.rejects(
      () => pendingPromise,
      (err: unknown) => err instanceof CoreError && err.code === "E_UNAVAILABLE",
    );
  } finally {
    client.close();
    server.close();
    await close();
  }
});
