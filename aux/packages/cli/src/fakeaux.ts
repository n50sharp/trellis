// Test helper: a fake trellis-aux (aux.v1) on a temp Unix socket or a Windows named pipe that implements every
// aux.v1 method from schema/v1/aux-api.json and streams scripted `event` notifications per prompt text.
// Not a test file itself (the runner globs src/*.test.ts).

import { randomBytes } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

import { CoreError, JsonRpcPeer } from "@trellis/aux-sdk";

export interface Call {
  method: string;
  params: Record<string, unknown>;
}

export interface FakeAux {
  readonly endpoint: string;
  readonly calls: Call[];
  close(): Promise<void>;
}

let seq = 0;

export function tempEndpoint(): { endpoint: string; cleanup: () => void } {
  if (process.platform === "win32") {
    return {
      endpoint: `\\\\.\\pipe\\trellis-test-cli-${process.pid}-${++seq}-${randomBytes(4).toString("hex")}`,
      cleanup: () => {},
    };
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-cli-"));
  return {
    endpoint: path.join(dir, "aux.sock"),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

const USAGE = { input: 120, output: 45, cache_read: 30, cache_write: 5, cost: 0.0012 };

const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export async function startFakeAux(): Promise<FakeAux> {
  const { endpoint, cleanup } = tempEndpoint();
  const calls: Call[] = [];
  const peers = new Set<JsonRpcPeer>();
  let sessionSeq = 0;
  // session_id -> resolver for a turn that waits for chat.cancel
  const waitingCancel = new Map<string, () => void>();

  const server = net.createServer((socket) => {
    const peer = new JsonRpcPeer(socket);
    peers.add(peer);
    peer.onClose(() => peers.delete(peer));

    peer.onAnyRequest((method, raw) => {
      const params = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
      calls.push({ method, params });
      const agent = String(params.agent ?? "");
      if (agent === "ghost") {
        throw new CoreError({ code: "E_NOT_FOUND", message: `agent profile "ghost" not found` });
      }
      switch (method) {
        case "agent.list":
          return {
            agents: [
              { agent: "coder", state: "running", launch_id: "L-1", model: "claude-test", sessions: 2 },
              { agent: "writer", state: "stopped", model: "gpt-test", sessions: 0 },
            ],
          };
        case "agent.start":
          return { launch_id: "L-42" };
        case "agent.signal":
          return { ok: true };
        case "session.list":
          return {
            sessions: [
              { session_id: "S-1", title: "write notes", started_at: "2026-11-21T10:00:00Z", last_event_seq: 7 },
            ],
          };
        case "session.history":
          return {
            messages: [
              { event_id: "e1", kind: "user_msg", ts: "2026-11-21T10:00:00Z", content: [{ type: "text", text: "hi" }] },
              {
                event_id: "e2",
                kind: "assistant_msg",
                ts: "2026-11-21T10:00:01Z",
                model: "claude-test",
                content: [
                  { type: "thinking", thinking: "secret plan" },
                  { type: "text", text: "hello there" },
                  { type: "toolCall", name: "write", arguments: { path: "notes.txt" } },
                ],
              },
            ],
          };
        case "model.list":
          return {
            models: [
              {
                id: "claude-test",
                provider: "anthropic",
                api: "anthropic-messages",
                egress_profile: "anthropic",
                context_window: 200000,
                max_output: 8192,
                cost: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 },
                capabilities: ["tools"],
              },
            ],
          };
        case "model.set":
          return { ok: true };
        case "events.subscribe":
          return { ok: true };
        case "chat.cancel": {
          const sid = String(params.session_id ?? "");
          const release = waitingCancel.get(sid);
          waitingCancel.delete(sid);
          release?.();
          return { ok: release !== undefined };
        }
        case "chat.send":
          return chatSend(peer, params);
        default:
          throw new CoreError({ code: "E_NOT_FOUND", message: `method "${method}" not found` });
      }
    });
  });

  function chatSend(peer: JsonRpcPeer, params: Record<string, unknown>): unknown {
    const agent = String(params.agent);
    if (agent === "stopped") {
      throw new CoreError({ code: "E_STOPPED", message: "emergency stop is active" });
    }
    const text = String(params.text ?? "");
    const session_id = typeof params.session_id === "string" ? params.session_id : `S-new-${++sessionSeq}`;
    const turn_id = `T-${calls.length}`;
    const ev = (type: string, data: Record<string, unknown>): void => {
      peer.notify("event", { agent, session_id, turn_id, type, data });
    };
    // An event for some other turn on the same connection must be ignored by the CLI.
    const foreign = (): void => {
      peer.notify("event", {
        agent,
        session_id,
        turn_id: "T-other",
        type: "message_update",
        data: { delta: "FOREIGN" },
      });
    };

    if (text === "early") {
      // Events written before the chat.send response: the CLI must buffer them until it knows the turn id.
      ev("message_update", { delta: "early bird" });
      ev("turn_end", { stop_reason: "end", usage: USAGE });
      return { session_id, turn_id };
    }

    void (async () => {
      await delay(5);
      ev("agent_start", {});
      ev("turn_start", { model: String(params.model ?? "claude-test") });
      foreign();
      if (text === "slow") {
        ev("message_update", { delta: "thinking" });
        await new Promise<void>((resolve) => waitingCancel.set(session_id, resolve));
        ev("turn_end", { stop_reason: "cancelled", usage: USAGE });
        return;
      }
      if (text === "fail") {
        ev("error", {
          code: "E_PROVIDER",
          message: "key rejected",
          hint: "run trellisd ctl secret rotate anthropic",
        });
        return;
      }
      if (text === "cap" || text === "clarify") {
        ev("message_update", { delta: text === "cap" ? "partial" : "Which file?" });
        if (text === "cap") ev("guard_notice", { kind: "cap", detail: "turn cap 10 reached" });
        ev("turn_end", { stop_reason: text === "cap" ? "turn_cap" : "clarify", usage: USAGE });
        return;
      }
      for (const d of ["Hel", "lo ", "world"]) {
        ev("message_update", { delta: d });
        await delay(5);
      }
      ev("message_end", { content: [{ type: "text", text: "Hello world" }] });
      ev("tool_execution_start", { tool_call_id: "c1", tool: "write", args: { path: "notes.txt", content: "x" } });
      ev("tool_execution_end", { tool_call_id: "c1", ok: true, summary: "wrote 1 byte", duration_ms: 12 });
      ev("tool_execution_start", { tool_call_id: "c2", tool: "bash", args: { command: "false" } });
      ev("tool_execution_end", { tool_call_id: "c2", ok: false, summary: "exit 1", duration_ms: 3 });
      ev("guard_notice", { kind: "loop", detail: "3 identical calls" });
      ev("message_update", { delta: "done" });
      ev("turn_end", { stop_reason: "end", usage: USAGE });
    })();

    return { session_id, turn_id };
  }

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(endpoint, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  return {
    endpoint,
    calls,
    close: async () => {
      for (const release of waitingCancel.values()) release();
      for (const p of Array.from(peers)) p.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      cleanup();
    },
  };
}
