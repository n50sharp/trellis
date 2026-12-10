// Tests for @trellis/aux-sdk CoreClient, CoreError, UUIDv7, and schema/v1/errors.json drift.
// Specification references:
// - docs/spec/05-design.md section 2.1 (Transport and framing: LF only, U+2028 survives)
// - docs/spec/05-design.md section 2.2 (Methods: core.hello, health.ping, ledger.append, ledger.read, ledger.head, ledger.verify, policy.decide, policy.status)
// - docs/spec/05-design.md section 5.1 & 5.2 (Shared error enum, retry with same request_id)
// - docs/spec/05-design.md section 6.1 (Aux TypeScript interfaces, CoreClient)

import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  generateErrorsSource,
  loadErrorsSchema,
  resolveGeneratedFilePath,
} from "../scripts/gen-errors.ts";
import {
  CoreClient,
  CoreError,
  createCoreClient,
  ERROR_CODES,
  ERROR_SPECS,
  ErrorCodes,
  generateUuidV7,
  isValidErrorCode,
  isWindowsNamedPipePath,
  SDK_VERSION,
  UuidV7Generator,
} from "./index.ts";
import type { ErrorCode } from "./index.ts";
// The one secret-masking module (card t_aa1a14ce): aux-sdk runs only this file, so its tests load from here.
import "./redact.test.ts";
import "./fingerprint.test.ts";
import "./warn_groups.test.ts";
import "./relocated_r1.test.ts";

const UUIDV7_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

interface FakeRpcRequest {
  jsonrpc: string;
  id: string;
  request_id?: string;
  method: string;
  params?: Record<string, unknown>;
}

interface FakeServerContext {
  socketPath: string;
  requests: FakeRpcRequest[];
  connections: net.Socket[];
  close: () => Promise<void>;
}

let pipeSeq = 0;

/**
 * Walks up from this file to the repo root (the first ancestor holding schema/v1/errors.json).
 * Returns undefined when the package was copied without the repo (for example to a Windows test host).
 */
function findErrorsSchemaPath(): string | undefined {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (;;) {
    const candidate = path.join(dir, "schema", "v1", "errors.json");
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/**
 * Starts a fake JSON-RPC 2.0 line server on a temporary Unix domain socket, or on Windows on a
 * named pipe (\\.\pipe\trellis-test-<random>): a Unix socket in the temp dir fails there with EACCES.
 * Framing splits strictly on LF (0x0a), never readline, so U+2028 survives.
 */
async function startFakeRpcServer(
  onRequest: (
    req: FakeRpcRequest,
    socket: net.Socket,
    meta: { connectionIndex: number; requestIndex: number },
  ) => void | Promise<void>,
): Promise<FakeServerContext> {
  const isWin = process.platform === "win32";
  const tmpDir = isWin ? undefined : fs.mkdtempSync(path.join(os.tmpdir(), "trellis-core-rpc-"));
  const socketPath = tmpDir
    ? path.join(tmpDir, "core.sock")
    : `\\\\.\\pipe\\trellis-test-${process.pid}-${++pipeSeq}-${randomBytes(4).toString("hex")}`;
  const requests: FakeRpcRequest[] = [];
  const connections: net.Socket[] = [];
  const handlerErrors: unknown[] = [];
  let connectionCount = 0;

  const server = net.createServer((socket) => {
    const connIdx = connectionCount++;
    connections.push(socket);
    let rxBuf = Buffer.alloc(0);

    socket.on("data", (chunk: Buffer) => {
      rxBuf = Buffer.concat([rxBuf, chunk]);
      let nlIndex: number;
      while ((nlIndex = rxBuf.indexOf(0x0a)) !== -1) {
        const lineBuf = rxBuf.subarray(0, nlIndex);
        rxBuf = rxBuf.subarray(nlIndex + 1);
        const line = lineBuf.toString("utf8");
        if (line.length === 0) continue;
        const parsed = JSON.parse(line) as FakeRpcRequest;
        const reqIdx = requests.length;
        requests.push(parsed);
        // A failed assertion inside a handler must fail the test, not hang it: record the error,
        // drop the connection so the client call settles, and rethrow it from close().
        Promise.resolve()
          .then(() => onRequest(parsed, socket, { connectionIndex: connIdx, requestIndex: reqIdx }))
          .catch((err: unknown) => {
            handlerErrors.push(err);
            socket.destroy();
          });
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const close = async (): Promise<void> => {
    for (const conn of connections) {
      conn.destroy();
    }
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
    if (handlerErrors.length > 0) {
      throw handlerErrors[0];
    }
  };

  return { socketPath, requests, connections, close };
}

function getRequestId(req: FakeRpcRequest): string {
  const idFromParams =
    typeof req.params?.request_id === "string" ? req.params.request_id : undefined;
  return req.request_id ?? idFromParams ?? req.id;
}

test("SDK_VERSION equals 0.0.0", () => {
  assert.equal(SDK_VERSION, "0.0.0");
});

const errorsSchemaPath = findErrorsSchemaPath();

test(
  "generated error codes match schema/v1/errors.json and fail on drift",
  {
    skip: errorsSchemaPath
      ? false
      : "schema/v1/errors.json not found in any parent directory (package copied without the repo root)",
  },
  () => {
    const schema = loadErrorsSchema(errorsSchemaPath);
    const expectedSource = generateErrorsSource(schema);
    const committedPath = resolveGeneratedFilePath();
    const committedSource = fs.readFileSync(committedPath, "utf8");

    assert.equal(
      committedSource,
      expectedSource,
      "src/errors.generated.ts has drifted from schema/v1/errors.json; run scripts/gen-errors.ts",
    );

    assert.equal(ERROR_CODES.length, 20);
    assert.equal(ErrorCodes.E_BAD_REQUEST, "E_BAD_REQUEST");
    assert.equal(ErrorCodes.E_UNKNOWN, "E_UNKNOWN");
    assert.equal(ERROR_SPECS.E_TIMEOUT.retryable, true);
    assert.equal(ERROR_SPECS.E_FORBIDDEN.retryable, false);
    assert.equal(isValidErrorCode("E_POLICY_FORBID"), true);
    assert.equal(isValidErrorCode("E_NOT_A_REAL_CODE"), false);

    // Verify drift detection fails when schema changes
    const driftedSchema = structuredClone(schema);
    driftedSchema.$defs!.ErrorCode!.enum!.push("E_DRIFT_TEST");
    driftedSchema.enum!.push("E_DRIFT_TEST");
    driftedSchema.errors!.push({
      code: "E_DRIFT_TEST",
      meaning: "Drift test",
      retry: "No",
      retryable: false,
    });
    const driftedSource = generateErrorsSource(driftedSchema);
    assert.notEqual(committedSource, driftedSource);
  },
);

test("UUIDv7 generator produces RFC 9562 v7 monotonically ordered IDs", () => {
  const gen = new UuidV7Generator();
  const ids: string[] = [];
  for (let i = 0; i < 64; i++) {
    const id = gen.next();
    assert.match(id, UUIDV7_REGEX);
    ids.push(id);
  }
  const sorted = [...ids].sort();
  assert.deepEqual(ids, sorted, "UUIDv7 IDs generated sequentially must sort monotonically");

  const oneOff = generateUuidV7();
  assert.match(oneOff, UUIDV7_REGEX);
});

test("Windows named pipe and Unix socket endpoint validation", () => {
  assert.equal(isWindowsNamedPipePath("\\\\.\\pipe\\trellis-core-aux"), true);
  assert.equal(isWindowsNamedPipePath("\\\\?\\pipe\\trellis-core-admin"), true);
  assert.equal(isWindowsNamedPipePath("/run/trellis/core/aux.sock"), false);

  const winClient = createCoreClient("\\\\.\\pipe\\trellis-core-aux");
  assert.equal(winClient.endpoint, "\\\\.\\pipe\\trellis-core-aux");

  assert.throws(() => new CoreClient(""), /endpoint/i);
});

test("CoreClient covers all 8 T008 core.v1 methods with UUIDv7 request_id", async () => {
  const srv = await startFakeRpcServer((req, socket) => {
    assert.equal(req.jsonrpc, "2.0");
    const reqId = getRequestId(req);
    assert.match(reqId, UUIDV7_REGEX);
    assert.equal(req.id, reqId);
    assert.equal(req.params?.request_id, reqId);

    let result: unknown;
    switch (req.method) {
      case "core.hello":
        assert.equal(req.params?.client_version, "0.0.0");
        assert.deepEqual(req.params?.api, ["core.v1"]);
        result = {
          core_version: "0.1.0",
          api_versions: ["core.v1"],
          node_id: "n-01J00000000000000000000000",
          role: "minion",
          principal: "aux",
        };
        break;
      case "health.ping":
        assert.equal(req.params?.loop_seq, 42);
        assert.equal(req.params?.status, "healthy");
        result = { ok: true };
        break;
      case "ledger.append":
        assert.ok(Array.isArray(req.params?.events));
        assert.equal((req.params.events as Array<{ kind: string }>)[0].kind, "user_msg");
        result = [
          {
            event_id: "01934a5b-0000-7000-8000-000000000001",
            seq: 1,
            hash: "sha256:1111111111111111111111111111111111111111111111111111111111111111",
          },
        ];
        break;
      case "ledger.read":
        assert.equal(req.params?.from_seq, 1);
        assert.equal(req.params?.limit, 10);
        assert.deepEqual(req.params?.filter, {
          kinds: ["user_msg"],
          session_id: "s-1",
          agent_id: "a-coder",
        });
        result = {
          events: [
            {
              seq: 1,
              event_id: "01934a5b-0000-7000-8000-000000000001",
              node_id: "n-01J00000000000000000000000",
              ts: "2026-11-20T08:00:00.000Z",
              agent_id: "a-coder",
              session_id: "s-1",
              turn_id: "t-1",
              kind: "user_msg",
              principal: "aux",
              sensitivity: "public",
              payload: { content: [{ type: "text", text: "hello" }], model: "gpt-5" },
              payload_hash:
                "sha256:2222222222222222222222222222222222222222222222222222222222222222",
              prev_hash:
                "sha256:0000000000000000000000000000000000000000000000000000000000000000",
              hash: "sha256:1111111111111111111111111111111111111111111111111111111111111111",
            },
          ],
        };
        break;
      case "ledger.head":
        result = {
          seq: 1,
          hash: "sha256:1111111111111111111111111111111111111111111111111111111111111111",
        };
        break;
      case "ledger.verify":
        assert.equal(req.params?.from_seq, 1);
        result = { ok: true };
        break;
      case "policy.decide":
        assert.equal(req.params?.principal, "agent:coder");
        assert.equal(req.params?.action, "FileRead");
        assert.deepEqual(req.params?.resource, {
          type: "File",
          id: "/srv/trellis/ws/coder/README.md",
          attrs: { path: "/srv/trellis/ws/coder/README.md" },
        });
        assert.deepEqual(req.params?.context, {
          risk: 1,
          workspace_root: "/srv/trellis/ws/coder",
        });
        result = {
          decision: "permit",
          policy_ids: ["permit-workspace-rw"],
          bundle_version: "v1.0.0",
        };
        break;
      case "policy.status":
        result = {
          bundle_version: "v1.0.0",
          bundle_hash:
            "sha256:3333333333333333333333333333333333333333333333333333333333333333",
          source: "fleet",
          overrides: [],
        };
        break;
      default:
        assert.fail(`unexpected method ${req.method}`);
    }

    socket.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result }) + "\n");
  });

  const client = new CoreClient(srv.socketPath);
  try {
    const helloRes = await client.hello({ client_version: "0.0.0", api: ["core.v1"] });
    assert.equal(helloRes.core_version, "0.1.0");
    assert.deepEqual(helloRes.api_versions, ["core.v1"]);
    assert.equal(helloRes.principal, "aux");

    const pingRes = await client.healthPing({ loop_seq: 42, status: "healthy" });
    assert.deepEqual(pingRes, { ok: true });

    const appendRes = await client.ledgerAppend({
      events: [
        {
          kind: "user_msg",
          session_id: "s-1",
          turn_id: "t-1",
          payload: { content: [{ type: "text", text: "hello" }], model: "gpt-5" },
          sensitivity: "public",
        },
      ],
    });
    assert.equal(appendRes.length, 1);
    assert.equal(appendRes[0].seq, 1);

    const readRes = await client.ledgerRead({
      from_seq: 1,
      limit: 10,
      filter: { kinds: ["user_msg"], session_id: "s-1", agent_id: "a-coder" },
    });
    assert.equal(readRes.events.length, 1);
    assert.equal(readRes.events[0].kind, "user_msg");

    const headRes = await client.ledgerHead();
    assert.equal(headRes.seq, 1);

    const verifyRes = await client.ledgerVerify({ from_seq: 1 });
    assert.deepEqual(verifyRes, { ok: true });

    const decideRes = await client.policyDecide({
      principal: "agent:coder",
      action: "FileRead",
      resource: {
        type: "File",
        id: "/srv/trellis/ws/coder/README.md",
        attrs: { path: "/srv/trellis/ws/coder/README.md" },
      },
      context: { risk: 1, workspace_root: "/srv/trellis/ws/coder" },
    });
    assert.equal(decideRes.decision, "permit");
    assert.deepEqual(decideRes.policy_ids, ["permit-workspace-rw"]);
    assert.equal(decideRes.bundle_version, "v1.0.0");

    const statusRes = await client.policyStatus();
    assert.equal(statusRes.bundle_version, "v1.0.0");
    assert.equal(statusRes.source, "fleet");

    // Verify all 8 calls had unique UUIDv7 request_ids
    assert.equal(srv.requests.length, 8);
    const seenIds = new Set(srv.requests.map((r) => getRequestId(r)));
    assert.equal(seenIds.size, 8);
  } finally {
    await client.close();
    await srv.close();
  }
});

test("CoreClient maps JSON-RPC errors to typed CoreError with schema/v1/errors.json codes", async () => {
  let callIndex = 0;
  const srv = await startFakeRpcServer((req, socket) => {
    callIndex++;
    if (callIndex === 1) {
      // Standard JSON-RPC 2.0 error with structured Trellis error in `data`
      socket.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: req.id,
          error: {
            code: -32000,
            message: "E_POLICY_FORBID: Cedar forbid",
            data: {
              code: "E_POLICY_FORBID",
              message: "Cedar forbid on /etc/shadow",
              retryable: false,
              policy_ids: ["forbid-sensitive-etc"],
            },
          },
        }) + "\n",
      );
    } else if (callIndex === 2) {
      // Direct Trellis error shape on `error` with details
      socket.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: req.id,
          error: {
            code: "E_BAD_REQUEST",
            message: "Schema validation failed",
            retryable: false,
            details: [{ path: "/events/0/sensitivity", reason: "must be public|internal|secret" }],
          },
        }) + "\n",
      );
    } else if (callIndex === 3) {
      // Rate limited error with retry_after_s
      socket.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: req.id,
          error: {
            code: -32001,
            message: "Rate limit exceeded",
            data: {
              code: "E_RATE_LIMITED",
              message: "Rate limit exceeded",
              retryable: true,
              retry_after_s: 12,
            },
          },
        }) + "\n",
      );
    } else {
      // Unknown peer error code maps to E_UNKNOWN (design 5.1 & 5.2)
      socket.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: req.id,
          error: {
            code: "E_FUTURE_V2_CODE",
            message: "New error from newer peer",
            retryable: false,
          },
        }) + "\n",
      );
    }
  });

  const client = new CoreClient(srv.socketPath);
  try {
    await assert.rejects(
      () =>
        client.policyDecide({
          principal: "agent:coder",
          action: "FileRead",
          resource: { type: "File", id: "/etc/shadow" },
          context: { risk: 5 },
        }),
      (err: unknown) => {
        assert.ok(err instanceof CoreError);
        const code: ErrorCode = err.code;
        assert.equal(code, "E_POLICY_FORBID");
        assert.equal(err.message, "Cedar forbid on /etc/shadow");
        assert.equal(err.retryable, false);
        assert.deepEqual(err.policy_ids, ["forbid-sensitive-etc"]);
        assert.deepEqual(err.policyIds, ["forbid-sensitive-etc"]);
        return true;
      },
    );

    await assert.rejects(
      () =>
        client.ledgerAppend({
          events: [{ kind: "user_msg", sensitivity: "public", payload: {} }],
        }),
      (err: unknown) => {
        assert.ok(err instanceof CoreError);
        assert.equal(err.code, "E_BAD_REQUEST");
        assert.equal(err.retryable, false);
        assert.deepEqual(err.details, [
          { path: "/events/0/sensitivity", reason: "must be public|internal|secret" },
        ]);
        return true;
      },
    );

    await assert.rejects(
      () => client.ledgerHead(),
      (err: unknown) => {
        assert.ok(err instanceof CoreError);
        assert.equal(err.code, "E_RATE_LIMITED");
        assert.equal(err.retryable, true);
        assert.equal(err.retry_after_s, 12);
        assert.equal(err.retryAfterS, 12);
        return true;
      },
    );

    await assert.rejects(
      () => client.policyStatus(),
      (err: unknown) => {
        assert.ok(err instanceof CoreError);
        assert.equal(err.code, "E_UNKNOWN");
        assert.equal(err.rawCode, "E_FUTURE_V2_CODE");
        assert.equal(err.retryable, false);
        return true;
      },
    );
  } finally {
    await client.close();
    await srv.close();
  }
});

test("U+2028 and U+2029 survive in both request and response without line-splitting corruption", async () => {
  const trickyText = "before\u2028middle-line-sep\u2029after-para-sep\u2028end";

  const srv = await startFakeRpcServer((req, socket) => {
    if (req.method === "ledger.append") {
      // The request line reached the server intact (it splits on LF only).
      const events = req.params?.events as Array<{ payload: { text: string } }>;
      assert.equal(events[0].payload.text, trickyText);
      socket.write(
        JSON.stringify({
          jsonrpc: "2.0",
          id: req.id,
          result: [{ event_id: "01934a5b-0000-7000-8000-000000000099", seq: 1, hash: `sha256:${"a".repeat(64)}` }],
        }) + "\n",
      );
      return;
    }
    assert.equal(req.method, "ledger.read");
    // Raw JSON with literal, unescaped U+2028 / U+2029 inside one LF-terminated line.
    const rawJson =
      `{"jsonrpc":"2.0","id":${JSON.stringify(req.id)},"result":{"events":[{"seq":1,"event_id":"01934a5b-0000-7000-8000-000000000099","node_id":"n-1","ts":"2026-11-20T00:00:00.000Z","kind":"user_msg","principal":"aux","sensitivity":"public","payload":{"text":"${trickyText}"},"payload_hash":"sha256:${"1".repeat(64)}","prev_hash":"sha256:${"0".repeat(64)}","hash":"sha256:${"2".repeat(64)}"}]}}` +
      "\n";
    assert.ok(rawJson.includes("\u2028"), "wire reply must carry a raw U+2028 byte sequence");
    socket.write(Buffer.from(rawJson, "utf8"));
  });

  const client = new CoreClient(srv.socketPath);
  try {
    const receipts = await client.ledgerAppend({
      events: [{ kind: "user_msg", sensitivity: "public", payload: { text: trickyText } }],
    });
    assert.equal(receipts.length, 1);

    const readRes = await client.ledgerRead({ from_seq: 1, limit: 1 });
    assert.equal(readRes.events.length, 1);
    assert.equal((readRes.events[0].payload as { text: string }).text, trickyText);
    assert.equal(srv.requests.length, 2);
  } finally {
    await client.close();
    await srv.close();
  }
});

test("CoreClient reassembles a reply split across many TCP chunks (including mid-UTF8 U+2028)", async () => {
  const expectedNote = "chunked\u2028response\u2028payload";
  const srv = await startFakeRpcServer(async (req, socket) => {
    const replyStr =
      `{"jsonrpc":"2.0","id":${JSON.stringify(req.id)},"result":{"core_version":"0.1.0-chunked","api_versions":["core.v1"],"node_id":"n-${expectedNote}","role":"overlord","principal":"aux"}}` +
      "\n";
    const buf = Buffer.from(replyStr, "utf8");

    // Write in 3-byte chunks with immediate flush delays so the client receives many separate data events,
    // including splitting across multi-byte UTF-8 sequences.
    const chunkSize = 3;
    for (let offset = 0; offset < buf.length; offset += chunkSize) {
      const slice = buf.subarray(offset, Math.min(offset + chunkSize, buf.length));
      socket.write(slice);
      await new Promise((r) => setTimeout(r, 1));
    }
  });

  const client = new CoreClient(srv.socketPath);
  try {
    const res = await client.hello();
    assert.equal(res.core_version, "0.1.0-chunked");
    assert.equal(res.node_id, `n-${expectedNote}`);
    assert.equal(res.role, "overlord");
  } finally {
    await client.close();
    await srv.close();
  }
});

test("CoreClient handles two replies arriving in a single TCP chunk", async () => {
  const pendingReqs: FakeRpcRequest[] = [];
  const srv = await startFakeRpcServer((req, socket) => {
    pendingReqs.push(req);
    if (pendingReqs.length === 2) {
      const [first, second] = pendingReqs;
      const reply1 = JSON.stringify({
        jsonrpc: "2.0",
        id: first.id,
        result: { seq: 10, hash: `sha256:${"1".repeat(64)}` },
      });
      const reply2 = JSON.stringify({
        jsonrpc: "2.0",
        id: second.id,
        result: {
          bundle_version: "v2.0.0",
          bundle_hash: `sha256:${"2".repeat(64)}`,
          source: "fleet",
          overrides: null,
        },
      });
      // Write BOTH replies in a single Buffer write (one chunk)
      socket.write(Buffer.from(`${reply1}\n${reply2}\n`, "utf8"));
    }
  });

  const client = new CoreClient(srv.socketPath);
  try {
    const [headRes, statusRes] = await Promise.all([
      client.ledgerHead(),
      client.policyStatus(),
    ]);
    assert.equal(headRes.seq, 10);
    assert.equal(headRes.hash, `sha256:${"1".repeat(64)}`);
    assert.equal(statusRes.bundle_version, "v2.0.0");
    assert.equal(statusRes.source, "fleet");
  } finally {
    await client.close();
    await srv.close();
  }
});

test("CoreClient times out via AbortSignal and maps to CoreError E_TIMEOUT", async () => {
  const srv = await startFakeRpcServer((req, socket) => {
    if (req.method === "ledger.verify") {
      // Delay response beyond the caller's AbortSignal timeout
      const timer = setTimeout(() => {
        if (!socket.destroyed) {
          socket.write(
            JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { ok: true } }) + "\n",
          );
        }
      }, 200);
      timer.unref();
      return;
    }
    socket.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: req.id,
        result: { seq: 99, hash: `sha256:${"f".repeat(64)}` },
      }) + "\n",
    );
  });

  const client = new CoreClient(srv.socketPath);
  try {
    await assert.rejects(
      () => client.ledgerVerify({ from_seq: 1 }, { signal: AbortSignal.timeout(40) }),
      (err: unknown) => {
        assert.ok(err instanceof CoreError);
        assert.equal(err.code, "E_TIMEOUT");
        assert.equal(err.retryable, true);
        return true;
      },
    );

    // Pre-aborted signal rejects immediately with E_TIMEOUT without sending a request
    const abortedController = new AbortController();
    abortedController.abort(new Error("already timed out"));
    const countBefore = srv.requests.length;
    await assert.rejects(
      () => client.ledgerHead({ signal: abortedController.signal }),
      (err: unknown) => {
        assert.ok(err instanceof CoreError);
        assert.equal(err.code, "E_TIMEOUT");
        assert.equal(err.retryable, true);
        return true;
      },
    );
    assert.equal(srv.requests.length, countBefore);

    // Subsequent normal calls on the same client continue to succeed
    const headRes = await client.ledgerHead();
    assert.equal(headRes.seq, 99);
  } finally {
    await client.close();
    await srv.close();
  }
});

test("CoreClient retries once on connection reset keeping the exact same request_id", async () => {
  let attemptCount = 0;
  const srv = await startFakeRpcServer((req, socket) => {
    attemptCount++;
    if (attemptCount === 1) {
      // Simulate connection reset on first attempt
      socket.destroy();
      return;
    }
    socket.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: req.id,
        result: { ok: true },
      }) + "\n",
    );
  });

  const client = new CoreClient(srv.socketPath);
  try {
    const res = await client.healthPing({ loop_seq: 7, status: "ok" });
    assert.deepEqual(res, { ok: true });
    assert.equal(srv.requests.length, 2, "must have made initial attempt + 1 retry");

    const firstId = getRequestId(srv.requests[0]);
    const secondId = getRequestId(srv.requests[1]);
    assert.match(firstId, UUIDV7_REGEX);
    assert.equal(
      secondId,
      firstId,
      "retry on connection reset must carry the exact same request_id",
    );
    assert.equal(srv.requests[0].id, srv.requests[1].id);
    assert.equal(srv.requests[0].params?.request_id, srv.requests[1].params?.request_id);
  } finally {
    await client.close();
    await srv.close();
  }
});

test("CoreClient does not retry more than once when connection keeps resetting", async () => {
  const srv = await startFakeRpcServer((_req, socket) => {
    socket.destroy();
  });

  const client = new CoreClient(srv.socketPath);
  try {
    await assert.rejects(
      () => client.healthPing({ loop_seq: 1, status: "ok" }),
      (err: unknown) => {
        assert.ok(err instanceof CoreError);
        assert.equal(err.code, "E_UNAVAILABLE");
        assert.equal(err.retryable, true);
        return true;
      },
    );
    // Initial attempt + 1 retry = 2 total requests
    assert.equal(srv.requests.length, 2);
    assert.equal(getRequestId(srv.requests[0]), getRequestId(srv.requests[1]));
  } finally {
    await client.close();
    await srv.close();
  }
});
