# oa0: type four lines into the Overlord Agent Chat on Ryzen in headless Chrome and record what the page did.
# Run: /home/ngom/.hermes/hermes-agent/venv/bin/python3 oa0_drive.py > run.log
import json, sys, time, datetime
from playwright.sync_api import sync_playwright

BASE = "http://trellis-overlord-ryzen:4443/mission/operate.html"
LINES = sys.argv[1:] or ["open app", "Open app", "open an app", "open osiris"]

def now():
    return datetime.datetime.now().astimezone().isoformat(timespec="seconds")

with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome", headless=True, args=["--no-sandbox"])
    ctx = b.new_context(viewport={"width": 1500, "height": 950})
    page = ctx.new_page()
    posts = []
    def on_resp(r):
        if r.request.method == "POST" and "/mission/api/assist" in r.url:
            try:
                body = r.text()
            except Exception as e:
                body = f"<unreadable {e}>"
            posts.append({"url": r.url.replace(BASE.split('/mission')[0], ""), "req": r.request.post_data, "status": r.status, "res": body})
    page.on("response", on_resp)
    print(f"{now()} start {BASE}")
    page.goto(BASE, wait_until="domcontentloaded")
    page.wait_for_selector("textarea.assist-input", timeout=60000)
    page.wait_for_timeout(3000)
    def state():
        return page.evaluate("""() => {
          const f = document.querySelector('.open-app-form');
          const t = document.querySelector('.open-app-btn');
          const vis = (e) => !!e && !e.hidden && !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length);
          const msgs = [...document.querySelectorAll('.assist-msg')].map(m => (m.className.includes('agent') ? 'AGENT: ' : 'OWNER: ') + m.textContent.trim().slice(0, 400));
          return {form_exists: !!f, form_visible: vis(f), toggle_exists: !!t, toggle_visible: vis(t) && getComputedStyle(t).display !== 'none',
                  toggle_expanded: t ? t.getAttribute('aria-expanded') : null, last_msgs: msgs.slice(-3)};
        }""")
    print(f"{now()} initial {json.dumps(state())}")
    for line in LINES:
        n0 = len(posts)
        page.fill("textarea.assist-input", line)
        print(f"{now()} TYPE {line!r}")
        page.click("button.assist-send:not(.assist-stop-btn)")
        t0 = time.time()
        while time.time() - t0 < 180:
            page.wait_for_timeout(1500)
            if len(posts) > n0 and not page.query_selector("button.assist-stop-btn:not([hidden])"):
                break
        page.wait_for_timeout(2500)
        for q in posts[n0:]:
            print(f"{now()} POST {q['url']} req={q['req']} status={q['status']} res={q['res'][:700]}")
        print(f"{now()} after {line!r} {json.dumps(state())}")
        # close any form so each line starts equal
        page.evaluate("() => { const f=document.querySelector('.open-app-form'); if (f && !f.hidden) document.querySelector('.open-app-btn')?.click(); }")
    b.close()
    print(f"{now()} end")
