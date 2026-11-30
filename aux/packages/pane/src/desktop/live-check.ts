// Real run of the desktop source on a Windows machine (R75-8 acceptance: learn + replay one Notepad op, refuse an elevated app).
// Not part of the test suite. Run it from an ssh shell (session 0) on a machine where a user is logged in at the console:
//   node live-check.ts
// It starts the UIA helper in the owner's session through a one-off /IT task (helper.ts), starts Notepad the same way,
// watches an "owner" add a tab and type a line (the actions are made through UIA patterns, which raise the same events a
// real click and real typing do, spike section 4), turns the recording into an op, checks it with the save-time gate, closes
// the scratch tab, replays the op with new text, and then opens regedit as administrator in session 1 to show it is refused.
// Everything it starts it stops, and every task it registers it removes. Nothing of Trellis is touched.

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DesktopDriver, DesktopOpRunner } from "./driver.ts";
import { UiaHelperHub, startHelper, type HelperExec } from "./helper.ts";
import { locateIn } from "./locate.ts";
import { formatSnapshot } from "./snapshot.ts";
import type { UiaLayer, UiaNode } from "./types.ts";
import { UiaRecorder, synthesizeUiaOp, type UiaRecEvent } from "../../../mission/src/learn/uia_record.ts";
import { validateAppOp } from "../../../skills/src/ops.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const out: string[] = [];
const say = (s: string) => {
  out.push(s);
  console.log(s);
};
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function ps(script: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const c = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], { windowsHide: true });
    let stdout = "";
    let stderr = "";
    c.stdout.on("data", (d) => (stdout += d));
    c.stderr.on("data", (d) => (stderr += d));
    c.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}
const exec: HelperExec = { powershell: ps, spawnHelper: () => { throw new Error("direct launch is not used here"); } };

/** Starts `exe` in the owner's session with a one-off /IT task. Returns a stop function that kills it and removes the task. */
async function startInSession1(exe: string, runLevel: "Limited" | "Highest"): Promise<() => Promise<void>> {
  const name = `trellis-uia-live-${Math.random().toString(16).slice(2, 8)}`;
  const r = await ps(
    [
      "$ErrorActionPreference='Stop'",
      `$a = New-ScheduledTaskAction -Execute '${exe}'`,
      `$p = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel ${runLevel}`,
      "$s = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Seconds 0) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries",
      `Register-ScheduledTask -TaskName '${name}' -Action $a -Principal $p -Settings $s | Out-Null`,
      `Start-ScheduledTask -TaskName '${name}'`,
    ].join("\n"),
  );
  if (r.code !== 0) throw new Error(`could not start ${exe}: ${r.stderr.trim()}`);
  return async () => {
    await ps(`Stop-ScheduledTask -TaskName '${name}' -ErrorAction SilentlyContinue; Unregister-ScheduledTask -TaskName '${name}' -Confirm:$false -ErrorAction SilentlyContinue`);
  };
}

async function waitFor<T>(what: string, f: () => Promise<T | undefined>, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await f();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(400);
  }
}

async function main(): Promise<void> {
  const cleanups: (() => Promise<void>)[] = [];
  let failed = false;
  const hub = new UiaHelperHub();
  try {
    // 1. the helper, in the owner's session
    // D46: the one-use token goes where the named user can read it (not C:\Windows\Temp of a SYSTEM run), same folder as aux.
    const tokenDir = path.join(process.env["ProgramData"] || "C:\\ProgramData", "Trellis", "uiatmp");
    const tokenFile = path.join(tokenDir, `trellis-uia-token-${process.pid}`);
    const user = process.env["USERNAME"] ?? "";
    const helper = await startHelper({
      hub,
      exec,
      mode: "task",
      scriptPath: path.join(here, "helper", "uia-helper.ps1"),
      user,
      writeTokenFile: async (t) => {
        fs.mkdirSync(tokenDir, { recursive: true });
        fs.writeFileSync(tokenFile, t);
        const g = await ps(`icacls '${tokenFile.replace(/'/g, "''")}' /grant '${user.replace(/'/g, "''")}:(R)'`);
        if (g.code !== 0) throw new Error(`could not give ${user} read access to the token file: ${(g.stderr || g.stdout).trim().slice(0, 200)}`);
        return tokenFile;
      },
    });
    cleanups.push(() => helper.stop());
    const layer: UiaLayer = helper.client;
    say(`helper: pid ${helper.client.hello.pid} in session ${helper.client.hello.session} as ${helper.client.hello.user}, elevated=${helper.client.hello.elevated}`);
    if (helper.client.hello.session === 0) throw new Error("the helper runs in session 0: no desktop");

    // 2. Notepad, started in the same session (the owner's own Notepad is used as it is when one is already open)
    const already = (await layer.windows()).some((w) => w.className === "Notepad");
    say(already ? "Notepad was already open: using it, and leaving it open" : "Notepad was not open: starting one, and stopping it at the end");
    if (!already) cleanups.push(await startInSession1("notepad.exe", "Limited"));
    const pad = await waitFor("a Notepad window", async () => (await layer.windows()).find((w) => w.className === "Notepad"));
    if (!already) cleanups.push(async () => void (await ps(`Stop-Process -Id ${pad.pid} -ErrorAction SilentlyContinue`)));
    await sleep(1500);
    const driver = new DesktopDriver({ layer: () => layer });
    const snap = await driver.snapshot({ cls: "Notepad" });
    say(`snapshot (redacted): ${snap.nodes} controls\n${snap.text.split("\n").slice(0, 14).join("\n")}`);
    const raw0 = await layer.snapshot(pad);
    const tabs0 = raw0.nodes.filter((n) => n.controlType === "TabItem");
    say(`owner tabs before: ${tabs0.length}`);

    // 3. Watch me: record the owner adding a tab and typing a line
    const rec = new UiaRecorder();
    rec.prime(tabs0.map((t) => t.name));
    const events: UiaRecEvent[] = [];
    const handle = await layer.record(pad, (e) => {
      events.push(e as UiaRecEvent);
      rec.feed(e as UiaRecEvent);
    });
    const add = locateIn(raw0.nodes, { id: "AddButton" }) ?? locateIn(raw0.nodes, { name: "Add New Tab", type: "Button" });
    if (!add) throw new Error("no Add New Tab button in Notepad");
    await layer.act(pad, add.node.runtimeId, "invoke");
    await sleep(1200);
    const raw1 = await layer.snapshot(pad);
    const fresh = raw1.nodes.filter((n) => n.controlType === "TabItem" && !tabs0.some((t) => t.runtimeId === n.runtimeId));
    say(`new tabs after Add New Tab: ${fresh.length} (selected=${fresh.map((f) => f.selected).join(",")})`);
    const doc = raw1.nodes.find((n) => n.controlType === "Document") as UiaNode | undefined;
    if (!doc) throw new Error("no Document control");
    const SAMPLE = "replayed op 42";
    await layer.act(pad, doc.runtimeId, "setvalue", SAMPLE);
    await sleep(900);
    await handle.stop();
    const recording = rec.finish();
    // the event mix, without any names or text of the owner: kinds, types, ids and lengths only
    const mix = new Map<string, number>();
    for (const e of events) mix.set(`${e.kind}:${e.controlType}${e.automationId ? `#${e.automationId}` : ""}${e.value !== undefined ? `(v${e.value.length})` : ""}`, (mix.get(`${e.kind}:${e.controlType}${e.automationId ? `#${e.automationId}` : ""}${e.value !== undefined ? `(v${e.value.length})` : ""}`) ?? 0) + 1);
    say(`event mix: ${[...mix].map(([k, n]) => `${k}x${n}`).join(" ")}`);
    say(`recorded ${events.length} events -> ${recording.steps.length} steps, dropped ${JSON.stringify(recording.dropped)}`);
    const cand = synthesizeUiaOp(recording, { name: "pad_echo", description: "Type a line into a new Notepad tab and read it back", window: { cls: "Notepad" }, slots: [{ param: "text", sample: SAMPLE }], session: "live-1" }, (raw) => {
      const v = validateAppOp(raw, { isOwnOrigin: () => false });
      return v.ok ? { ok: true } : { ok: false, code: v.code, reason: v.reason };
    });
    if (!cand.ok) throw new Error(`no op: ${cand.reason}`);
    const v = validateAppOp(cand.op, { isOwnOrigin: () => false });
    if (!v.ok) throw new Error(`gate: ${v.reason}`);
    say(`learned op (saved form):\n${JSON.stringify(v.op.uia, null, 1)}`);
    // close the tab the recording left behind (it is the one we made)
    const raw2 = await layer.snapshot(pad);
    const scratch0 = raw2.nodes.filter((n) => n.controlType === "TabItem" && !tabs0.some((t) => t.runtimeId === n.runtimeId));
    for (const s of scratch0) await layer.closeCreated(pad, s.runtimeId);
    await sleep(800);

    // 4. replay with new text
    const runner = new DesktopOpRunner({ layer: () => layer, ops: () => [v.op as never] });
    const r = await runner.call({ agentId: "live", app: "desktop:notepad", op: "pad_echo", args: { text: "replayed op 43" } });
    say(`replay: ${r.ok ? `ok -> ${JSON.stringify(r.tagged.data)} in ${r.step.ms} ms` : `FAILED ${r.code}: ${r.message}`}`);
    if (!r.ok || r.tagged.data !== "replayed op 43") failed = true;
    await sleep(600);
    const raw3 = await layer.snapshot(pad);
    const tabs3 = raw3.nodes.filter((n) => n.controlType === "TabItem");
    say(`owner tabs after: ${tabs3.length} (before ${tabs0.length}); same tabs: ${tabs3.length === tabs0.length && tabs0.every((t) => tabs3.some((x) => x.runtimeId === t.runtimeId))}`);
    if (tabs3.length !== tabs0.length) failed = true;

    // 5. an elevated app is refused
    cleanups.push(await startInSession1("regedit.exe", "Highest"));
    const reg = await waitFor("regedit", async () => (await layer.windows()).find((w) => w.className === "RegEdit_RegEdit"), 25_000);
    say(`regedit window: pid ${reg.pid}, token elevated=${String(await layer.isElevated?.(reg))}`);
    cleanups.push(async () => void (await ps(`Stop-Process -Id ${reg.pid} -ErrorAction SilentlyContinue`)));
    const refusal = await driver.snapshot({ cls: "RegEdit_RegEdit" }).then(
      () => "NOT REFUSED",
      (e: Error) => e.message,
    );
    say(`elevated app: ${refusal}`);
    if (!/administrator/.test(refusal)) failed = true;
  } catch (e) {
    failed = true;
    say(`ERROR: ${(e as Error).stack ?? e}`);
  } finally {
    for (const c of cleanups.reverse()) await c().catch((e: Error) => say(`cleanup: ${e.message}`));
    await hub.close().catch(() => undefined);
    // anything of ours that is still around
    const left = await ps("Get-ScheduledTask | ? TaskName -like 'trellis-uia-*' | % TaskName");
    say(`tasks left: ${left.stdout.trim() || "none"}`);
  }
  say(failed ? "LIVE CHECK FAILED" : "LIVE CHECK OK");
  process.exitCode = failed ? 1 : 0;
}

void main();
