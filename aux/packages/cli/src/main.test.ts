// Tests for the `trellis` CLI against a fake trellis-aux on a real temp socket / named pipe.
// Covers chat streaming and exit codes, --json, session/model/agent commands, error mapping, Ctrl-C cancel,
// the REPL and the connection-refused message (schema/v1/aux-api.json; spec 003 scenarios 4, 7, 8).

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import path from "node:path";
import { PassThrough, Readable } from "node:stream";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { InterruptController, STOP_FILE_HINT, runRepl, runTurn } from "./chat.ts";
import type { CliIO } from "./chat.ts";
import { NOT_RUNNING_MESSAGE, connectAux } from "./client.ts";
import { startFakeAux, tempEndpoint } from "./fakeaux.ts";
import type { FakeAux } from "./fakeaux.ts";
import { run } from "./main.ts";
import type { Runtime } from "./main.ts";

const MAIN = path.join(path.dirname(fileURLToPath(import.meta.url)), "main.ts");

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

/** A terminal-like stdout: readline in terminal mode listens on its output ("resize"). */
class TtySink extends EventEmitter {
  private sink = new Sink();
  write(s: string): boolean {
    return this.sink.write(s);
  }
  get text(): string {
    return this.sink.text;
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

test("chat streams deltas as they arrive, one line per tool start/end, guard notice, session and usage", () =>
  withAux(async (srv) => {
    const r = await cli(srv, ["chat", "coder", "hello"]);
    assert.equal(r.code, 0, r.stderr.text);
    // Each delta is written on its own as it arrives (no buffering).
    assert.ok(r.stdout.chunks.includes("Hel") && r.stdout.chunks.includes("lo ") && r.stdout.chunks.includes("world"));
    assert.equal(
      r.stdout.text,
      [
        "Hello world",
        "[tool] write notes.txt",
        "[tool] write notes.txt ok 12 ms",
        "[tool] bash false",
        "[tool] bash false failed 3 ms: exit 1",
        "[guard] loop: 3 identical calls",
        "done",
        "",
      ].join("\n"),
    );
    assert.ok(!r.stdout.text.includes("FOREIGN"), "events of another turn are ignored");
    assert.equal(r.stderr.text, "session: S-new-1\nusage: 120 in, 45 out, cache 30 read / 5 write, $0.0012\n");
    assert.deepEqual(lastCall(srv, "chat.send"), { agent: "coder", text: "hello" });
  }));

test("chat --resume and --session send session_id; --model is passed; both options differing is a usage error", () =>
  withAux(async (srv) => {
    let r = await cli(srv, ["chat", "coder", "--resume", "S-1", "hello"]);
    assert.equal(r.code, 0);
    assert.deepEqual(lastCall(srv, "chat.send"), { agent: "coder", text: "hello", session_id: "S-1" });
    assert.match(r.stderr.text, /^session: S-1$/m);

    r = await cli(srv, ["chat", "coder", "hello", "again", "--session", "S-2", "--model", "gpt-test"]);
    assert.equal(r.code, 0);
    assert.deepEqual(lastCall(srv, "chat.send"), {
      agent: "coder",
      text: "hello again",
      session_id: "S-2",
      model: "gpt-test",
    });

    const before = srv.calls.length;
    r = await cli(srv, ["chat", "coder", "x", "--session", "A", "--resume", "B"]);
    assert.equal(r.code, 2);
    assert.match(r.stderr.text, /same option/);
    assert.equal(srv.calls.length, before, "nothing sent on a usage error");
  }));

test("chat --json prints the chat.send result then one JSON event per line and nothing else", () =>
  withAux(async (srv) => {
    const r = await cli(srv, ["chat", "coder", "hello", "--json"]);
    assert.equal(r.code, 0);
    const lines = r.stdout.text.trimEnd().split("\n");
    const objs = lines.map((l) => JSON.parse(l) as Record<string, unknown>);
    assert.deepEqual(objs[0], { session_id: "S-new-1", turn_id: objs[0]!.turn_id });
    const types = objs.slice(1).map((o) => o.type);
    assert.deepEqual(types, [
      "agent_start",
      "turn_start",
      "message_update",
      "message_update",
      "message_update",
      "message_end",
      "tool_execution_start",
      "tool_execution_end",
      "tool_execution_start",
      "tool_execution_end",
      "guard_notice",
      "message_update",
      "turn_end",
    ]);
    for (const o of objs.slice(1)) assert.equal(o.turn_id, objs[0]!.turn_id);
    assert.equal(r.stderr.text, "");
  }));

test("chat buffers events that arrive before the chat.send response", () =>
  withAux(async (srv) => {
    const r = await cli(srv, ["chat", "coder", "early"]);
    assert.equal(r.code, 0);
    assert.equal(r.stdout.text, "early bird\n");
    assert.match(r.stderr.text, /^session: S-new-1$/m);
  }));

test("chat exit 2 on a cap or a clarify question, with session id and a reply hint", () =>
  withAux(async (srv) => {
    let r = await cli(srv, ["chat", "coder", "cap"]);
    assert.equal(r.code, 2);
    assert.equal(r.stdout.text, "partial\n[guard] cap: turn cap 10 reached\n");
    assert.match(r.stderr.text, /^session: S-new-1$/m);
    assert.match(r.stderr.text, /stopped: turn_cap/);

    r = await cli(srv, ["chat", "coder", "clarify", "--session", "S-9"]);
    assert.equal(r.code, 2);
    assert.equal(r.stdout.text, "Which file?\n");
    assert.match(r.stderr.text, /asking a question; answer with: trellis chat coder --session S-9/);
  }));

test("chat error event: error and hint on stderr, exit 1", () =>
  withAux(async (srv) => {
    const r = await cli(srv, ["chat", "coder", "fail"]);
    assert.equal(r.code, 1);
    assert.equal(r.stdout.text, "");
    assert.match(r.stderr.text, /^error: E_PROVIDER: key rejected$/m);
    assert.match(r.stderr.text, /^hint: run trellisd ctl secret rotate anthropic$/m);
    assert.match(r.stderr.text, /^session: S-new-1$/m);
  }));

test("E_STOPPED from chat.send names the real ctl command to clear the stop file", () =>
  withAux(async (srv) => {
    const r = await cli(srv, ["chat", "stopped", "hello"]);
    assert.equal(r.code, 1);
    assert.equal(r.stdout.text, "");
    assert.equal(r.stderr.text, `error: E_STOPPED: emergency stop is active\nhint: ${STOP_FILE_HINT}\n`);
    assert.equal(STOP_FILE_HINT, "the stop file is set; clear it with trellisd ctl stop --clear");
  }));

test("session list and session show (with --limit), text and --json", () =>
  withAux(async (srv) => {
    let r = await cli(srv, ["session", "list", "coder"]);
    assert.equal(r.code, 0);
    assert.match(r.stdout.text, /^SESSION\s+STARTED\s+LAST SEQ\s+TITLE$/m);
    assert.match(r.stdout.text, /^S-1\s+2026-11-21T10:00:00Z\s+7\s+write notes$/m);

    r = await cli(srv, ["session", "list", "coder", "--json"]);
    assert.deepEqual(JSON.parse(r.stdout.text), {
      sessions: [{ session_id: "S-1", title: "write notes", started_at: "2026-11-21T10:00:00Z", last_event_seq: 7 }],
    });

    r = await cli(srv, ["session", "show", "coder", "S-1", "--limit", "2"]);
    assert.equal(r.code, 0);
    assert.deepEqual(lastCall(srv, "session.history"), { agent: "coder", session_id: "S-1", limit: 2 });
    assert.match(r.stdout.text, /\[2026-11-21T10:00:00Z\] user:\nhi\n/);
    assert.match(r.stdout.text, /assistant \(claude-test\):\nhello there\n\[tool call\] write/);
    assert.ok(!r.stdout.text.includes("secret plan"), "thinking blocks are not printed");

    r = await cli(srv, ["session", "show", "coder", "S-1", "--json"]);
    const res = JSON.parse(r.stdout.text) as { messages: unknown[] };
    assert.equal(res.messages.length, 2);
    assert.deepEqual(lastCall(srv, "session.history"), { agent: "coder", session_id: "S-1" });

    r = await cli(srv, ["session", "show", "coder", "S-1", "--limit", "zero"]);
    assert.equal(r.code, 2);
  }));

test("model list and model set (agent and session scope), text and --json", () =>
  withAux(async (srv) => {
    let r = await cli(srv, ["model", "list"]);
    assert.equal(r.code, 0);
    assert.match(r.stdout.text, /^ID\s+PROVIDER\s+API\s+CONTEXT/m);
    assert.match(r.stdout.text, /^claude-test\s+anthropic\s+anthropic-messages\s+200000\s+8192\s+3\s+15$/m);

    r = await cli(srv, ["model", "list", "--json"]);
    const res = JSON.parse(r.stdout.text) as { models: Array<{ id: string }> };
    assert.equal(res.models[0]!.id, "claude-test");

    r = await cli(srv, ["model", "set", "coder", "gpt-test"]);
    assert.equal(r.code, 0);
    assert.equal(r.stdout.text, "coder: model set to gpt-test\n");
    assert.deepEqual(lastCall(srv, "model.set"), { agent: "coder", model: "gpt-test", scope: "agent" });

    r = await cli(srv, ["model", "set", "coder", "gpt-test", "--session", "S-1", "--json"]);
    assert.equal(r.code, 0);
    assert.equal(r.stdout.text, '{"ok":true}\n');
    assert.deepEqual(lastCall(srv, "model.set"), {
      agent: "coder",
      model: "gpt-test",
      scope: "session",
      session_id: "S-1",
    });
  }));

test("agent list, start and pause|resume|stop|kill map to agent.list / agent.start / agent.signal", () =>
  withAux(async (srv) => {
    let r = await cli(srv, ["agent", "list"]);
    assert.equal(r.code, 0);
    assert.match(r.stdout.text, /^AGENT\s+STATE\s+MODEL\s+SESSIONS\s+LAUNCH$/m);
    assert.match(r.stdout.text, /^coder\s+running\s+claude-test\s+2\s+L-1$/m);
    assert.match(r.stdout.text, /^writer\s+stopped\s+gpt-test\s+0$/m);

    r = await cli(srv, ["agent", "list", "--json"]);
    assert.equal((JSON.parse(r.stdout.text) as { agents: unknown[] }).agents.length, 2);

    r = await cli(srv, ["agent", "start", "coder"]);
    assert.equal(r.stdout.text, "coder: started (launch L-42)\n");
    r = await cli(srv, ["agent", "start", "coder", "--json"]);
    assert.equal(r.stdout.text, '{"launch_id":"L-42"}\n');

    for (const signal of ["pause", "resume", "stop", "kill"]) {
      r = await cli(srv, ["agent", signal, "coder"]);
      assert.equal(r.code, 0);
      assert.equal(r.stdout.text, `coder: ${signal} ok\n`);
      assert.deepEqual(lastCall(srv, "agent.signal"), { agent: "coder", signal });
    }
    r = await cli(srv, ["agent", "kill", "coder", "--json"]);
    assert.equal(r.stdout.text, '{"ok":true}\n');
  }));

test("errors.json codes from the aux map to exit 1 with error: <code>: <message>, nothing on stdout", () =>
  withAux(async (srv) => {
    for (const args of [["agent", "pause", "ghost"], ["session", "list", "ghost", "--json"]]) {
      const r = await cli(srv, args);
      assert.equal(r.code, 1);
      assert.equal(r.stdout.text, "");
      assert.equal(r.stderr.text, 'error: E_NOT_FOUND: agent profile "ghost" not found\n');
    }
  }));

test("usage errors exit 2 without connecting; --help exits 0", async () => {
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
  for (const args of [[], ["bogus"], ["agent", "explode", "x"], ["agent", "pause"], ["model", "list", "--limit", "3"], ["chat"], ["--nope"]]) {
    const stderr = new Sink();
    const code = await run(args, { ...base, stderr });
    assert.equal(code, 2, `args ${JSON.stringify(args)}`);
    assert.match(stderr.text, /^error: /);
    assert.match(stderr.text, /usage: trellis/);
  }
  const stdout = new Sink();
  assert.equal(await run(["--help"], { ...base, stdout }), 0);
  assert.match(stdout.text, /agent start\|pause\|resume\|stop\|kill/);
});

test("cancel function: first interrupt sends chat.cancel for the running turn, the second asks to exit", () =>
  withAux(async (srv) => {
    const peer = await connectAux(srv.endpoint);
    try {
      const stdout = new Sink();
      const stderr = new Sink();
      const io: CliIO = { stdout, stderr, color: false, json: false };
      const controller = new InterruptController();
      assert.equal(controller.onInterrupt(), "exit", "no turn running: exit");

      const done = runTurn(peer, io, { agent: "coder", text: "slow" }, controller);
      while (!stdout.text.includes("thinking")) await new Promise((r) => setTimeout(r, 5));
      assert.equal(controller.onInterrupt(), "cancel");
      assert.equal(controller.onInterrupt(), "exit", "second Ctrl-C exits");
      const outcome = await done;
      assert.equal(outcome.exitCode, 130);
      assert.equal(outcome.stopReason, "cancelled");
      assert.deepEqual(lastCall(srv, "chat.cancel"), { agent: "coder", session_id: "S-new-1" });
      assert.match(stderr.text, /stopped: cancelled/);
      assert.equal(controller.onInterrupt(), "exit", "turn over: exit");
    } finally {
      peer.close();
    }
  }));

test("REPL: one turn per line, the session carries over, /exit quits", () =>
  withAux(async (srv) => {
    const peer = await connectAux(srv.endpoint);
    try {
      const stdout = new Sink();
      const stderr = new Sink();
      const input = new PassThrough();
      const io: CliIO = { stdout, stderr, color: false, json: false };
      const done = runRepl(peer, io, {
        agent: "coder",
        input,
        terminal: false,
        controller: new InterruptController(),
      });
      input.write("hello\n\nearly\n/exit\n");
      const code = await done;
      assert.equal(code, 0);
      const sends = srv.calls.filter((c) => c.method === "chat.send").map((c) => c.params);
      assert.deepEqual(sends, [
        { agent: "coder", text: "hello" },
        { agent: "coder", text: "early", session_id: "S-new-1" },
      ]);
      assert.match(stdout.text, /Hello world/);
      assert.match(stdout.text, /early bird/);
      assert.equal(stderr.text.match(/^session: S-new-1$/gm)?.length, 2);
    } finally {
      peer.close();
    }
  }));

test("REPL on a TTY via `trellis chat <agent>`: one Ctrl-C (readline keypress + process SIGINT) cancels the turn, a second exits", () =>
  withAux(async (srv) => {
    const stdout = new TtySink();
    const stderr = new Sink();
    const stdin = new PassThrough() as PassThrough & { isTTY?: boolean };
    stdin.isTTY = true;
    const handlers = new Set<() => void>();
    const exits: number[] = [];
    // One physical Ctrl-C reaching both channels: readline's keypress SIGINT and every process SIGINT listener.
    const press = (): void => {
      stdin.write("\x03");
      for (const h of [...handlers]) h();
    };
    const waitFor = async (cond: () => boolean): Promise<void> => {
      const deadline = Date.now() + 5000;
      while (!cond()) {
        if (Date.now() > deadline) assert.fail(`timed out; stdout ${JSON.stringify(stdout.text)} stderr ${JSON.stringify(stderr.text)}`);
        await new Promise((r) => setTimeout(r, 5));
      }
    };
    const cancels = (): number => srv.calls.filter((c) => c.method === "chat.cancel").length;
    const thinking = (): number => stdout.text.split("thinking").length - 1;

    const done = run(["chat", "coder"], {
      stdout,
      stderr,
      stdin,
      env: { TRELLIS_AUX_SOCKET: srv.endpoint },
      onSigint: (h) => {
        handlers.add(h);
        return () => handlers.delete(h);
      },
      exit: (c) => {
        exits.push(c);
      },
    });

    // First turn: a single press cancels it and the REPL keeps going.
    await waitFor(() => stderr.text.includes("chatting with coder"));
    stdin.write("slow\n");
    await waitFor(() => thinking() === 1);
    press();
    await waitFor(() => /stopped: cancelled/.test(stderr.text));
    assert.equal(cancels(), 1, "one press sends one chat.cancel");
    assert.deepEqual(exits, [], "one press does not exit the REPL");

    // Second turn: press once (cancel; the fake ends the turn on chat.cancel), then again: the REPL quits 130.
    await new Promise((r) => setTimeout(r, 80));
    stdin.write("slow\n");
    await waitFor(() => thinking() === 2);
    press();
    await waitFor(() => stderr.text.match(/stopped: cancelled/g)?.length === 2);
    assert.equal(cancels(), 2);
    await new Promise((r) => setTimeout(r, 80));
    press();
    const code = await done;
    assert.equal(code, 130, "the second press exits 130");
    assert.deepEqual(exits, [], "idle REPL quits by returning, no hard exit");
    assert.equal(handlers.size, 0, "the REPL removes its SIGINT handler");
    assert.deepEqual(
      srv.calls.filter((c) => c.method === "chat.send").map((c) => c.params),
      [
        { agent: "coder", text: "slow" },
        { agent: "coder", text: "slow", session_id: "S-new-1" },
      ],
    );
  }));

interface Child {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

function spawnCli(
  args: string[],
  env: NodeJS.ProcessEnv,
  onStdout?: (text: string, kill: (sig: NodeJS.Signals) => void) => void,
): Promise<Child> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [MAIN, ...args], {
      env: { ...process.env, NO_COLOR: "1", ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (d: string) => {
      stdout += d;
      onStdout?.(stdout, (sig) => child.kill(sig));
    });
    child.stderr.on("data", (d: string) => (stderr += d));
    child.on("error", reject);
    child.on("close", (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
}

test("bin: `node src/main.ts chat` end to end in a child process, exit 0", () =>
  withAux(async (srv) => {
    const r = await spawnCli(["chat", "coder", "hello"], { TRELLIS_AUX_SOCKET: srv.endpoint });
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /^Hello world\n\[tool\] write notes\.txt\n\[tool\] write notes\.txt ok 12 ms\n/);
    assert.match(r.stderr, /^session: S-new-1\nusage: /);
  }));

test("bin: connection refused prints the not-running message and exits 3", async () => {
  const { endpoint, cleanup } = tempEndpoint();
  try {
    const r = await spawnCli(["agent", "list"], { TRELLIS_AUX_SOCKET: endpoint });
    assert.equal(r.code, 3);
    assert.equal(r.stdout, "");
    assert.ok(r.stderr.includes(NOT_RUNNING_MESSAGE), r.stderr);
    assert.ok(r.stderr.includes(endpoint));
  } finally {
    cleanup();
  }
});

test(
  "bin: SIGINT during a turn sends chat.cancel and exits 130 (Linux)",
  { skip: process.platform === "win32" ? "no SIGINT delivery to a child on Windows; cancel tested directly" : false },
  () =>
    withAux(async (srv) => {
      let sent = false;
      const r = await spawnCli(["chat", "coder", "slow"], { TRELLIS_AUX_SOCKET: srv.endpoint }, (out, kill) => {
        if (!sent && out.includes("thinking")) {
          sent = true;
          kill("SIGINT");
        }
      });
      assert.ok(sent, "the first delta was streamed before the turn ended");
      assert.equal(r.code, 130, r.stderr);
      assert.deepEqual(lastCall(srv, "chat.cancel"), { agent: "coder", session_id: "S-new-1" });
      assert.match(r.stderr, /cancelling/);
      assert.match(r.stderr, /stopped: cancelled/);
    }),
);
