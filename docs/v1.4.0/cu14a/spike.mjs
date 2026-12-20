// cu14a spike: can pi-codemode (QuickJS in a worker thread) run model-style JavaScript that calls
// our (fake) computer-use tools? Scratch only, no product file. Run: node spike.mjs
// Every line starting with "RESULT" is evidence; the run prints the Node version, the platform and the user.
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import os from "node:os";

const t0 = () => performance.now();
const ms = (a) => Math.round((performance.now() - a) * 10) / 10;
const rss = () => Math.round(process.memoryUsage().rss / 1048576);
const out = (name, o) => console.log("RESULT", name, JSON.stringify(o));
const sleep = (n) => new Promise((r) => setTimeout(r, n));

console.log("RESULT env", JSON.stringify({ node: process.version, platform: process.platform, arch: process.arch,
  user: os.userInfo().username, cpus: os.cpus().length, rss_mb_start: rss() }));

// Fake desktop tools: they only record the call, like a driver would after its own safety check.
function fakeTools(log, gate) {
  const tool = (name, fn) => ({ name, execute: async (args, ctx) => { gate?.(name, args, ctx); log.push(name); await sleep(1); return fn(args); } });
  return [
    tool("screenshot", () => ({ width: 1920, height: 1080, text: "Untitled - Notepad" })),
    tool("click", (a) => ({ ok: true, x: a.x, y: a.y })),
    tool("type_text", (a) => ({ ok: true, typed: a.text.length })),
    tool("boom", () => { throw new Error("driver says: window not found"); }),
  ];
}
const exited = (box) => (p) => { box.push(p); };
// stop() unrefs the worker, so a script that only awaits the exit promise would end with the loop empty
// (Node: "unsettled top-level await"). A real service keeps its own loop alive; here we hold it with a timer.
const hold = async (p) => { const t = setInterval(() => {}, 50); try { await p; } finally { clearInterval(t); } };

// 1. two fake tools from model-style JavaScript
{ const log = [], w = []; const sb = new CodemodeSandbox({ tools: fakeTools(log), onWorkerStarted: exited(w) });
  const a = t0();
  const r = await sb.execute(`
    const shot = await tools.screenshot({});
    text("screen " + shot.width + "x" + shot.height + " title=" + shot.text);
    const c = await tools.click({ x: 100, y: 200 });
    return { shot: shot.text, clicked: c.ok };`);
  out("1-two-tools", { ms: ms(a), ok: r.ok, value: r.value, output: r.output, calls: r.calls.map((c) => c.name + ":" + c.status), hostSaw: log });
  await sb.close(); }

// 2. loop of 50 calls
{ const log = []; const sb = new CodemodeSandbox({ tools: fakeTools(log) });
  const a = t0();
  const r = await sb.execute(`let n = 0; for (let i = 0; i < 50; i++) { const c = await tools.click({ x: i, y: i * 2 }); if (c.ok) n++; } return n;`);
  out("2-loop-50", { ms: ms(a), ok: r.ok, value: r.value, calls: r.calls.length, hostSaw: log.length, rss_mb: rss() });
  await sb.close(); }

// 3. thrown errors: the script throws; a tool throws and the script catches it; a tool throws and the script does not catch it
{ const log = []; const sb = new CodemodeSandbox({ tools: fakeTools(log) });
  let r = await sb.execute(`throw new TypeError("model wrote a bug");`);
  out("3a-script-throws", { ok: r.ok, kind: r.error?.kind, name: r.error?.name, message: r.error?.message });
  r = await sb.execute(`try { await tools.boom({}); } catch (e) { return "caught: " + e.message; }`);
  out("3b-tool-throws-caught", { ok: r.ok, value: r.value, call: r.calls.map((c) => c.name + ":" + c.status) });
  r = await sb.execute(`await tools.boom({}); return "not reached";`);
  out("3c-tool-throws-uncaught", { ok: r.ok, kind: r.error?.kind, message: r.error?.message });
  r = await sb.execute(`this is not javascript`);
  out("3d-syntax-error", { ok: r.ok, kind: r.error?.kind, name: r.error?.name });
  await sb.close(); }

// 4. infinite loop cut by timeoutMs; the worker really exits
{ const w = []; const sb = new CodemodeSandbox({ timeoutMs: 1500, onWorkerStarted: exited(w) });
  const a = t0();
  const r = await sb.execute(`while (true) {}`);
  const tr = ms(a);
  await hold(w[0]); const te = ms(a);
  out("4a-infinite-loop", { timeoutMs: 1500, result_ms: tr, worker_exited_ms: te, ok: r.ok, kind: r.error?.kind, message: r.error?.message });
  const a2 = t0();
  const r2 = await sb.execute(`let p = Promise.resolve(); const f = () => p.then(f); f(); await new Promise(() => {});`);
  await hold(w[1]); out("4b-microtask-spin", { result_ms: ms(a2), ok: r2.ok, kind: r2.error?.kind });
  await sb.close(); }

// 5. memoryLimitBytes
{ const w = []; const sb = new CodemodeSandbox({ memoryLimitBytes: 16 * 1048576, onWorkerStarted: exited(w) });
  const a = t0();
  const r = await sb.execute(`const keep = []; for (let i = 0; i < 1e6; i++) keep.push(new Array(1000).fill(i)); return keep.length;`);
  out("5-memory-limit-16MiB", { ms: ms(a), ok: r.ok, kind: r.error?.kind, name: r.error?.name, message: r.error?.message });
  const r2 = await sb.execute(`return [1,2,3].length`);
  out("5b-next-run-still-works", { ok: r2.ok, value: r2.value });
  await sb.close(); }

// 6. STOP BETWEEN CALLS: the host decides before each desktop call. A policy "sensitive" on the 3rd click.
//    6a: the host throws from the tool; the model program catches it and goes on (so a throw is NOT a stop).
//    6b: the host aborts the run with a reason (and refuses the act itself); the program ends, later calls never reach the host.
{ const log = [];
  const sensitive = (name, args) => { if (name === "click" && args.x === 3) throw new Error("STOP: Delete needs the owner"); };
  const sb = new CodemodeSandbox({ tools: fakeTools(log, sensitive) });
  const r = await sb.execute(`const done = []; for (let i = 1; i <= 6; i++) { try { await tools.click({ x: i, y: 0 }); done.push(i); } catch (e) { done.push("err:" + e.message); } } return done;`);
  out("6a-throw-is-not-a-stop", { ok: r.ok, value: r.value, hostSaw: log });
  await sb.close(); }
{ const log = []; const ctl = new AbortController(); const w = [];
  const gate = (name, args) => { if (name === "click" && args.x === 3) { ctl.abort(new Error("STOP before call 3: Delete needs the owner")); throw new Error("stopped"); } };
  const sb = new CodemodeSandbox({ tools: fakeTools(log, gate), onWorkerStarted: exited(w) });
  const a = t0();
  const r = await sb.execute(`const done = []; for (let i = 1; i <= 6; i++) { try { await tools.click({ x: i, y: 0 }); done.push(i); } catch (e) { done.push("err"); } } return done;`, { signal: ctl.signal });
  const tr = ms(a); await hold(w[0]);
  out("6b-abort-stops-program", { result_ms: tr, worker_exited_ms: ms(a), ok: r.ok, kind: r.error?.kind, message: r.error?.message,
    calls: r.calls.map((c) => c.name + ":" + c.status), hostSaw: log });
  await sb.close(); }
{ // 6c: stop between two calls, from the host side after call 2 returns (no tool involved in the decision)
  const log = []; const ctl = new AbortController(); let n = 0;
  const tools = fakeTools(log).map((t) => ({ ...t, execute: async (args, ctx) => { const v = await t.execute(args, ctx); if (++n === 2) ctl.abort(new Error("owner pressed stop")); return v; } }));
  const sb = new CodemodeSandbox({ tools });
  const r = await sb.execute(`for (let i = 0; i < 10; i++) await tools.click({ x: i, y: 0 }); return "finished";`, { signal: ctl.signal });
  out("6c-abort-after-call-2", { ok: r.ok, kind: r.error?.kind, message: r.error?.message, calls: r.calls.map((c) => c.name + ":" + c.status), hostSaw: log });
  await sb.close(); }
{ // 6d: the tool's own signal fires when the run ends, so a driver can cancel an in-flight desktop action
  let sawAbort = false; const ctl = new AbortController();
  const slow = { name: "slow_click", execute: async (_a, ctx) => { ctx.signal.addEventListener("abort", () => { sawAbort = true; }); setTimeout(() => ctl.abort(new Error("stop now")), 50); await sleep(400); return "late"; } };
  const sb = new CodemodeSandbox({ tools: [slow] });
  const r = await sb.execute(`return await tools.slow_click({});`, { signal: ctl.signal });
  await sleep(10);
  out("6d-inflight-call-gets-signal", { kind: r.error?.kind, toolSignalAborted: sawAbort, calls: r.calls.map((c) => c.name + ":" + c.status) });
  await sb.close(); }

// 7. cost of a cold run (each run starts a worker + a VM) and memory
{ const sb = new CodemodeSandbox({ tools: fakeTools([]) });
  const times = []; for (let i = 0; i < 10; i++) { const a = t0(); await sb.execute(`return 1`); times.push(ms(a)); }
  out("7-cold-run-x10", { first_ms: times[0], median_ms: [...times].sort((x, y) => x - y)[5], max_ms: Math.max(...times), rss_mb_end: rss() });
  await sb.close(); }
console.log("RESULT done", JSON.stringify({ rss_mb_end: rss(), peak_rss_mb: Math.round(process.resourceUsage().maxRSS / 1024), elapsed_s: Math.round(performance.now() / 100) / 10 }));
