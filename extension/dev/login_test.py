"""Sign-in test against a mock login page. Usage: python dev/login_test.py [chrome]"""
import asyncio, json, os, sys, tempfile, time
from playwright.async_api import async_playwright
HERE = os.path.dirname(os.path.abspath(__file__)); EXT = os.path.dirname(HERE)
CHROME = sys.argv[1] if len(sys.argv) > 1 else "/usr/bin/google-chrome"
OUT = sys.argv[2] if len(sys.argv) > 2 else HERE
LOGIN = open(os.path.join(HERE, "mock_login.html")).read()
HOME = '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><nav><a href="/profile">My Profile</a> <a href="/logout">Logout</a></nav><h1>Home</h1></body></html>'
cfg = {"captcha": False}

async def until(page, js, t=25):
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
            viewport={"width": 1280, "height": 820},
            args=["--headless=new", f"--disable-extensions-except={EXT}", f"--load-extension={EXT}", "--no-sandbox"])
        async def handler(route):
            u = route.request.url
            if "/login" in u:
                body = LOGIN.replace("CAPTCHA_SLOT", '<img src="/captcha.png" alt="captcha" width="120" height="40"><input name="captcha_code">' if cfg["captcha"] else "")
            else:
                body = HOME
            await route.fulfill(status=200, content_type="text/html", body=body)
        await ctx.route("https://eticket.railway.gov.bd/**", handler)
        while not ctx.service_workers: await asyncio.sleep(0.2)
        sw = ctx.service_workers[0]; ext = sw.url.split("/")[2]
        await asyncio.sleep(1)
        for pg in ctx.pages:
            if "welcome" in pg.url: await pg.close()
        site = await ctx.new_page(); await site.goto("https://eticket.railway.gov.bd/login"); await asyncio.sleep(0.6)
        app = await ctx.new_page(); errs = []
        app.on("pageerror", lambda e: errs.append(str(e)))
        await app.goto(f"chrome-extension://{ext}/src/app/app.html")
        await until(app, "document.getElementById('connTitle').textContent.includes('Synced')")
        print("1 banner shows not signed in:", await app.evaluate("!document.getElementById('signinBanner').hidden"))

        # wrong password
        await app.click("#signinBtn")
        await app.fill("#loginUser", "01712345678"); await app.fill("#loginPass", "nope")
        await app.screenshot(path=os.path.join(OUT, "app_signin.png"))
        await app.click("#signinSubmit")
        await until(app, "document.getElementById('signinStatus').className.includes('error')")
        print("2 wrong password:", await app.evaluate("document.getElementById('signinStatus').textContent"),
              "| app pw field cleared:", await app.evaluate("document.getElementById('loginPass').value===''"),
              "| site pw cleared after error:", await site.evaluate("document.getElementById('pw').value===''"))

        # correct password
        await app.fill("#loginPass", "secret"); await app.check("#rememberUser")
        await app.click("#signinSubmit")
        ok = await until(app, "document.getElementById('signinStatus').className.includes('ok')")
        await asyncio.sleep(1.5)
        print("3 correct password:", ok, await app.evaluate("document.getElementById('signinStatus').textContent"), "| site url:", site.url, "| dialog closed:", await app.evaluate("!document.getElementById('signinDialog').open"),
              "| conn:", await app.evaluate("document.getElementById('connText').textContent"),
              "| banner hidden:", await app.evaluate("document.getElementById('signinBanner').hidden"))
        st = await sw.evaluate("chrome.storage.local.get(null)")
        print("4 storage has password anywhere:", "secret" in json.dumps(st), "| remembered user:", st.get("rememberedUser"))

        # already signed in
        await app.click("#signinOpenBtn") if await app.evaluate("!document.getElementById('signinOpenBtn').hidden") else None
        # CAPTCHA case
        cfg["captcha"] = True
        await site.goto("https://eticket.railway.gov.bd/login"); await asyncio.sleep(0.8)
        await until(app, "!document.getElementById('signinBanner').hidden")
        await app.click("#signinBtn")
        print("5 mobile prefilled:", await app.evaluate("document.getElementById('loginUser').value"))
        await app.fill("#loginPass", "secret"); await app.click("#signinSubmit")
        await until(app, "document.getElementById('signinStatus').className.includes('warn')")
        print("5 captcha:", await app.evaluate("document.getElementById('signinStatus').textContent"),
              "| details filled on site:", await site.evaluate("[document.getElementById('mobile').value, document.getElementById('pw').value.length]"),
              "| login not pressed:", await site.evaluate("!window.__got"))
        print("errors:", errs)
        await ctx.close()
asyncio.run(main())
