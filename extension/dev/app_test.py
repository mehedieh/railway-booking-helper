"""App-page test against the mock railway site. Usage: python dev/app_test.py [chrome]"""
import asyncio, datetime, json, os, sys, tempfile, time
from playwright.async_api import async_playwright
HERE = os.path.dirname(os.path.abspath(__file__)); EXT = os.path.dirname(HERE)
CHROME = sys.argv[1] if len(sys.argv) > 1 else "/usr/bin/google-chrome"
OUT = sys.argv[2] if len(sys.argv) > 2 else HERE
TPL = open(os.path.join(HERE, "mock_site.html")).read()
URL = "https://eticket.railway.gov.bd/booking/train/search?fromcity=Dhaka&tocity=Chattogram&doj=05-Dec-2026&class=SNIGDHA"
cfg = {"avail": 6}

async def until(page, js, t=20):
    end = time.time() + t
    while time.time() < end:
        try:
            if await page.evaluate(js): return True
        except Exception: pass
        await asyncio.sleep(0.2)
    return False

async def main():
    async with async_playwright() as p:
        ctx = await p.chromium.launch_persistent_context(tempfile.mkdtemp(), executable_path=CHROME, headless=True,
            viewport={"width": 1280, "height": 860},
            args=["--headless=new", f"--disable-extensions-except={EXT}", f"--load-extension={EXT}", "--no-sandbox"])
        async def handler(route):
            if "/booking/train/search" in route.request.url:
                await route.fulfill(status=200, content_type="text/html", body=TPL.replace("window.MOCK_CFG", json.dumps(cfg)))
            else:
                await route.fulfill(status=200, content_type="text/html", body="<html><body><a>Login</a></body></html>")
        await ctx.route("https://eticket.railway.gov.bd/**", handler)
        while not ctx.service_workers: await asyncio.sleep(0.2)
        sw = ctx.service_workers[0]; ext = sw.url.split("/")[2]
        await asyncio.sleep(1)
        for pg in ctx.pages:
            if "welcome" in pg.url: await pg.close()
        errs = []
        site = await ctx.new_page(); site.on("pageerror", lambda e: errs.append("site:" + str(e)))
        await site.goto(URL); await asyncio.sleep(0.6)
        app = await ctx.new_page(); app.on("pageerror", lambda e: errs.append("app:" + str(e)))
        app.on("console", lambda m: errs.append("app console:" + m.text) if m.type == "error" else None)
        await app.goto(f"chrome-extension://{ext}/src/app/app.html")
        ok = await until(app, "document.querySelectorAll('.train').length === 2")
        print("A synced train list:", ok, await app.evaluate("document.getElementById('connTitle').textContent"),
              "|", await app.evaluate("[...document.querySelectorAll('.cls')].map(c=>c.innerText.replace(/\\n/g,' / ')).join(' || ')"))
        await app.screenshot(path=os.path.join(OUT, "app_book.png"), full_page=True)

        # B. one-click dry-run book on the second train
        await sw.evaluate("chrome.storage.local.set({booking:{class1:'SNIGDHA',seats:2,dryRun:true,from:'Dhaka',to:'Chattogram',date:'2026-12-05',speed:'max'}})")
        await asyncio.sleep(0.5)
        await app.click(".train:nth-child(2) .cls .btn")
        ok = await until(app, "document.getElementById('liveStep').textContent === 'Dry-run complete'")
        print("B dry-run via app:", ok, "| train:", (await sw.evaluate("chrome.storage.local.get('lastRun')"))["lastRun"].get("train"),
              "| primary:", await app.evaluate("document.getElementById('livePrimary').hidden ? null : document.getElementById('livePrimary').textContent"),
              "| windows:", len(await sw.evaluate("chrome.windows.getAll()")))
        await app.screenshot(path=os.path.join(OUT, "app_live_dry.png"), full_page=True)

        # C. live booking, confirm from the app, OTP card appears
        await site.reload(); await asyncio.sleep(0.5)
        await until(app, "document.querySelectorAll('.train').length === 2")
        await sw.evaluate("chrome.storage.local.set({booking:{class1:'SNIGDHA',seats:2,dryRun:false,from:'Dhaka',to:'Chattogram',date:'2026-12-05',speed:'max'}})")
        await asyncio.sleep(0.4)
        await app.click("[data-view=book]")
        await app.click(".train:nth-child(1) .cls .btn")
        ok1 = await until(app, "!document.getElementById('livePrimary').hidden && document.getElementById('livePrimary').textContent.includes('Confirm')")
        await app.click("#livePrimary")
        ok2 = await until(app, "!document.getElementById('otpCard').hidden")
        print("C live: confirm offered:", ok1, "| OTP card:", ok2, "| otp untouched:", await site.evaluate("document.querySelector('.rec-otp').value===''"))
        await app.screenshot(path=os.path.join(OUT, "app_live_otp.png"), full_page=True)
        await app.click("#goOtpBtn"); await asyncio.sleep(0.5)
        print("C go-to-OTP focused input:", await site.evaluate("document.activeElement && document.activeElement.className"))

        # D. non-standard service-charge prompt, auto-accept ON
        cfg.update(weirdPrompt=True)
        await site.goto(URL); await asyncio.sleep(0.6)
        await until(app, "document.querySelectorAll('.train').length === 2")
        await sw.evaluate("chrome.storage.local.set({booking:{class1:'SNIGDHA',seats:2,dryRun:true,autoAcceptSurcharge:true,from:'Dhaka',to:'Chattogram',date:'2026-12-05',speed:'max'}})")
        await asyncio.sleep(0.4)
        await app.click("[data-view=book]"); await app.click(".train:nth-child(1) .cls .btn")
        ok = await until(app, "document.getElementById('liveStep').textContent === 'Dry-run complete'", 25)
        print("D weird prompt auto-accepted:", await site.evaluate("!!window.__weirdAccepted"), "| run finished:", ok,
              "| surcharge:", (await sw.evaluate("chrome.storage.local.get('lastRun')"))["lastRun"].get("surcharge"))
        # D2. manual seat click with prompt + setting on: watcher accepts without any run
        await site.goto(URL); await asyncio.sleep(0.8)
        await site.evaluate("document.querySelector('.book-now-btn').click()")
        ok = await until(site, "!!window.__weirdAccepted", 5)
        print("D2 watcher accepts outside a run:", ok)
        cfg.pop("weirdPrompt")

        # F. side-by-side button moves the railway tab into its own window
        await app.click("#dockBtn"); await asyncio.sleep(1)
        wins = await sw.evaluate("chrome.windows.getAll({populate:true}).then(ws=>ws.map(w=>w.tabs.map(t=>(t.url||'other').slice(0,40))))")
        print("F side-by-side windows:", wins)

        # E. search from the app navigates the railway tab
        await app.click("[data-view=book]")
        await app.fill("#from", "Dhaka"); await app.fill("#to", "Sylhet")
        await app.fill("#date", (datetime.datetime.utcnow() + datetime.timedelta(hours=6, days=2)).strftime("%Y-%m-%d")); await app.select_option("#class1", "S_CHAIR")
        await app.click(".search-btn")
        ok = await until(app, "document.getElementById('resultsTitle').textContent.includes('Sylhet') && document.querySelectorAll('.train').length===2")
        print("E search from app:", ok, "|", await app.evaluate("document.getElementById('resultsMeta').textContent"))

        await app.click("[data-view=settings]"); await asyncio.sleep(0.3)
        await app.screenshot(path=os.path.join(OUT, "app_settings.png"), full_page=True)
        await app.click("[data-view=pax]"); await asyncio.sleep(0.3)
        await app.screenshot(path=os.path.join(OUT, "app_pax.png"))
        print("errors:", errs)
        await ctx.close()
asyncio.run(main())
