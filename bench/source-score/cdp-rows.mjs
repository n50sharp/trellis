// R134 SRC-4 (SC9): opens the Kheira skills page in a Chrome that is already running (its remote-debugging address), waits for it to
// draw, and returns the text of each skills row (li.learn-item, mission/static/learn.mjs). Our own tab is closed at the end.
// Reuse: the plain DevTools protocol over the browser's own /json routes and the built-in WebSocket; bench/explore-score/explore-lib.mjs
// wsCdpStream is the product-side client and needs auxiliary/, this bench file needs nothing.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function skillsPageRows(connect, pageUrl, { settleMs = 6000, fetchImpl = fetch, WebSocketImpl = globalThis.WebSocket } = {}) {
  const base = connect.replace(/\/+$/, "");
  const made = await fetchImpl(`${base}/json/new?${encodeURIComponent(pageUrl)}`, { method: "PUT" });
  if (!made.ok) throw new Error(`Chrome would not open a tab (${made.status})`);
  const tab = await made.json();
  try {
    await sleep(settleMs);
    const ws = new WebSocketImpl(tab.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error("could not reach the tab")); });
    const answer = await new Promise((res, rej) => {
      ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id === 1) res(d); };
      ws.onerror = () => rej(new Error("the tab stopped answering"));
      ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: "JSON.stringify([...document.querySelectorAll('li.learn-item')].map(li => li.innerText))", returnByValue: true } }));
      setTimeout(() => rej(new Error("the tab did not answer in 20 s")), 20_000);
    });
    ws.close();
    return JSON.parse(answer.result?.result?.value ?? "[]");
  } finally {
    await fetchImpl(`${base}/json/close/${tab.id}`).catch(() => undefined);
  }
}
