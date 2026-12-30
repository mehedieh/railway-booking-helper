"""
Desktop test bench for the Android app's web layer.

Plays the part of MainActivity.kt in Python: two Chromium pages stand in for
the two WebViews (railway site + helper UI), BDRNative is emulated, and the
helper bundle is injected into the railway page exactly as the app does.
The railway site is the extension's mock (dev/mock_site.html).

Usage: python3 dev/harness.py [out_dir]
"""
import asyncio, json, os, sys, time
from playwright.async_api import async_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
ASSETS = os.path.join(ROOT, "app", "src", "main", "assets")
OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, "out")
os.makedirs(OUT, exist_ok=True)
SITE = "https://eticket.railway.gov.bd"
APP = "https://appassets.androidplatform.net"
TPL = open(os.path.join(HERE, "mock_site.html")).read()
LOGIN_TPL = open(os.path.join(HERE, "mock_login_turnstile.html")).read()
SCRIPTS = ["shared/selectors.js", "shared/utils.js", "site/overlay.js", "site/prompts.js", "site/search-form.js",
           "site/passengers.js", "site/flow.js", "site/login.js", "site/otp.js", "site/bridge.js", "site/main.js"]
cfg = {"avail": 6}


def bundle():
    read = lambda p: open(os.path.join(ASSETS, p)).read()
    b = "(function(){\n'use strict';\nif (window.top !== window || window.__bdrBundle) return;\nwindow.__bdrBundle = true;\nvar boot = function(){\n"
    b += read("site/shim.js").replace("__APP_VERSION__", "2.0.0-test")
    for f in SCRIPTS:
        b += "\n;\n" + read(f)
    b += "\n};\nif (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true }); else boot();\n})();"
    return b


FAKE_NATIVE = """
window.BDRNative = { onmessage: null, postMessage(s) { window.__toNative(String(s)); } };
"""


class Native:
    """Python port of MainActivity's message handling."""
    SITE_READ = {"booking"}
    SITE_WRITE = {"lastRun"}

    def __init__(self, site, app):
        self.site, self.app = site, app
        self.store = {}
        self.site_ready = False
        self.route_seq = 0
        self.waiters = {}
        self.resume = None
        self.resume_at = 0
        self.events = []      # (name, data) emitted to app
        self.calls = []       # kinds the app called
        self.alarm = None
        self.awake = False

    async def _post(self, page, obj):
        try:
            await page.evaluate("m => window.BDRNative.onmessage && window.BDRNative.onmessage({ data: m })", json.dumps(obj))
        except Exception:
            pass

    def post(self, page, obj):
        asyncio.get_event_loop().create_task(self._post(page, obj))

    def reply(self, page, mid, data):
        if mid:
            self.post(page, {"kind": "reply", "id": mid, "data": data})

    def emit(self, name, data):
        self.events.append((name, data))
        self.post(self.app, {"kind": "event", "name": name, "data": data})

    def changed(self, changes):
        if not changes:
            return
        self.emit("changed", changes)
        fs = {k: v for k, v in changes.items() if k in self.SITE_READ}
        if fs and self.site_ready:
            self.post(self.site, {"kind": "changed", "data": fs})

    def sset(self, obj):
        ch = {}
        for k, v in obj.items():
            self.store[k] = v
            ch[k] = {"newValue": v}
        return ch

    async def navigate(self, url):
        self.site_ready = False
        self.emit("siteNav", {"url": url})
        try:
            await self.site.goto(url)
        except Exception as e:
            print("nav error", e)

    def on_app(self, raw):
        m = json.loads(raw)
        kind, mid, data = m.get("kind"), m.get("id", 0), m.get("data")
        self.calls.append(kind)
        obj = data if isinstance(data, dict) else {}
        if kind == "hello":
            self.reply(self.app, mid, {"version": "2.0.0-test", "siteReady": self.site_ready, "woke": False,
                                       "status": {"notifications": True, "exactAlarms": False, "sdk": 34}})
            if self.site_ready:
                self.post(self.site, {"kind": "connect"})
        elif kind == "storageGet":
            keys = data if isinstance(data, list) else list(self.store)
            self.reply(self.app, mid, {k: self.store[k] for k in keys if k in self.store})
        elif kind == "storageSet":
            self.changed(self.sset(obj)); self.reply(self.app, mid, True)
        elif kind == "storageRemove":
            ch = {}
            for k in data or []:
                self.store.pop(k, None); ch[k] = {}
            self.changed(ch); self.reply(self.app, mid, True)
        elif kind == "toSite":
            if not self.site_ready:
                return self.reply(self.app, mid, {"ok": False, "note": "The railway page is still loading."})
            self.route_seq += 1
            self.waiters[self.route_seq] = mid
            self.post(self.site, {"kind": "route", "id": self.route_seq, "data": data})
        elif kind == "portPost":
            self.post(self.site, {"kind": "portMsg", "data": data}); self.reply(self.app, mid, self.site_ready)
        elif kind == "navigate":
            url = obj.get("url", "")
            if url.startswith(SITE + "/"):
                asyncio.get_event_loop().create_task(self.navigate(url)); self.reply(self.app, mid, True)
            else:
                self.reply(self.app, mid, False)
        elif kind == "reloadSite":
            self.site_ready = False
            asyncio.get_event_loop().create_task(self.site.reload()); self.reply(self.app, mid, True)
        elif kind == "timeSync":
            self.reply(self.app, mid, {"ntp": {"offsetMs": 120, "rttMs": 30, "uncertaintyMs": 15, "host": "time.google.com"},
                                       "railway": {"offsetMs": 140, "uncertaintyMs": 60, "samples": 10, "rttMs": 90},
                                       "errors": [], "syncedAt": int(time.time() * 1000)})
        elif kind == "setAlarm":
            self.alarm = obj.get("at"); self.reply(self.app, mid, {"exact": False, "at": self.alarm})
        elif kind == "cancelAlarm":
            self.alarm = None; self.reply(self.app, mid, True)
        elif kind in ("showSite", "showApp"):
            self.view = kind; self.reply(self.app, mid, True)
        elif kind == "keepAwake":
            self.awake = bool(obj.get("on")); self.reply(self.app, mid, True)
        else:
            self.reply(self.app, mid, True)

    def on_site(self, raw):
        m = json.loads(raw)
        kind, mid, data = m.get("kind"), m.get("id", 0), m.get("data")
        obj = data if isinstance(data, dict) else {}
        if kind == "hello":
            self.site_ready = True
            self.post(self.site, {"kind": "connect"})
            self.emit("siteHello", {"url": obj.get("url")})
        elif kind == "runtime":
            t = obj.get("type"); now = time.time() * 1000
            if t == "SAVE_RESUME":
                self.resume = {"booking": obj.get("booking"), "attempt": obj.get("attempt", 1), "scheduleId": obj.get("scheduleId")}
                self.resume_at = now; r = {"ok": True}
            elif t == "TAKE_RESUME":
                tok = self.resume if self.resume and now - self.resume_at < 120000 else None
                self.resume = None; r = {"ok": True, "token": tok}
            elif t == "NOTIFY":
                self.emit("attention", {"title": obj.get("title"), "message": obj.get("message"), "at": now}); r = {"ok": True}
            elif t == "SCHEDULE_STARTED":
                self.emit("scheduleStarted", obj); r = {"ok": True}
            elif t == "CANCEL_SCHEDULE":
                self.emit("cancelSchedule", obj); r = {"ok": True}
            else:
                r = {"ok": False}
            self.reply(self.site, mid, r)
        elif kind == "storageGet":
            keys = [k for k in (data if isinstance(data, list) else list(self.SITE_READ)) if k in self.SITE_READ]
            self.reply(self.site, mid, {k: self.store[k] for k in keys if k in self.store})
        elif kind == "storageSet":
            self.changed(self.sset({k: v for k, v in obj.items() if k in self.SITE_WRITE})); self.reply(self.site, mid, True)
        elif kind == "storageRemove":
            self.reply(self.site, mid, False)
        elif kind == "routeReply":
            app_id = self.waiters.pop(mid, None)
            if app_id:
                self.reply(self.app, app_id, data)
        elif kind == "portPost":
            self.emit("port", data)


async def until(page, js, t=20):
    end = time.time() + t
    while time.time() < end:
        try:
            if await page.evaluate(js):
                return True
        except Exception:
            pass
        await asyncio.sleep(0.2)
    return False


async def main():
    results = []
    def check(name, ok, extra=""):
        results.append((name, ok)); print(("PASS " if ok else "FAIL ") + name, extra)

    async with async_playwright() as p:
        browser = await p.chromium.launch(args=["--no-sandbox"])
        ctx = await browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
        errs = []

        async def route_site(route):
            url = route.request.url
            if "/booking/train/search" in url:
                await route.fulfill(status=200, content_type="text/html", body=TPL.replace("window.MOCK_CFG", json.dumps(cfg)))
            elif "/login" in url:
                body = LOGIN_TPL.replace("<script>", f"<script>window.MOCK_AUTOPASS = {json.dumps(bool(cfg.get('autopass')))};", 1)
                await route.fulfill(status=200, content_type="text/html", body=body)
            else:
                await route.fulfill(status=200, content_type="text/html", body="<html><body><h1>Bangladesh Railway</h1><a href='/login'>Login</a></body></html>")

        async def route_app(route):
            path = route.request.url.split(APP + "/assets/", 1)[1].split("?")[0]
            fp = os.path.join(ASSETS, path)
            if not os.path.isfile(fp):
                return await route.fulfill(status=404, body="")
            ctype = {"html": "text/html", "js": "application/javascript", "css": "text/css", "json": "application/json"}[fp.rsplit(".", 1)[1]]
            await route.fulfill(status=200, content_type=ctype, body=open(fp, "rb").read())

        await ctx.route(SITE + "/**", route_site)
        await ctx.route(APP + "/**", route_app)

        site = await ctx.new_page()
        app = await ctx.new_page()
        nat = Native(site, app)
        for pg, name, handler in ((site, "site", nat.on_site), (app, "app", nat.on_app)):
            await pg.expose_function("__toNative", handler)
            await pg.add_init_script(FAKE_NATIVE)
            pg.on("pageerror", lambda e, n=name: errs.append(f"{n}: {e}"))
            pg.on("console", lambda m, n=name: errs.append(f"{n} console: {m.text}") if m.type == "error" else None)
        await site.add_init_script(bundle())

        await site.goto(SITE + "/")
        await app.goto(APP + "/assets/ui/index.html")
        ok = await until(app, "document.getElementById('connTitle').textContent.includes('connected')", 10)
        check("A helper attaches to the railway page by itself", ok, await app.evaluate("document.getElementById('connText').textContent"))
        await app.screenshot(path=os.path.join(OUT, "01_home.png"))

        # B. search from Home
        await app.fill("#from", "Dhak")
        await asyncio.sleep(0.3)
        sugg = await app.evaluate("[...document.querySelectorAll('#fromList .opt span')].map(s=>s.textContent).slice(0,3)")
        await app.screenshot(path=os.path.join(OUT, "02_suggest.png"))
        await app.click("#fromList .opt")
        await app.fill("#to", "Chattogram"); await app.keyboard.press("Enter")
        await app.select_option("#class1", "SNIGDHA")
        await app.click("#dateChips .chip[data-days='1']")
        await app.click("[data-step='1']")
        await asyncio.sleep(0.5)
        await app.click("#searchBtn")
        ok = await until(app, "document.querySelectorAll('#trainList .ticket').length === 2")
        check("B search shows live train list", ok, f"suggestions={sugg} url={site.url.split('?')[1] if '?' in site.url else site.url}")
        await asyncio.sleep(0.4)
        await app.screenshot(path=os.path.join(OUT, "03_trains.png"))
        await app.screenshot(path=os.path.join(OUT, "03b_trains_full.png"), full_page=True)

        # C. dry-run book on the second train
        await app.click("#trainList .ticket:nth-child(2) .cls .btn")
        ok = await until(app, "document.getElementById('liveStep').textContent === 'Dry-run complete'")
        last = nat.store.get("lastRun") or {}
        check("C one-tap practice booking selects seats", ok, f"train={last.get('train')} seats={last.get('seats')}")
        await app.screenshot(path=os.path.join(OUT, "04_live_dry.png"), full_page=True)
        # M1. Cancel purchase while seats are held (practice run finished): seats are released
        app.on("dialog", lambda d: asyncio.ensure_future(d.accept()))
        label = await app.evaluate("document.getElementById('liveStop').textContent")
        enabled = await app.evaluate("!document.getElementById('liveStop').disabled")
        await app.click("#liveStop")
        released = await until(site, "!document.querySelector('app-seat-layout') && !document.querySelector('.seat-selected')", 8)
        await until(app, "document.getElementById('liveStep').textContent === 'Purchase cancelled'", 5)
        step = await app.evaluate("document.getElementById('liveStep').textContent")
        check("M1 Cancel purchase releases held seats", enabled and label == "Cancel purchase" and released and step == "Purchase cancelled", f"label={label} enabled={enabled} released={released} step={step}")
        await site.reload(); await asyncio.sleep(0.5)

        await app.click("#tabbar [data-go=home]"); await asyncio.sleep(0.3)
        await app.screenshot(path=os.path.join(OUT, "05_home_lastrun.png"), full_page=True)

        # D. live booking, confirm from app, OTP hand-over
        await app.click("label[for=dryRun]")
        await asyncio.sleep(0.5)
        dry = (nat.store.get("booking") or {}).get("dryRun")
        await site.reload(); await asyncio.sleep(0.4)
        await app.click("#tabbar [data-go=trains]")
        await until(app, "document.querySelectorAll('#trainList .ticket').length === 2")
        await app.click("#trainList .ticket:nth-child(1) .cls .btn")
        ok1 = await until(app, "!document.getElementById('livePrimary').hidden && document.getElementById('livePrimary').textContent.includes('Confirm')")
        await app.screenshot(path=os.path.join(OUT, "06_live_confirm.png"), full_page=True)
        await app.click("#livePrimary")
        ok2 = await until(app, "!document.getElementById('otpCard').hidden")
        otp_attr = await site.evaluate("document.querySelector('.rec-otp').getAttribute('autocomplete')")
        check("D live: confirm, then OTP card in the app", ok1 and ok2 and dry is False,
              f"dryRun={dry} otp untouched={await site.evaluate('document.querySelector(\".rec-otp\").value===\"\"')} autocomplete={otp_attr} showSite={'showSite' in nat.calls}")
        await app.screenshot(path=os.path.join(OUT, "07_live_otp.png"), full_page=True)

        # L. OTP typed in the app: wrong code -> site's error; right code -> verified, then the site for payment
        focused = await until(app, "document.activeElement && document.activeElement.id === 'otpInput'", 5)
        maxlen = await app.evaluate("document.getElementById('otpInput').maxLength")
        await app.fill("#otpInput", "9999")
        bad = await until(app, "document.getElementById('otpStatus').textContent.includes('Invalid OTP')", 10)
        still_open = await site.evaluate("getComputedStyle(document.getElementById('confirm-booking-otp-verification')).display !== 'none'")
        nat.view = None
        await app.fill("#otpInput", "1234")
        good = await until(site, "document.getElementById('payment').style.display === 'block'", 10)
        to_site = await until(app, "document.getElementById('otpStatus').textContent.includes('accepted')", 5)
        await asyncio.sleep(1.2)
        tried = await site.evaluate("window.__otpTried")
        check("L OTP from the app: error shown, then verified and handed to the site for payment",
              focused and maxlen == 4 and bad and still_open and good and to_site and nat.view == "showSite",
              f"focused={focused} maxlen={maxlen} wrong-code-error={bad} accepted={good} view={nat.view} tried={tried}")
        await app.screenshot(path=os.path.join(OUT, "07b_otp_accepted.png"), full_page=True)
        # M2. after the OTP ("Handed over") Stop is still usable — the bug from the phone screenshot
        handed = await until(app, "document.getElementById('liveStep').textContent === 'Handed over'", 6)
        en2 = await app.evaluate("!document.getElementById('liveStop').disabled")
        check("M2 Stop stays available after the OTP hand-over", handed and en2, f"step handed-over={handed} enabled={en2}")
        await site.screenshot(path=os.path.join(OUT, "08_site_overlay.png"))

        # E. scheduled auto-book: arms the page, starts on time, survives the reload-at-start
        await site.evaluate("document.getElementById('closeOtp').click()")
        await site.goto(site.url); await asyncio.sleep(0.5)
        await until(app, "document.querySelectorAll('#trainList .ticket').length === 2")
        nat.store["booking"] = {**nat.store["booking"], "dryRun": True, "speed": "max"}
        nat.changed({"booking": {"newValue": nat.store["booking"]}})
        await asyncio.sleep(0.3)
        await app.click("#tabbar [data-go=home]")
        target = await app.evaluate("""() => { const U = window.BDR.U; const t = Date.now() + 140 + 12000;
            const d = new Date(t + U.DHAKA_OFFSET_MS); const p = n => String(n).padStart(2,'0');
            return `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`; }""")
        await app.fill("#startTime", target); await app.click("#from"); await asyncio.sleep(0.4)
        await app.click("#scheduleBtn")
        ok1 = await until(app, "!document.getElementById('scheduleBanner').hidden", 5)
        await app.screenshot(path=os.path.join(OUT, "09_scheduled.png"), full_page=True)
        ok2 = await until(app, "document.getElementById('liveStep').textContent === 'Scheduled'", 15)
        started = await until(app, "document.getElementById('liveStep').textContent === 'Dry-run complete'", 30)
        sched_started = any(n == "scheduleStarted" for n, _ in nat.events)
        if not started:
            print("   E debug: step=", await app.evaluate("document.getElementById('liveStep').textContent"),
                  "| site log tail=", await site.evaluate("(window.BDR && BDR.Overlay.getState().log.slice(-6).map(l=>l.text)) || null"),
                  "| site url=", site.url)
        check("E scheduled start: armed, fired, ran after reload", ok1 and ok2 and started and sched_started,
              f"banner={ok1} armed={ok2} done={started} started-event={sched_started} awake-while-armed={nat.awake}")

        # F. passengers fill
        await app.click("#tabbar [data-go=pax]")
        await app.click("#paxAddBtn")
        await app.fill("[data-pax='0:name']", "Test Passenger"); await app.fill("[data-pax='0:age']", "30")
        await app.dispatch_event("[data-pax='0:age']", "change"); await asyncio.sleep(0.3)
        saved = nat.store.get("passengerProfiles")
        check("F passenger profile saved in app storage only", bool(saved) and saved[0]["name"] == "Test Passenger",
              f"site can read it: {await site.evaluate('chrome === undefined') if False else 'n/a'}")
        await app.screenshot(path=os.path.join(OUT, "10_pax.png"), full_page=True)

        # G. the railway page cannot read passenger data or write settings
        leaked = await site.evaluate("""() => new Promise(res => {
            const N = window.BDRNative; const prev = N.onmessage; const id = 99999;
            N.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id === id) { N.onmessage = prev; res(m.data); } else prev && prev(ev); };
            N.postMessage(JSON.stringify({ kind: 'storageGet', id, data: ['passengerProfiles', 'booking', 'rememberedUser'] }));
        })""")
        check("G page-side access limited to trip settings", "passengerProfiles" not in (leaked or {}) and "booking" in (leaked or {}), str(list((leaked or {}).keys())))

        await app.click("#tabbar [data-go=settings]"); await asyncio.sleep(0.3)
        await app.screenshot(path=os.path.join(OUT, "11_settings.png"), full_page=True)
        await app.click("#tabbar [data-go=home]"); await app.click("#signinBtn"); await asyncio.sleep(0.3)
        await app.screenshot(path=os.path.join(OUT, "12_signin.png"))

        # I. sign-in with Cloudflare's "Verify you are human": user ticks it, helper presses LOGIN
        await app.click("#signinCancel")
        async def sign_in(user, pw):
            await app.click("#signinBtn"); await asyncio.sleep(0.3)
            await app.fill("#loginUser", user); await app.fill("#loginPass", pw)
            await app.click("#signinSubmit")
        await sign_in("01712345678", "secret")
        waiting = await until(app, "document.getElementById('signinSheet').hidden", 15)
        shown_site = getattr(nat, "view", None) == "showSite"
        pressed_early = await site.evaluate("!!window.__got")
        await site.screenshot(path=os.path.join(OUT, "13_turnstile_wait.png"))
        await site.frame_locator("iframe").locator("#c").check()
        ok = await until(site, "location.search.includes('welcome') || location.pathname.startsWith('/booking/train/search')", 10)
        back = await until(app, "document.getElementById('toast').textContent.includes('Signed in')", 8)
        got = await site.evaluate("window.__got || null") if not ok else "navigated"
        check("I sign-in: you tick the human check, helper presses LOGIN, back to app (and to the search)", waiting and shown_site and not pressed_early and ok and back and nat.view == "showApp",
              f"sheet closed={waiting} site shown={shown_site} pressed-before-tick={pressed_early} signed-in={ok} toast={back} view={nat.view}")

        # J. wrong password after the tick: sheet reopens with the site's error
        await sign_in("01712345678", "wrong")
        await until(app, "document.getElementById('signinSheet').hidden", 15)
        await site.frame_locator("iframe").locator("#c").check()
        ok = await until(app, "!document.getElementById('signinSheet').hidden && document.getElementById('signinStatus').textContent.includes('Invalid')", 12)
        check("J wrong password: error shown in the app", ok, await app.evaluate("document.getElementById('signinStatus').textContent"))
        await app.screenshot(path=os.path.join(OUT, "14_signin_error.png"))
        await app.click("#signinCancel")

        # K. Cloudflare passes by itself: no tick needed, no switch to the site
        cfg["autopass"] = True
        nat.view = None
        await sign_in("01712345678", "secret")
        ok = await until(app, "document.getElementById('toast').textContent.includes('Signed in')", 15)
        check("K auto-passed check signs in without showing the site", ok and nat.view in (None, "showApp"), f"view={nat.view}")
        cfg.pop("autopass")

        # helper: set booking fields straight into the app's storage
        async def set_booking(**kw):
            nat.store["booking"] = {**nat.store["booking"], **kw}
            nat.changed({"booking": {"newValue": nat.store["booking"]}})
            await asyncio.sleep(0.4)
        async def open_results():
            await site.goto(SITE + "/booking/train/search?fromcity=Dhaka&tocity=Chattogram&doj=12-Dec-2026&class=SNIGDHA")
            await until(app, "document.querySelectorAll('#trainList .ticket').length === 2", 10)

        # N. partial booking: 4 seats asked, best coach has 2
        cfg.update(avail=3, coaches={"CHA": [1, 1, 0, 0, 0, 0, 0, 0], "KA": [1, 0, 0, 0, 0, 0, 0, 0]})
        await set_booking(seats=4, dryRun=True, allowPartial=False, train1="", class1="SNIGDHA", speed="max")
        await open_results()
        await app.click("#tabbar [data-go=trains]")
        await app.click("#autoBtn")
        off_ok = await until(app, "/no bookable seats yet — retrying/.test(document.getElementById('liveLog').textContent)", 20)
        await app.click("#liveStop"); await asyncio.sleep(0.8)
        await set_booking(allowPartial=True)
        await open_results()
        await app.click("#tabbar [data-go=trains]")
        await app.click("#autoBtn")
        on_ok = await until(app, "document.getElementById('liveStep').textContent === 'Dry-run complete'", 25)
        last = nat.store.get("lastRun") or {}
        check("N partial booking: off keeps retrying, on keeps the 2 of 4 seats", off_ok and on_ok and last.get("partial") == "2 of 4",
              f"off-gave-up={off_ok} on-done={on_ok} seats={last.get('seats')} partial={last.get('partial')}")
        cfg.pop("coaches"); await app.evaluate("document.getElementById('liveStop').click()")
        await asyncio.sleep(0.6)

        # O. Auto-book retries by itself until seats appear (seats show on the 3rd load)
        cfg.update(avail=6, availAfter=2)
        await set_booking(seats=1, allowPartial=False, watchEvery=3)
        await open_results()
        await site.evaluate("sessionStorage.__loads = 1")
        await app.click("#tabbar [data-go=trains]")
        no_tick = await app.evaluate("!document.getElementById('watchToggle') && !document.getElementById('watchCard')")
        await app.click("#autoBtn")
        waiting = await until(app, "/^Waiting for seats/.test(document.getElementById('liveStep').textContent)", 15)
        await app.screenshot(path=os.path.join(OUT, "15_waiting.png"), full_page=True)
        found = await until(app, "document.getElementById('liveStep').textContent === 'Dry-run complete'", 40)
        loads = await site.evaluate("sessionStorage.__loads")
        check("O retrying is automatic: no tick, waits, refreshes until seats appear, then books", no_tick and waiting and found,
              f"tick-gone={no_tick} waited={waiting} booked={found} page-loads={loads}")
        cfg.pop("availAfter")
        await app.evaluate("document.getElementById('liveStop').click()"); await asyncio.sleep(0.6)

        # P. passenger auto-fill: switched-on passenger goes into the empty block only
        nat.store["passengerProfiles"] = [{"name": "Rahim Uddin", "age": "34", "gender": "Male", "use": True},
                                          {"name": "Not Me", "age": "50", "use": False}]
        await app.click("#tabbar [data-go=pax]")
        await app.evaluate("location.reload()"); await asyncio.sleep(1.5)
        await until(app, "document.getElementById('connTitle').textContent.includes('connected')", 10)
        await app.click("#tabbar [data-go=pax]")
        await app.check("#paxAuto"); await asyncio.sleep(0.4)
        await app.screenshot(path=os.path.join(OUT, "16_pax_list.png"), full_page=True)
        await set_booking(dryRun=False, seats=1)
        await open_results()
        await app.click("#tabbar [data-go=trains]")
        await app.click("#trainList .ticket:nth-child(1) .cls .btn")
        await until(app, "!document.getElementById('livePrimary').hidden", 15)
        await app.click("#livePrimary")
        await until(app, "!document.getElementById('otpCard').hidden", 15)
        await app.fill("#otpInput", "1234")
        filled = await until(site, "document.getElementById('p2n').value === 'Rahim Uddin'", 12)
        vals = await site.evaluate("[p1n.value, p1a.value, p2n.value, p2a.value, p2g.value]")
        check("P auto-fill puts switched-on passengers into empty blocks only", filled and vals == ["Account Holder", "", "Rahim Uddin", "34", "Male"], str(vals))

        real_errs = [e for e in errs if "favicon" not in e]
        check("H no script errors", not real_errs, "; ".join(real_errs)[:600])
        await browser.close()
    print(f"\n{sum(1 for _, o in results if o)}/{len(results)} passed")

asyncio.run(main())
