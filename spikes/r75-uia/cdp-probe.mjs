// R75-7 spike: can this Electron app be driven over CDP? Node 24 (already on the box). Run in the user's desktop session.
// For each app: (1) read the Electron fuse wire from the exe, (2) launch with --remote-debugging-pipe and talk CDP over fd 3/4,
// (3) launch again with --remote-debugging-port=0 and read DevToolsActivePort. Each launch gets a throw-away --user-data-dir so the
// owner's profile is never opened, and only the process tree we spawned is killed.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';

const apps = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const only = process.argv[3] && process.argv[3] !== '-' ? process.argv[3] : '';
const FUSES = ['RunAsNode', 'EnableCookieEncryption', 'EnableNodeOptionsEnvironmentVariable', 'EnableNodeCliInspectArguments',
  'EnableEmbeddedAsarIntegrityValidation', 'OnlyLoadAppFromAsar', 'LoadBrowserProcessSpecificV8Snapshot', 'GrantFileProtocolExtraPrivileges'];
const sleep = ms => new Promise(r => setTimeout(r, ms));

function fuses(exe) {
  try {
    const buf = fs.readFileSync(exe); const i = buf.indexOf('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX');
    if (i < 0) return 'no fuse sentinel (not stock Electron, or packaged differently)';
    const n = buf[i + 33], bytes = buf.subarray(i + 34, i + 34 + n);
    return FUSES.slice(0, n).map((f, k) => `${f}=${String.fromCharCode(bytes[k])}`).join(' ');
  } catch (e) { return 'unreadable: ' + e.code; }
}
function kill(child) { try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {} }
function cleanup(dir) { for (let i = 0; i < 5; i++) { try { fs.rmSync(dir, { recursive: true, force: true }); return; } catch { execFileSync('cmd', ['/c', 'ping -n 2 127.0.0.1 >nul']); } } }

async function pipeProbe(app, ud) {
  const t0 = Date.now(); const r = { mode: 'pipe' };
  const args = [...(app.args || []), `--user-data-dir=${ud}`, '--remote-debugging-pipe'];
  let child;
  try { child = spawn(app.exe, args, { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], env: { ...process.env, ...(app.env || {}) } }); }
  catch (e) { return { ...r, error: 'spawn: ' + e.message }; }
  let exited = null; child.on('exit', c => { exited = c; }); child.on('error', e => { r.error = 'spawn: ' + e.code; });
  const out = child.stdio[4], inp = child.stdio[3]; let buf = ''; const waiters = new Map();
  if (!out) { kill(child); return { ...r, error: r.error || 'no pipe' }; }
  out.on('data', d => { buf += d.toString('utf8'); let k; while ((k = buf.indexOf('\0')) >= 0) { const m = JSON.parse(buf.slice(0, k)); buf = buf.slice(k + 1); const w = waiters.get(m.id); if (w) { waiters.delete(m.id); w(m); } } });
  out.on('error', () => {}); inp.on('error', () => {});
  let id = 0;
  const send = (method, params = {}, sessionId, ms = 15000) => new Promise(res => {
    const my = ++id; waiters.set(my, res); setTimeout(() => { if (waiters.delete(my)) res({ timeout: true }); }, ms);
    try { inp.write(JSON.stringify({ id: my, method, params, ...(sessionId ? { sessionId } : {}) }) + '\0'); } catch { res({ timeout: true }); }
  });
  try {
    const v = await send('Browser.getVersion', {}, undefined, app.waitMs || 20000);
    if (v.timeout) { r.result = exited !== null ? `FAIL: process exited (code ${exited}) without answering - single-instance hand-off or switch refused` : 'FAIL: no CDP answer in time'; }
    else {
      r.product = v.result?.product; r.userAgent = (v.result?.userAgent || '').slice(0, 60);
      await send('Target.setDiscoverTargets', { discover: true });
      await sleep(2500);
      const t = await send('Target.getTargets'); const infos = t.result?.targetInfos || [];
      r.targets = infos.map(x => x.type).reduce((a, k) => (a[k] = (a[k] || 0) + 1, a), {});
      const page = infos.find(x => x.type === 'page' && !x.url.startsWith('devtools://'));
      if (page) {
        const at = await send('Target.attachToTarget', { targetId: page.targetId, flatten: true });
        const sid = at.result?.sessionId;
        if (sid) {
          const ev = await send('Runtime.evaluate', { expression: '({host: location.protocol + "//" + location.host, hasNode: typeof require, ready: document.readyState, n: document.querySelectorAll("*").length})', returnByValue: true }, sid);
          r.eval = ev.result?.result?.value ?? ev.error ?? ev.timeout;
          const shot = await send('Page.captureScreenshot', { format: 'png' }, sid, 8000);
          r.screenshotBytes = shot.result?.data ? Math.floor(shot.result.data.length * 0.75) : 0;
        }
      }
      r.result = r.eval ? 'PASS' : (infos.length ? 'PARTIAL: CDP answers, no page to evaluate' : 'PARTIAL: CDP answers, no targets');
    }
  } catch (e) { r.result = 'FAIL: ' + e.message; }
  kill(child); r.ms = Date.now() - t0; return r;
}

async function portProbe(app, ud) {
  const t0 = Date.now(); const r = { mode: 'port' };
  const args = [...(app.args || []), `--user-data-dir=${ud}`, '--remote-debugging-port=0'];
  let child; try { child = spawn(app.exe, args, { stdio: 'ignore', env: { ...process.env, ...(app.env || {}) } }); } catch (e) { return { ...r, error: 'spawn: ' + e.message }; }
  let exited = null; child.on('exit', c => { exited = c; }); child.on('error', e => { r.error = 'spawn: ' + e.code; });
  const f = path.join(ud, 'DevToolsActivePort'); const end = Date.now() + (app.waitMs || 20000);
  while (Date.now() < end && !fs.existsSync(f) && exited === null && !r.error) await sleep(400);
  if (fs.existsSync(f)) {
    const [port] = fs.readFileSync(f, 'utf8').split('\n');
    try { const j = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(); r.product = j.Browser; const l = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); r.targets = l.map(x => x.type).reduce((a, k) => (a[k] = (a[k] || 0) + 1, a), {}); r.result = 'PASS'; r.port = Number(port); }
    catch (e) { r.result = 'PARTIAL: DevToolsActivePort exists but HTTP failed: ' + e.message; }
  } else r.result = exited !== null ? `FAIL: process exited (code ${exited})` : (r.error ? 'FAIL: ' + r.error : 'FAIL: no DevToolsActivePort file in time');
  kill(child); r.ms = Date.now() - t0; return r;
}

const results = [];
for (const app of apps) {
  if (only && app.name !== only) continue;
  console.log(`\n=== ${app.name} (${app.exe})`);
  if (!fs.existsSync(app.exe)) { console.log('  exe not found'); results.push({ name: app.name, result: 'not installed' }); continue; }
  const row = { name: app.name, exe: app.exe, fuses: fuses(app.exe) }; console.log('  fuses:', row.fuses);
  for (const probe of [pipeProbe, portProbe]) {
    const ud = fs.mkdtempSync(path.join(os.tmpdir(), `r75-${app.name.replace(/\W/g, '')}-`));
    const r = await probe(app, ud); console.log('  ' + JSON.stringify(r)); (row[r.mode] = r);
    await sleep(1500); cleanup(ud);
  }
  results.push(row);
}
const outDir = process.argv[4] || 'C:\\Users\\ngomc\\r75-uia\\out';
fs.mkdirSync(outDir, { recursive: true }); fs.writeFileSync(path.join(outDir, `cdp-results${only ? '-' + only : ''}.json`), JSON.stringify(results, null, 1));
