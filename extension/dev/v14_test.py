"""v1.4 features in the real extension: partial booking, keep retrying, OTP in the app page,
Cancel purchase, saved-passenger list + automatic fill (content-script path), popup controls.
Usage: python dev/v14_test.py [chrome]"""
import asyncio, datetime, json, os, sys, tempfile, time
from playwright.async_api import async_playwright
HERE = os.path.dirname(os.path.abspath(__file__)); EXT = os.path.dirname(HERE)
CHROME = sys.argv[1] if len(sys.argv) > 1 else "/usr/bin/google-chrome"
OUT = sys.argv[2] if len(sys.argv) > 2 else os.path.join(HERE, "out"); os.makedirs(OUT, exist_ok=True)
TPL = open(os.path.join(HERE, "mock_site_v14.html")).read()
DATE = (datetime.datetime.utcnow() + datetime.timedelta(hours=6, days=2))
URL = f"https://eticket.railway.gov.bd/booking/train/search?fromcity=Dhaka&tocity=Chattogram&doj={DATE.strftime('%d-%b-%Y')}&class=SNIGDHA"
BOOK = {"class1": "SNIGDHA", "from": "Dhaka", "to": "Chattogram", "date": DATE.strftime("%Y-%m-%d"), "speed": "max", "maxTries": 1}
cfg = {"avail": 6}
results = []

def check(name, ok, extra=""):
    results.append(ok); print(("PASS " if ok else "FAIL ") + name, extra)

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
            viewport={"width": 1280, "height": 900},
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
        app.on("dialog", lambda d: asyncio.ensure_future(d.accept()))
        await app.goto(f"chrome-extension://{ext}/src/app/app.html")
        await until(app, "document.querySelectorAll('.train').length === 2")
        async def booking(**kw):
            await sw.evaluate(f"chrome.storage.local.set({{booking:{json.dumps({**BOOK, **kw})}}})"); await asyncio.sleep(0.5)
        async def results_page():
            await site.goto(URL); await until(app, "document.querySelectorAll('.train').length === 2", 10)

        # X1 partial booking via Auto-book: 4 asked, best coach has 2
        cfg.update(avail=3, coaches={"CHA": [1, 1, 0, 0, 0, 0, 0, 0], "KA": [1, 0, 0, 0, 0, 0, 0, 0]})
        await booking(seats=4, dryRun=True, allowPartial=True); await results_page()
        await app.click("[data-view=book]"); await app.click("#autoBtn")
        ok = await until(app, "document.getElementById('liveStep').textContent === 'Dry-run complete'", 25)
        last = (await sw.evaluate("chrome.storage.local.get('lastRun')"))["lastRun"]
        check("X1 partial booking keeps 2 of 4", ok and last.get("partial") == "2 of 4", f"seats={last.get('seats')} partial={last.get('partial')}")

        # X5 Stop becomes "Cancel purchase" and releases the held seats
        label = await app.evaluate("document.getElementById('liveStop').textContent")
        await app.click("#liveStop")
        rel = await until(site, "!document.querySelector('.seat-selected')", 8)
        check("X5 Cancel purchase releases held seats", label == "Cancel purchase" and rel, f"label={label}")
        cfg.pop("coaches")

        # X2 keep retrying until seats appear (3rd load has seats)
        cfg.update(avail=6, availAfter=2)
        await booking(seats=1, dryRun=True, allowPartial=False, watchEvery=3); await results_page()
        await site.evaluate("sessionStorage.__loads = 1")
        await app.click("[data-view=book]"); await app.check("#watchToggle")
        w = await until(app, "/Watching for seats/.test(document.getElementById('watchStatus').textContent)", 15)
        await app.screenshot(path=os.path.join(OUT, "v14_watch.png"), full_page=True)
        done = await until(app, "document.getElementById('liveStep').textContent === 'Dry-run complete'", 45)
        unt = await until(app, "!document.getElementById('watchToggle').checked", 8)
        check("X2 keep retrying refreshes until seats appear, then books", w and done and unt, f"watching={w} booked={done} unticked={unt} loads={await site.evaluate('sessionStorage.__loads')}")
        cfg.pop("availAfter")
        await app.click("[data-view=live]"); await app.click("#liveStop"); await asyncio.sleep(0.6)

        # X6 passenger list in the app page: add, switch off, auto-fill switch
        await app.click("[data-view=pax]")
        await app.click("#paxAddBtn"); await app.fill("[data-pax='0:name']", "Rahim Uddin"); await app.fill("[data-pax='0:age']", "34")
        await app.select_option("[data-pax='0:gender']", "Male"); await app.dispatch_event("[data-pax='0:age']", "change")
        await app.click("#paxAddBtn"); await app.fill("[data-pax='1:name']", "Not Me"); await app.dispatch_event("[data-pax='1:name']", "change")
        await asyncio.sleep(0.3)
        await app.click("#paxCards section:nth-child(2) .pax-head .switch")
        await app.check("#paxAuto"); await asyncio.sleep(0.5)
        st = await sw.evaluate("chrome.storage.local.get(['passengerProfiles','paxAutoFill'])")
        uses = [x.get("use") for x in st.get("passengerProfiles", [])]
        check("X6 passenger list saves on/off switches and auto-fill", uses == [True, False] and st.get("paxAutoFill") is True, f"use={uses} auto={st.get('paxAutoFill')}")
        await app.screenshot(path=os.path.join(OUT, "v14_pax.png"), full_page=True)

        # X3 + X4 live booking -> OTP typed in the app page -> purchase page auto-filled by the content script
        await booking(seats=1, dryRun=False); await results_page()
        await app.click("[data-view=book]")
        await app.click(".train:nth-child(1) .cls .btn")
        await until(app, "!document.getElementById('livePrimary').hidden", 15); await app.click("#livePrimary")
        shown = await until(app, "!document.getElementById('otpCard').hidden", 15)
        await app.bring_to_front()
        await app.fill("#otpInput", "9999")
        bad = await until(app, "document.getElementById('otpStatus').textContent.includes('Invalid OTP')", 10)
        await app.fill("#otpInput", "1234")
        okp = await until(site, "document.getElementById('payment').style.display === 'block'", 10)
        check("X3 OTP typed in the app page: wrong code error, right code verified", shown and bad and okp, f"card={shown} error={bad} verified={okp}")
        filled = await until(site, "document.getElementById('p2n').value === 'Rahim Uddin'", 12)
        vals = await site.evaluate("[p1n.value, p2n.value, p2a.value, p2g.value]")
        check("X4 automatic passenger fill (extension, no app click)", filled and vals == ["Account Holder", "Rahim Uddin", "34", "Male"], str(vals))

        # X7 popup: new controls exist and save
        pop = await ctx.new_page(); pop.on("pageerror", lambda e: errs.append("popup:" + str(e)))
        await pop.goto(f"chrome-extension://{ext}/src/popup/popup.html"); await asyncio.sleep(0.8)
        has = await pop.evaluate("!!document.querySelector('[data-key=allowPartial]') && !!document.getElementById('watchToggle') && !!document.getElementById('paxAuto') && !!document.getElementById('paxAddBtn')")
        await pop.evaluate("document.querySelector('[data-key=allowPartial]').click()"); await asyncio.sleep(0.6)
        ap = (await sw.evaluate("chrome.storage.local.get('booking')"))["booking"].get("allowPartial")
        check("X7 popup has the new controls and saves them", has and ap is True, f"controls={has} allowPartial={ap}")

        check("X8 no script errors", not errs, "; ".join(errs)[:500])
        await ctx.close()
    print(f"\n{sum(results)}/{len(results)} passed")

asyncio.run(main())
