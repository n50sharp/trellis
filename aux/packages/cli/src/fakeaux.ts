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
      const agent = String(params.agent ?? params.agent_id ?? "");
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
        case "approvals.list": {
          const all = [
            {
              id: "esc-1",
              state: "pending",
              op: "fs.write_outside",
              risk: "medium",
              agent: "coder",
              digest: "sha256:abc123",
              expires: "2026-11-21T12:15:00Z",
              justification: "need hosts entry",
              justification_marked: '<<untrusted "need hosts entry">>',
              untrusted_fields: ["justification", "provenance"],
              args: { path: "/etc/hosts", content: "127.0.0.1 test\n" },
            },
            {
              id: "esc-2",
              state: "done",
              op: "service.restart",
              risk: "medium",
              agent: "coder",
              digest: "sha256:def456",
              expires: "2026-11-21T11:15:00Z",
              justification: "reload nginx",
              justification_marked: '<<untrusted "reload nginx">>',
              untrusted_fields: ["justification", "provenance"],
              args: { name: "nginx" },
            },
          ];
          const state = typeof params.state === "string" ? params.state : "";
          return { approvals: state ? all.filter((a) => a.state === state) : all };
        }
        case "approvals.show": {
          const id = String(params.id ?? "");
          if (id === "missing") {
            throw new CoreError({ code: "E_NOT_FOUND", message: `approval "${id}" not found` });
          }
          return {
            id,
            state: "pending",
            op: "fs.write_outside",
            risk: "medium",
            agent: "coder",
            principal: "agent:coder",
            session: "S-1",
            digest: "sha256:abc123",
            binary: "/usr/bin/install",
            binary_sha256: "sha256:bin123",
            cwd: "/srv/trellis/ws/coder",
            args: { path: "/etc/hosts", content: "127.0.0.1 test\n" },
            justification: "need hosts entry",
            justification_marked: '<<untrusted "need hosts entry">>',
            untrusted_fields: ["justification", "provenance"],
            provenance: [{ id: "tool-1", trust: "trusted" }],
            created: "2026-11-21T12:00:00Z",
            expires: "2026-11-21T12:15:00Z",
          };
        }
        case "approvals.decide": {
          const id = String(params.id ?? "");
          if (id === "missing") {
            throw new CoreError({ code: "E_NOT_FOUND", message: `approval "${id}" not found` });
          }
          const approve = params.decision === "approve";
          return {
            escalation_id: id,
            request_id: id,
            state: approve ? "done" : "denied",
            op: "fs.write_outside",
            digest: "sha256:abc123",
            reason: params.reason ?? (approve ? "approved" : "denied"),
            grant_id: approve ? "g-1" : "",
          };
        }
        case "audit.query":
          return {
            events: [
              {
                seq: 10,
                event_id: "ev-10",
                ts: "2026-11-21T10:00:00Z",
                kind: "escalation",
                agent_id: params.agent_id ?? "coder",
                principal: params.actor ?? "agent:coder",
                payload: { op: "fs.write_outside", state: "pending" },
              },
            ],
            next_after_seq: 10,
            has_more: params.limit === 1,
          };
        case "audit.export": {
          const format = String(params.format ?? "json");
          return {
            format,
            count: 1,
            data:
              format === "csv"
                ? "seq,ts,kind,actor,os_user,agent_id,session_id,digest,summary\n10,2026-11-21T10:00:00Z,escalation,agent:coder,,coder,S-1,sha256:abc123,op=fs.write_outside\n"
                : '{"seq":10,"ts":"2026-11-21T10:00:00Z","kind":"escalation","agent_id":"coder"}\n',
          };
        }
        case "cron.list":
          return {
            jobs: [
              {
                job_id: "daily-notes",
                name: "daily-notes",
                agent_id: params.agent_id ?? "coder",
                spec: "every 5m",
                tz: "UTC",
                enabled: true,
                one_shot: false,
                next_run_at: "2026-11-21T12:05:00Z",
                last_outcome: "ok",
                prompt: "check notes",
                skills: [],
                grace_s: 600,
                catch_up: true,
                overlap: "skip",
              },
            ],
          };
        case "cron.get": {
          const id = String(params.job_id ?? "");
          if (id === "missing") {
            throw new CoreError({ code: "E_NOT_FOUND", message: `cron job "${id}" not found` });
          }
          return {
            job: {
              job_id: id,
              name: id,
              agent_id: "coder",
              spec: "every 5m",
              tz: "UTC",
              enabled: true,
              one_shot: false,
              next_run_at: "2026-11-21T12:05:00Z",
              grace_s: 600,
              catch_up: true,
              overlap: "skip",
              prompt: "check notes",
              skills: [],
            },
          };
        }
        case "cron.create":
          return {
            job: {
              job_id: params.name,
              name: params.name,
              agent_id: params.agent_id,
              spec: params.spec,
              tz: params.tz ?? "UTC",
              model: params.model,
              prompt: params.prompt,
              enabled: true,
              one_shot: false,
              next_run_at: "2026-11-21T12:05:00Z",
              skills: [],
            },
          };
        case "cron.pause":
          if (params.job_id === "missing") {
            throw new CoreError({ code: "E_NOT_FOUND", message: `cron job "missing" not found` });
          }
          return { job: { job_id: params.job_id, enabled: false } };
        case "cron.resume":
          if (params.job_id === "missing") {
            throw new CoreError({ code: "E_NOT_FOUND", message: `cron job "missing" not found` });
          }
          return { job: { job_id: params.job_id, enabled: true, next_run_at: "2026-11-21T12:05:00Z" } };
        case "cron.delete":
          if (params.job_id === "missing") {
            throw new CoreError({ code: "E_NOT_FOUND", message: `cron job "missing" not found` });
          }
          return { ok: true, job_id: params.job_id };
        case "cron.run_now":
          if (params.job_id === "missing") {
            throw new CoreError({ code: "E_NOT_FOUND", message: `cron job "missing" not found` });
          }
          return {
            run: {
              run_id: "run-1",
              job_id: params.job_id,
              trigger: "manual",
              outcome: "ok",
              started_at: "2026-11-21T12:00:00Z",
              finished_at: "2026-11-21T12:00:02Z",
            },
          };
        case "cron.runs":
          if (params.job_id === "missing") {
            throw new CoreError({ code: "E_NOT_FOUND", message: `cron job "missing" not found` });
          }
          return {
            runs: [
              {
                run_id: "run-1",
                job_id: params.job_id,
                trigger: "manual",
                outcome: "ok",
                started_at: "2026-11-21T12:00:00Z",
                finished_at: "2026-11-21T12:00:02Z",
                model: "claude-test",
              },
            ],
          };
        case "cron.run_output":
          if (params.run_id === "missing") {
            throw new CoreError({ code: "E_NOT_FOUND", message: `cron run "missing" not found` });
          }
          return { run_id: params.run_id, output_ref: "sha256:00", output: "cron job finished\n" };
        case "checkpoints.list":
          return {
            checkpoints: [
              {
                id: "cp_01",
                turn_id: "turn-1",
                created: "2026-11-21T12:00:00Z",
                fileCount: 2,
                bytes: 42,
                files: [
                  { path: "/srv/trellis/ws/coder/a.txt", existed: true, size: 42 },
                  { path: "/srv/trellis/ws/coder/b.txt", existed: false, size: 0 },
                ],
              },
            ],
          };
        case "checkpoints.roll":
          if (params.checkpoint_id === "missing") {
            throw new CoreError({ code: "E_NOT_FOUND", message: `checkpoint "missing" not found` });
          }
          return {
            checkpointId: params.checkpoint_id,
            turnId: "turn-1",
            restored: ["/srv/trellis/ws/coder/a.txt"],
            deleted: ["/srv/trellis/ws/coder/b.txt"],
            skipped: [],
            bytes: 42,
          };
        case "budget.status":
          return {
            timezone: "UTC",
            node: { id: "node", period: "month", spent_usd: 1.25, limit_usd: 100, state: "ok" },
            agents: [
              {
                agent_id: params.agent_id ?? "coder",
                day: { id: params.agent_id ?? "coder", period: "day", spent_usd: 0.25, limit_usd: 5, state: "ok" },
                month_spent_usd: 1.25,
              },
            ],
          };
        case "budget.set":
          return {
            timezone: "UTC",
            node: {
              id: "node",
              period: "month",
              spent_usd: 1.25,
              limit_usd: params.period === "month" ? params.limit_usd : 100,
              state: "ok",
            },
            agents: params.agent_id
              ? [
                  {
                    agent_id: params.agent_id,
                    day: {
                      id: params.agent_id,
                      period: "day",
                      spent_usd: 0.25,
                      limit_usd: params.limit_usd,
                      state: "ok",
                    },
                    month_spent_usd: 1.25,
                  },
                ]
              : [],
          };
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
