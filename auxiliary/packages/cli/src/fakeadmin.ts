// Test helper: a fake core.v1 admin endpoint on a temp Unix socket or Windows named pipe.
// Implements the core.v1 admin methods used by the `trellis` CLI (schema/v1/core-api.json):
// approvals.list, approvals.show, approvals.decide, ledger.query, audit.export, blob.get, budget.status, budget.set,
// and (T078) fleet.status, policy.status, stop.status.
// Not a test file itself (the runner globs src/*.test.ts).

import { randomBytes } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

import { CoreError, JsonRpcPeer } from "@trellis/aux-sdk";

export interface AdminCall {
  method: string;
  params: Record<string, unknown>;
}

export interface FakeAdmin {
  readonly endpoint: string;
  readonly calls: AdminCall[];
  readonly blobs: Map<string, { data: string; encoding?: "base64" | "utf8" }>;
  setNextAuditExport(res: Record<string, unknown> | undefined): void;
  setNextBlobError(code: string, message: string): void;
  /** Replaces the answer of fleet.status, policy.status or stop.status; an `{error}` value is thrown as that error. */
  setStatus(method: StatusMethod, res: Record<string, unknown> | { error: { code: string; message: string } }): void;
  close(): Promise<void>;
}

let seq = 0;

export type StatusMethod = "fleet.status" | "policy.status" | "stop.status";

export const DEFAULT_STATUS: Record<StatusMethod, Record<string, unknown>> = {
  "fleet.status": { node_id: "n-test", role: "minion", state: "joined", realm_id: "r-1", orphan: false, lease_expires: "2026-11-22T12:01:30Z", outbox_depth: 0, degraded: [] },
  "policy.status": { bundle_version: "7", bundle_hash: "sha256:pol", source: "fleet", overrides: 0 },
  "stop.status": { local: false, fleet: false, kill_inflight: false },
};

export function tempAdminEndpoint(): { endpoint: string; cleanup: () => void } {
  if (process.platform === "win32") {
    return {
      endpoint: `\\\\.\\pipe\\trellis-test-admin-${process.pid}-${++seq}-${randomBytes(4).toString("hex")}`,
      cleanup: () => {},
    };
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-admin-"));
  return {
    endpoint: path.join(dir, "admin.sock"),
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

export async function startFakeAdmin(): Promise<FakeAdmin> {
  const { endpoint, cleanup } = tempAdminEndpoint();
  const calls: AdminCall[] = [];
  const peers = new Set<JsonRpcPeer>();
  const blobs = new Map<string, { data: string; encoding?: "base64" | "utf8" }>();
  let nextAuditExport: Record<string, unknown> | undefined;
  let nextBlobError: { code: string; message: string } | undefined;
  const status = new Map<StatusMethod, Record<string, unknown>>(Object.entries(DEFAULT_STATUS) as Array<[StatusMethod, Record<string, unknown>]>);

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
        case "core.hello":
          return {
            core_version: "0.1.0",
            api_versions: ["core.v1"],
            node_id: "n-test",
            role: "minion",
            principal: "admin",
          };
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
        case "ledger.query":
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
          if (nextAuditExport !== undefined) {
            const override = nextAuditExport;
            nextAuditExport = undefined;
            return override;
          }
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
        case "blob.get": {
          if (nextBlobError !== undefined) {
            const err = nextBlobError;
            nextBlobError = undefined;
            throw new CoreError({ code: err.code, message: err.message });
          }
          const ref = String(params.ref ?? params.blob_ref ?? params.sha256 ?? "");
          const entry = blobs.get(ref);
          if (!entry) {
            throw new CoreError({ code: "E_NOT_FOUND", message: `blob ${ref} not found` });
          }
          return entry.encoding ? { data: entry.data, encoding: entry.encoding } : { data: entry.data };
        }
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
        case "fleet.status":
        case "policy.status":
        case "stop.status": {
          const res = status.get(method)!;
          const err = (res as { error?: { code: string; message: string } }).error;
          if (err) throw new CoreError({ code: err.code, message: err.message });
          return res;
        }
        default:
          throw new CoreError({ code: "E_NOT_FOUND", message: `method "${method}" not found` });
      }
    });
  });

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
    blobs,
    setNextAuditExport(res) {
      nextAuditExport = res;
    },
    setNextBlobError(code, message) {
      nextBlobError = { code, message };
    },
    setStatus(method, res) {
      status.set(method, res as Record<string, unknown>);
    },
    close: async () => {
      for (const p of Array.from(peers)) p.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      cleanup();
    },
  };
}
