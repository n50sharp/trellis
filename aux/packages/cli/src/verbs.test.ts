// Tests for `trellis` CLI verbs: approvals, audit, cron, checkpoints, and budget.
// Covers human output, --json, usage errors (exit 2), errors.json mapping (exit 1),
// non-interactive --yes guards on approvals approve and checkpoints roll (exit 2).

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough, Readable } from "node:stream";
import { test } from "node:test";

import { startFakeAux } from "./fakeaux.ts";
import type { FakeAux } from "./fakeaux.ts";
import { run } from "./main.ts";
import type { Runtime } from "./main.ts";

class Sink {
  chunks: string[] = [];
  write(s: string): boolean {
    this.chunks.push(s);
    return true;
  }
  get text(): string {
    return this.chunks.join("");
  }
}

interface Ran {
  code: number;
  stdout: Sink;
  stderr: Sink;
}

async function cli(srv: FakeAux, args: string[], extra?: Partial<Runtime>): Promise<Ran> {
  const stdout = new Sink();
  const stderr = new Sink();
  const stdin = Readable.from([]) as Readable & { isTTY?: boolean };
  const code = await run(args, {
    stdout,
    stderr,
    stdin,
    env: { TRELLIS_AUX_SOCKET: srv.endpoint },
    onSigint: () => () => {},
    exit: (c) => {
      throw new Error(`unexpected hard exit ${c}`);
    },
    ...extra,
  });
  return { code, stdout, stderr };
}

async function withAux(fn: (srv: FakeAux) => Promise<void>): Promise<void> {
  const srv = await startFakeAux();
  try {
    await fn(srv);
  } finally {
    await srv.close();
  }
}

function lastCall(srv: FakeAux, method: string): Record<string, unknown> | undefined {
  return srv.calls.filter((c) => c.method === method).at(-1)?.params;
}

test("approvals list, show, approve (requires --yes), and deny", () =>
  withAux(async (srv) => {
    // list default -> pending
    let r = await cli(srv, ["approvals", "list"]);
    assert.equal(r.code, 0, r.stderr.text);
    assert.deepEqual(lastCall(srv, "approvals.list"), { state: "pending" });
    assert.match(r.stdout.text, /^ID\s+STATE\s+RISK\s+OP\s+AGENT\s+DIGEST/m);
    assert.match(r.stdout.text, /esc-1\s+pending\s+medium\s+fs\.write_outside\s+coder\s+sha256:abc123/);
    assert.ok(r.stdout.text.includes('<<untrusted "need hosts entry">>'));

    // list --state all --json
    r = await cli(srv, ["approvals", "list", "--state", "all", "--json"]);
    assert.equal(r.code, 0);
    assert.deepEqual(lastCall(srv, "approvals.list"), {});
    const listObj = JSON.parse(r.stdout.text) as { approvals: Array<{ id: string }> };
    assert.equal(listObj.approvals.length, 2);

    // show
    r = await cli(srv, ["approvals", "show", "esc-1"]);
    assert.equal(r.code, 0);
    assert.match(r.stdout.text, /digest:\s+sha256:abc123/);
    assert.match(r.stdout.text, /args:\s+\{"path":"\/etc\/hosts"/);
    assert.ok(r.stdout.text.includes('<<untrusted "need hosts entry">>'));

    r = await cli(srv, ["approvals", "show", "esc-1", "--json"]);
    assert.equal(r.code, 0);
    assert.equal((JSON.parse(r.stdout.text) as { id: string }).id, "esc-1");

    // E_NOT_FOUND mapping
    r = await cli(srv, ["approvals", "show", "missing"]);
    assert.equal(r.code, 1);
    assert.equal(r.stdout.text, "");
    assert.equal(r.stderr.text, 'error: E_NOT_FOUND: approval "missing" not found\n');

    // approve without --yes in non-interactive mode prints preview and exits 2 without deciding
    const beforeApprove = srv.calls.filter((c) => c.method === "approvals.decide").length;
    r = await cli(srv, ["approvals", "approve", "esc-1"]);
    assert.equal(r.code, 2);
    assert.match(r.stdout.text, /digest:\s+sha256:abc123/);
    assert.match(r.stdout.text, /args:\s+\{"path":"\/etc\/hosts"/);
    assert.match(r.stdout.text, /re-run with --yes/);
    assert.equal(srv.calls.filter((c) => c.method === "approvals.decide").length, beforeApprove);

    // approve with --yes shows digest & args and sends approvals.decide
    r = await cli(srv, ["approvals", "approve", "esc-1", "--ttl", "60", "--note", "checked", "--yes"]);
    assert.equal(r.code, 0, r.stderr.text);
    assert.match(r.stdout.text, /digest:\s+sha256:abc123/);
    assert.match(r.stdout.text, /args:\s+\{"path":"\/etc\/hosts"/);
    assert.match(r.stdout.text, /esc-1: done \(grant g-1\)/);
    assert.deepEqual(lastCall(srv, "approvals.decide"), {
      id: "esc-1",
      decision: "approve",
      reason: "checked",
    });

    // approve --yes --json
    r = await cli(srv, ["approvals", "approve", "esc-1", "--yes", "--json"]);
    assert.equal(r.code, 0);
    assert.equal((JSON.parse(r.stdout.text) as { grant_id: string }).grant_id, "g-1");

    // interactive TTY approve prompts and confirms on 'y'
    const ttyIn = new PassThrough() as PassThrough & { isTTY?: boolean };
    ttyIn.isTTY = true;
    ttyIn.end("y\n");
    r = await cli(srv, ["approvals", "approve", "esc-1"], { stdin: ttyIn });
    assert.equal(r.code, 0, r.stderr.text);
    assert.match(r.stdout.text, /Approve esc-1\?/);
    assert.match(r.stdout.text, /esc-1: done/);

    // deny
    r = await cli(srv, ["approvals", "deny", "esc-1", "--note", "too risky"]);
    assert.equal(r.code, 0);
    assert.match(r.stdout.text, /esc-1: denied — too risky/);
    assert.deepEqual(lastCall(srv, "approvals.decide"), {
      id: "esc-1",
      decision: "deny",
      reason: "too risky",
    });

    r = await cli(srv, ["approvals", "deny", "missing", "--json"]);
    assert.equal(r.code, 1);
    assert.equal(r.stdout.text, "");
    assert.match(r.stderr.text, /^error: E_NOT_FOUND:/);
  }));

test("audit query and audit export (csv/json, stdout and --out)", () =>
  withAux(async (srv) => {
    let r = await cli(srv, [
      "audit",
      "--agent",
      "coder",
      "--actor",
      "agent:coder",
      "--kind",
      "escalation",
      "--kind",
      "grant_used",
      "--since",
      "2026-11-21T00:00:00Z",
      "--until",
      "2026-11-21T23:59:59Z",
      "--limit",
      "1",
      "--cursor",
      "5",
    ]);
    assert.equal(r.code, 0, r.stderr.text);
    assert.deepEqual(lastCall(srv, "audit.query"), {
      agent_id: "coder",
      actor: "agent:coder",
      types: ["escalation", "grant_used"],
      since: "2026-11-21T00:00:00Z",
      until: "2026-11-21T23:59:59Z",
      limit: 1,
      after_seq: 5,
    });
    assert.match(r.stdout.text, /^SEQ\s+TS\s+KIND\s+AGENT\s+PRINCIPAL\s+SUMMARY/m);
    assert.match(r.stdout.text, /^10\s+2026-11-21T10:00:00Z\s+escalation\s+coder/m);
    assert.match(r.stdout.text, /^next cursor: 10$/m);

    r = await cli(srv, ["audit", "--agent", "coder", "--json"]);
    assert.equal(r.code, 0);
    assert.equal((JSON.parse(r.stdout.text) as { events: unknown[] }).events.length, 1);

    // audit export csv to stdout
    r = await cli(srv, ["audit", "export", "--format", "csv", "--agent", "coder"]);
    assert.equal(r.code, 0, r.stderr.text);
    assert.match(r.stdout.text, /^seq,ts,kind,/);
    assert.deepEqual(lastCall(srv, "audit.export"), { format: "csv", agent_id: "coder" });

    // audit export json to --out file
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-cli-audit-"));
    try {
      const outPath = path.join(tmpDir, "audit.jsonl");
      r = await cli(srv, ["audit", "export", "--format", "json", "--out", outPath, "--kind", "escalation"]);
      assert.equal(r.code, 0, r.stderr.text);
      assert.match(r.stdout.text, /exported 1 events \(json\) to /);
      const written = fs.readFileSync(outPath, "utf8");
      assert.equal((JSON.parse(written.trim()) as { seq: number }).seq, 10);

      r = await cli(srv, ["audit", "export", "--format", "csv", "--out", outPath, "--json"]);
      assert.equal(r.code, 0);
      assert.equal((JSON.parse(r.stdout.text) as { format: string }).format, "csv");
      assert.match(fs.readFileSync(outPath, "utf8"), /^seq,ts,kind,/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    // E_NOT_FOUND
    r = await cli(srv, ["audit", "--agent", "ghost"]);
    assert.equal(r.code, 1);
    assert.match(r.stderr.text, /^error: E_NOT_FOUND:/);
  }));

test("cron list, show, add, pause, resume, delete, run, runs, output", () =>
  withAux(async (srv) => {
    let r = await cli(srv, ["cron", "list"]);
    assert.equal(r.code, 0);
    assert.match(r.stdout.text, /^JOB\s+AGENT\s+SPEC/m);
    assert.match(r.stdout.text, /daily-notes\s+coder\s+every 5m/);

    r = await cli(srv, ["cron", "list", "--json"]);
    assert.equal((JSON.parse(r.stdout.text) as { jobs: unknown[] }).jobs.length, 1);

    r = await cli(srv, ["cron", "show", "daily-notes"]);
    assert.equal(r.code, 0);
    assert.match(r.stdout.text, /job_id:\s+daily-notes/);
    assert.match(r.stdout.text, /prompt:\s+check notes/);

    r = await cli(srv, [
      "cron",
      "add",
      "morning-digest",
      "--cron",
      "0 9 * * 1-5",
      "--agent",
      "coder",
      "--prompt",
      "summarize",
      "--model",
      "gpt-test",
      "--tz",
      "America/New_York",
    ]);
    assert.equal(r.code, 0, r.stderr.text);
    assert.match(r.stdout.text, /^created cron job morning-digest/);
    assert.deepEqual(lastCall(srv, "cron.create"), {
      name: "morning-digest",
      spec: "0 9 * * 1-5",
      agent_id: "coder",
      prompt: "summarize",
      model: "gpt-test",
      tz: "America/New_York",
    });

    r = await cli(srv, ["cron", "add", "poll", "--every", "5m", "--agent", "coder", "--prompt", "ping", "--json"]);
    assert.equal(r.code, 0);
    assert.equal(lastCall(srv, "cron.create")?.spec, "every 5m");
    assert.equal((JSON.parse(r.stdout.text) as { job: { job_id: string } }).job.job_id, "poll");

    r = await cli(srv, ["cron", "add", "once", "--at", "2026-12-01T10:00:00Z", "--agent", "coder", "--prompt", "once"]);
    assert.equal(r.code, 0);
    assert.equal(lastCall(srv, "cron.create")?.spec, "2026-12-01T10:00:00Z");

    r = await cli(srv, ["cron", "pause", "daily-notes"]);
    assert.equal(r.code, 0);
    assert.equal(r.stdout.text, "daily-notes: paused\n");

    r = await cli(srv, ["cron", "resume", "daily-notes"]);
    assert.equal(r.code, 0);
    assert.match(r.stdout.text, /^daily-notes: resumed/);

    r = await cli(srv, ["cron", "run", "daily-notes"]);
    assert.equal(r.code, 0);
    assert.equal(r.stdout.text, "run run-1 for daily-notes: ok\n");

    r = await cli(srv, ["cron", "runs", "daily-notes", "--limit", "10"]);
    assert.equal(r.code, 0);
    assert.deepEqual(lastCall(srv, "cron.runs"), { job_id: "daily-notes", limit: 10 });
    assert.match(r.stdout.text, /^RUN\s+TRIGGER\s+OUTCOME/m);
    assert.match(r.stdout.text, /^run-1\s+manual\s+ok/m);

    r = await cli(srv, ["cron", "output", "run-1"]);
    assert.equal(r.code, 0);
    assert.equal(r.stdout.text, "cron job finished\n");

    r = await cli(srv, ["cron", "output", "run-1", "--json"]);
    assert.equal((JSON.parse(r.stdout.text) as { output: string }).output, "cron job finished\n");

    r = await cli(srv, ["cron", "delete", "daily-notes"]);
    assert.equal(r.code, 0);
    assert.equal(r.stdout.text, "daily-notes: deleted\n");

    // E_NOT_FOUND mapping
    for (const args of [
      ["cron", "show", "missing"],
      ["cron", "pause", "missing"],
      ["cron", "runs", "missing"],
      ["cron", "output", "missing"],
    ]) {
      r = await cli(srv, args);
      assert.equal(r.code, 1);
      assert.match(r.stderr.text, /^error: E_NOT_FOUND:/);
    }
  }));

test("checkpoints list and roll (refuses without --yes)", () =>
  withAux(async (srv) => {
    let r = await cli(srv, ["checkpoints", "list", "coder", "--limit", "5"]);
    assert.equal(r.code, 0, r.stderr.text);
    assert.deepEqual(lastCall(srv, "checkpoints.list"), { agent_id: "coder", limit: 5 });
    assert.match(r.stdout.text, /^ID\s+CREATED\s+TURN\s+FILES\s+BYTES/m);
    assert.match(r.stdout.text, /^cp_01\s+2026-11-21T12:00:00Z\s+turn-1\s+2\s+42$/m);

    r = await cli(srv, ["checkpoints", "list", "coder", "--json"]);
    assert.equal((JSON.parse(r.stdout.text) as { checkpoints: unknown[] }).checkpoints.length, 1);

    // roll without --yes prints file list and exits 2 without calling checkpoints.roll
    const beforeRoll = srv.calls.filter((c) => c.method === "checkpoints.roll").length;
    r = await cli(srv, ["checkpoints", "roll", "coder", "cp_01"]);
    assert.equal(r.code, 2);
    assert.match(r.stdout.text, /restore\s+42\s+\/srv\/trellis\/ws\/coder\/a\.txt/);
    assert.match(r.stdout.text, /delete\s+0\s+\/srv\/trellis\/ws\/coder\/b\.txt/);
    assert.match(r.stdout.text, /re-run with --yes/);
    assert.equal(srv.calls.filter((c) => c.method === "checkpoints.roll").length, beforeRoll);

    // roll without --yes on unknown id returns exit 1 E_NOT_FOUND
    r = await cli(srv, ["checkpoints", "roll", "coder", "missing"]);
    assert.equal(r.code, 1);
    assert.match(r.stderr.text, /^error: E_NOT_FOUND:/);

    // roll with --yes
    r = await cli(srv, ["checkpoints", "roll", "coder", "cp_01", "--yes"]);
    assert.equal(r.code, 0, r.stderr.text);
    assert.equal(r.stdout.text, "rolled back cp_01: 1 restored, 1 deleted, 0 skipped (42 bytes)\n");
    assert.deepEqual(lastCall(srv, "checkpoints.roll"), { agent_id: "coder", checkpoint_id: "cp_01" });

    r = await cli(srv, ["checkpoints", "roll", "coder", "cp_01", "--yes", "--json"]);
    assert.equal((JSON.parse(r.stdout.text) as { checkpointId: string }).checkpointId, "cp_01");

    r = await cli(srv, ["checkpoints", "roll", "coder", "missing", "--yes"]);
    assert.equal(r.code, 1);
    assert.match(r.stderr.text, /^error: E_NOT_FOUND:/);

    r = await cli(srv, ["checkpoints", "list", "ghost"]);
    assert.equal(r.code, 1);
    assert.match(r.stderr.text, /^error: E_NOT_FOUND:/);
  }));

test("budget status and budget set", () =>
  withAux(async (srv) => {
    let r = await cli(srv, ["budget", "status"]);
    assert.equal(r.code, 0, r.stderr.text);
    assert.match(r.stdout.text, /^node \(month, tz UTC\): \$1\.2500 \/ \$100\.0000 \(ok\)/);
    assert.match(r.stdout.text, /^AGENT\s+DAY SPENT\s+DAY LIMIT\s+DAY STATE\s+MONTH SPENT/m);
    assert.match(r.stdout.text, /^coder\s+\$0\.2500\s+\$5\.0000\s+ok\s+\$1\.2500/m);

    r = await cli(srv, ["budget", "status", "--agent", "coder", "--json"]);
    assert.equal(r.code, 0);
    assert.deepEqual(lastCall(srv, "budget.status"), { agent_id: "coder" });
    assert.equal((JSON.parse(r.stdout.text) as { timezone: string }).timezone, "UTC");

    r = await cli(srv, ["budget", "set", "--agent", "coder", "--day", "12.5"]);
    assert.equal(r.code, 0);
    assert.deepEqual(lastCall(srv, "budget.set"), { agent_id: "coder", period: "day", limit_usd: 12.5 });
    assert.match(r.stdout.text, /\$12\.5000/);

    r = await cli(srv, ["budget", "set", "--node", "--month", "250", "--json"]);
    assert.equal(r.code, 0);
    assert.deepEqual(lastCall(srv, "budget.set"), { period: "month", limit_usd: 250 });
    assert.equal((JSON.parse(r.stdout.text) as { node: { limit_usd: number } }).node.limit_usd, 250);

    r = await cli(srv, ["budget", "set", "--node", "--day", "10", "--month", "200"]);
    assert.equal(r.code, 0);
    const setCalls = srv.calls.filter((c) => c.method === "budget.set").slice(-2);
    assert.deepEqual(setCalls.map((c) => c.params), [
      { period: "day", limit_usd: 10 },
      { period: "month", limit_usd: 200 },
    ]);

    r = await cli(srv, ["budget", "status", "--agent", "ghost"]);
    assert.equal(r.code, 1);
    assert.match(r.stderr.text, /^error: E_NOT_FOUND:/);
  }));

test("usage errors on new verbs exit 2 without connecting; USAGE documents all verbs", async () => {
  const connectFails = async (): Promise<never> => {
    throw new Error("must not connect");
  };
  const base: Runtime = {
    stdout: new Sink(),
    stderr: new Sink(),
    stdin: Readable.from([]),
    env: {},
    connect: connectFails,
  };
  const badArgvs = [
    ["approvals"],
    ["approvals", "bogus"],
    ["approvals", "list", "--state", "bogus"],
    ["approvals", "show"],
    ["approvals", "approve", "esc-1", "--ttl", "0"],
    ["approvals", "deny"],
    ["audit", "bogus"],
    ["audit", "--limit", "0"],
    ["audit", "--cursor", "-1"],
    ["audit", "export"],
    ["audit", "export", "--format", "xml"],
    ["cron"],
    ["cron", "bogus"],
    ["cron", "add", "x"],
    ["cron", "add", "x", "--every", "5m", "--cron", "* * * * *", "--agent", "coder", "--prompt", "hi"],
    ["cron", "add", "x", "--every", "5m", "--prompt", "hi"],
    ["cron", "add", "x", "--every", "5m", "--agent", "coder"],
    ["cron", "runs", "x", "--limit", "-5"],
    ["checkpoints"],
    ["checkpoints", "list"],
    ["checkpoints", "roll", "coder"],
    ["budget"],
    ["budget", "set"],
    ["budget", "set", "--agent", "coder", "--node", "--day", "5"],
    ["budget", "set", "--agent", "coder"],
    ["budget", "set", "--agent", "coder", "--month", "100"],
    ["budget", "set", "--node", "--day", "-1"],
  ];
  for (const args of badArgvs) {
    const stderr = new Sink();
    const code = await run(args, { ...base, stderr });
    assert.equal(code, 2, `args ${JSON.stringify(args)}`);
    assert.match(stderr.text, /^error: /);
    assert.match(stderr.text, /usage: trellis/);
  }
  const stdout = new Sink();
  assert.equal(await run(["--help"], { ...base, stdout }), 0);
  for (const verb of ["approvals list", "audit export", "cron add", "checkpoints roll", "budget set"]) {
    assert.ok(stdout.text.includes(verb), `USAGE missing ${verb}`);
  }
});
