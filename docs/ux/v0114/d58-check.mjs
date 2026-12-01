import http from "node:http"; import fs from "node:fs"; import path from "node:path"; import { spawn } from "node:child_process";
const STATIC = process.argv[2], OUT = process.argv[3];
const types = { ".html":"text/html", ".js":"text/javascript", ".mjs":"text/javascript", ".css":"text/css", ".svg":"image/svg+xml", ".json":"application/json" };
const srv = http.createServer((q, r) => {
  const p = new URL(q.url, "http://x").pathname;
  const f = path.join(STATIC, p === "/" ? "index.html" : p);
  if (f.startsWith(STATIC) && fs.existsSync(f) && fs.statSync(f).isFile()) { r.writeHead(200, { "content-type": types[path.extname(f)] || "application/octet-stream" }); return r.end(fs.readFileSync(f)); }
  r.writeHead(404, { "content-type": "application/json" }); r.end("{}");
}).listen(0);
const port = srv.address().port;
const chrome = spawn("/usr/bin/google-chrome", ["--headless=new","--no-sandbox","--remote-debugging-port=9333","--user-data-dir=/tmp/claude-1000/d58-prof","about:blank"], { stdio: "ignore" });
await new Promise(r => setTimeout(r, 2500));
const tabs = await (await fetch("http://127.0.0.1:9333/json")).json();
const ws = new WebSocket(tabs.find(t => t.type === "page").webSocketDebuggerUrl);
await new Promise(r => ws.onopen = r);
let id = 0; const pend = new Map();
ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) pend.get(m.id)(m.result ?? m.error); };
const send = (method, params = {}) => new Promise(r => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result?.value;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const results = []; let fail = 0;
for (const page of ["operate.html", "minion-operate.html"]) for (const [w, h] of [[1280,650],[1366,768],[1440,900]]) {
  await send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  await send("Page.navigate", { url: `http://127.0.0.1:${port}/${page}` });
  await sleep(2500);
  const btns = await ev(`document.querySelectorAll('.open-app-btn').length`);
  for (let i = 0; i < btns; i++) {
    await ev(`document.querySelectorAll('.open-app-btn').forEach(b=>{ if(b.getAttribute('aria-expanded')==='true') b.click(); }); document.querySelectorAll('.open-app-btn')[${i}].click(); 1`);
    await sleep(300);
    const r = await ev(`(() => { const f=document.querySelectorAll('.open-app-btn')[${i}].parentElement.querySelector('.open-app-form'); if(f.hidden) return {err:'hidden'}; if(!f) return {err:'no open form'};
      f.scrollIntoView({block:'nearest'}); const b=f.getBoundingClientRect(); const e=9;
      const pts={tl:[b.left+e,b.top+e],tr:[b.right-e,b.top+e],bl:[b.left+e,b.bottom-e],br:[b.right-e,b.bottom-e]};
      const hit={}; for(const k in pts){const el=document.elementFromPoint(...pts[k]); hit[k]= !!el && f.contains(el); if(!hit[k]) hit[k+'_el']= el? (el.tagName+'.'+el.className+'#'+el.id+' in '+(el.closest('section')?.id||'?')):'null';}
      const chain=[]; for(let n=f;n&&n!==document.body;n=n.parentElement){const c=getComputedStyle(n); chain.push((n.id||n.className||n.tagName)+':'+c.position+'/z'+c.zIndex+'/o'+c.overflow);} return {rect:[b.left,b.top,b.right,b.bottom].map(Math.round), vh:innerHeight, hit}; })()`);
    const ok = r && r.hit && ['tl','tr','bl','br'].every(k=>r.hit[k]===true) && r.rect[3] <= r.vh;
    if (!ok) fail++;
    results.push(`${ok ? "PASS" : "FAIL"} ${page} ${w}x${h} canvas#${i} ${JSON.stringify(r)}`);
    const shot = await send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path.join(OUT, `d58-${page.replace(".html","")}-${w}x${h}-canvas${i+1}.png`), Buffer.from(shot.data, "base64"));
  }
}
console.log(results.join("\n")); console.log(fail ? `FAILURES: ${fail}` : "ALL PASS");
chrome.kill(); srv.close(); process.exit(fail ? 1 : 0);
