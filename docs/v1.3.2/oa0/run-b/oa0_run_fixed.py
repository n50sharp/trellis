import json, sys, time, datetime, os
from playwright.sync_api import sync_playwright
OUT = sys.argv[1]; LINES = sys.argv[2:]
BASE = "http://trellis-overlord-ryzen:4443"
os.makedirs(OUT, exist_ok=True)
log = open(os.path.join(OUT, "run.jsonl"), "a", buffering=1)
def rec(kind, **kw):
    log.write(json.dumps({"t": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="milliseconds"), "kind": kind, **kw}, ensure_ascii=False) + "\n")
with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True, args=["--no-sandbox"])
    pg = b.new_page(viewport={"width": 1500, "height": 950})
    def on_req(r):
        if "/api/assist" in r.url and r.method == "POST":
            rec("assist_request", url=r.url, body=r.post_data)
    def on_resp(r):
        if "/api/assist" in r.url and r.request.method == "POST":
            try: rec("assist_response", status=r.status, body=r.text()[:3000])
            except Exception as e: rec("assist_response_err", err=str(e))
    pg.on("request", on_req); pg.on("response", on_resp)
    pg.goto(BASE + "/mission/operate.html", wait_until="domcontentloaded")
    time.sleep(8)
    pg.screenshot(path=os.path.join(OUT, "00-loaded.png"))
    def panel():
        return pg.evaluate("""() => { const q=s=>document.querySelector(s);
          const t=q('.open-app-btn'), f=q('.open-app-form');
          const cs = t ? getComputedStyle(t).display : null;
          return {btn_exists: !!t, btn_display: cs, btn_expanded: t&&t.getAttribute('aria-expanded'),
                  form_exists: !!f, form_hidden: f&&f.hidden, form_display: f&&getComputedStyle(f).display,
                  url_input: !!q('.open-app-url'), real_box: !!q('.open-app-real'), page: location.href};}""")
    def msgs():
        return pg.evaluate("""() => [...document.querySelectorAll('.assist-msg, .assist-message, [class*=assist-msg]')].map(e=>e.className+' | '+(e.innerText||'').slice(0,400)).slice(-6)""")
    seen={'n':0}
    pg.on('response', lambda r: seen.__setitem__('n', seen['n']+1) if ('/api/assist' in r.url and r.request.method=='POST') else None)
    def responded(): return False
    rec("before", panel=panel())
    for i, line in enumerate(LINES, 1):
        rec("send", n=i, text=line, panel_before=panel())
        ta = pg.locator("textarea.assist-input").first
        ta.fill(line); ta.press("Enter")
        t0 = time.time(); last = None
        while time.time() - t0 < 25 and not responded():
            time.sleep(1)
            pn = panel()
            if pn.get("btn_expanded") == "true" or pn.get("form_hidden") is False:
                rec("panel_opened", n=i, after_s=round(time.time()-t0,1), panel=pn); break
        time.sleep(2)
        rec("after", n=i, waited_s=round(time.time()-t0,1), panel=panel(), msgs=msgs())
        pg.screenshot(path=os.path.join(OUT, f"{i:02d}-after.png"))
    b.close()
