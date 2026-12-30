"""End-to-end test against a mock railway page.
Usage: pip install playwright && python dev/e2e.py [path-to-chrome]
"""
import asyncio, json, os, sys, tempfile, time
from playwright.async_api import async_playwright
HERE = os.path.dirname(os.path.abspath(__file__))
EXT = os.path.dirname(HERE)
CHROME = sys.argv[1] if len(sys.argv) > 1 else "/usr/bin/google-chrome"
URL = "https://eticket.railway.gov.bd/booking/train/search?fromcity=Dhaka&tocity=Chattogram&doj=27-Nov-2026&class=SNIGDHA"
TPL = open(os.path.join(HERE, "mock_site.html")).read()
state = {"loads": 0, "cfg": {}}

async def overlay_log(page):
    return await page.evaluate("""() => { const h=document.getElementById('bdrail-helper-overlay'); if(!h||!h.shadowRoot) return null;
      const r=h.shadowRoot; return {step:r.getElementById('step').textContent, log:[...r.getElementById('log').children].map(d=>d.textContent)}; }""")

async def wait_for(page, js, timeout=20):
    end = time.time()+timeout
    while time.time() < end:
        try:
            if await page.evaluate(js): return True
        except Exception:
            pass  # page is reloading
        await asyncio.sleep(0.2)
    return False

async def main():
    async with async_playwright() as p:
        ctx = await p.chromium.launch_persistent_context(tempfile.mkdtemp(), executable_path=CHROME,
            headless=True, args=["--headless=new", f"--disable-extensions-except={EXT}", f"--load-extension={EXT}", "--no-sandbox"])
        async def handler(route):
            if "/booking/train/search" in route.request.url:
                state["loads"] += 1
                cfg = dict(state["cfg"]); 
                if cfg.get("availAfterLoad") and state["loads"] >= cfg["availAfterLoad"]: cfg["avail"] = 6
                html = TPL.replace("window.MOCK_CFG", json.dumps(cfg))
                await route.fulfill(status=200, content_type="text/html", body=html, headers={"Date": time.strftime("%a, %d %b %Y %H:%M:%S GMT", time.gmtime())})
            else:
                await route.fulfill(status=200, body="", headers={"Date": time.strftime("%a, %d %b %Y %H:%M:%S GMT", time.gmtime())})
        await ctx.route("https://eticket.railway.gov.bd/**", handler)
        await ctx.route("https://worldtimeapi.org/**", lambda r: r.abort())
        while not ctx.service_workers: await asyncio.sleep(0.2)
        sw = ctx.service_workers[0]; ext = sw.url.split("/")[2]
        for pg in ctx.pages:
            if "welcome" in pg.url: print("welcome page opened"); await pg.close()
        ctl = await ctx.new_page(); await ctl.goto(f"chrome-extension://{ext}/src/popup/popup.html")
        base = {"class1":"SNIGDHA","seats":2,"coaches":"KA","dryRun":True,"from":"Dhaka","to":"Chattogram","date":"2026-11-27","watchEvery":3,"speed":"max"}

        async def fresh(cfg):
            state.update(loads=0, cfg=cfg)
            pg = await ctx.new_page(); errs=[]
            pg.on("pageerror", lambda e: errs.append(str(e)))
            pg.on("console", lambda m: errs.append(m.text) if m.type=="error" else None)
            await pg.goto(URL); await asyncio.sleep(0.8)
            tid = await ctl.evaluate("async () => (await chrome.tabs.query({url:'https://eticket.railway.gov.bd/*'})).slice(-1)[0].id")
            return pg, tid, errs
        async def send(tid, msg): return await ctl.evaluate("([t,m]) => chrome.tabs.sendMessage(t,m)", [tid, msg])

        # ---- 1. Dry run, coach preference KA, 2 seats together
        pg, tid, errs = await fresh({"avail": 6})
        print("1 start:", await send(tid, {"type":"START_RUN","booking":base}))
        ok = await wait_for(pg, "document.querySelectorAll('app-seat-layout .seat-selected').length===2 && !!document.getElementById('bdrail-helper-overlay')")
        await asyncio.sleep(0.5)
        sel = await pg.evaluate("[...document.querySelectorAll('.seat-selected')].map(b=>b.title)")
        lr = (await sw.evaluate("chrome.storage.local.get('lastRun')")).get("lastRun", {})
        ov = await overlay_log(pg)
        print("1 dry-run:", ok, sel, "continued:", await pg.evaluate("window.__continued||0"), "lastRun:", lr.get("stage"), lr.get("coach"), "| step:", ov["step"], "| errs", errs)
        await pg.close()

        # ---- 2. Live + surcharge dialog pause + user presses Confirm in overlay
        pg, tid, errs = await fresh({"avail": 6, "surcharge": True})
        print("2 start:", await send(tid, {"type":"START_RUN","booking":{**base,"dryRun":False,"coaches":""}}))
        await asyncio.sleep(2.5)
        ov = await overlay_log(pg); print("2 paused at:", ov["step"], "| selected so far:", await pg.evaluate("document.querySelectorAll('.seat-selected').length"))
        await pg.click("#dlgOk")
        ok = await wait_for(pg, "(()=>{const r=document.getElementById('bdrail-helper-overlay').shadowRoot; return r.getElementById('primary').style.display==='block'})()")
        ov = await overlay_log(pg); print("2 after dialog:", ok, ov["step"], "continued before confirm:", await pg.evaluate("window.__continued||0"))
        await pg.evaluate("document.getElementById('bdrail-helper-overlay').shadowRoot.getElementById('primary').click()")
        ok = await wait_for(pg, "document.getElementById('confirm-booking-otp-verification').style.display==='block'")
        await asyncio.sleep(1.5)
        ov = await overlay_log(pg); lr = (await sw.evaluate("chrome.storage.local.get('lastRun')"))["lastRun"]
        print("2 otp:", ok, ov["step"], "lastRun:", lr["stage"], lr["seats"], "| otp value untouched:", await pg.evaluate("document.querySelector('.rec-otp').value===''"))
        await pg.click("#closeOtp"); await asyncio.sleep(1.5)
        print("2 handover:", (await overlay_log(pg))["step"], (await sw.evaluate("chrome.storage.local.get('lastRun')"))["lastRun"]["stage"], "| errs", errs)
        await pg.close()

        # ---- 2b. Auto-accept ON: the prompt is accepted and the run does not stop
        pg, tid, errs = await fresh({"avail": 6, "surcharge": True})
        await send(tid, {"type":"START_RUN","booking":{**base,"dryRun":True,"autoAcceptSurcharge":True}})
        ok = await wait_for(pg, "document.querySelectorAll('.seat-selected').length===2", 20)
        ov = await overlay_log(pg); lr = (await sw.evaluate("chrome.storage.local.get('lastRun')"))["lastRun"]
        print("2b auto-accept:", ok, "dialog gone:", await pg.evaluate("!document.querySelector('#dlg .modal')"), "| step:", ov["step"], "| surcharge:", lr.get("surcharge"), "|", [l for l in ov["log"] if "service-charge" in l], errs)
        await pg.close()

        # ---- 3a. Every run retries by itself (no switch, no limit) until Stop
        pg, tid, errs = await fresh({"avail": 0})
        await send(tid, {"type":"START_RUN","booking":base})
        await asyncio.sleep(8)
        ping = await send(tid, {'type':'PING'})
        ov = await overlay_log(pg)
        print(f"3a auto-retry: loads={state['loads']} still running={ping and ping['running']} waiting={ping and ping.get('watching')} step={ov['step']}")
        await send(tid, {"type":"STOP_RUN"}); await asyncio.sleep(0.5)
        await pg.close()

        # ---- 3. Keep retrying until seats appear: seats only on 3rd load
        pg, tid, errs = await fresh({"avail": 0, "availAfterLoad": 3})
        t0 = time.time()
        print("3 start:", await send(tid, {"type":"START_RUN","booking":base}))
        ok = await wait_for(pg, "document.querySelectorAll('.seat-selected').length===2", 40)
        ov = await overlay_log(pg)
        print(f"3 refresh-retry: ok={ok} loads={state['loads']} t={time.time()-t0:.1f}s step={ov and ov['step']} log={ov and ov['log'][:2]} errs={errs}")
        await pg.close()

        # ---- 4. Scheduled start 6 s ahead (reload at start)
        pg, tid, errs = await fresh({"avail": 6})
        start_at = int(time.time()*1000) + 6000
        r = await ctl.evaluate("([b,t,s]) => chrome.runtime.sendMessage({type:'REGISTER_SCHEDULE', booking:b, tabId:t, startAt:s, targetDhakaMs:s, offsetMs:0})", [base, tid, start_at])
        print("4 register:", r.get("ok"))
        await asyncio.sleep(1.5)
        print("4 armed:", (await overlay_log(pg))["step"], "badge:", await sw.evaluate("chrome.action.getBadgeText({})"))
        ok = await wait_for(pg, "document.querySelectorAll('.seat-selected').length===2", 25)
        sch = (await sw.evaluate("chrome.storage.local.get('schedule')")).get("schedule", {})
        print(f"4 scheduled run: ok={ok} loads={state['loads']} schedule_state={sch.get('state')} started_late_ms={sch.get('startedAt',0)-start_at} errs={errs}")
        await pg.close()

        # ---- 4b. Scheduled start with no seats at the start second: keeps retrying until they appear
        pg, tid, errs = await fresh({"avail": 0, "availAfterLoad": 4})
        start_at = int(time.time()*1000) + 5000
        await ctl.evaluate("([b,t,s]) => chrome.runtime.sendMessage({type:'REGISTER_SCHEDULE', booking:b, tabId:t, startAt:s, targetDhakaMs:s, offsetMs:0})", [base, tid, start_at])
        ok = await wait_for(pg, "document.querySelectorAll('.seat-selected').length===2", 40)
        print(f"4b scheduled keeps retrying: ok={ok} loads={state['loads']} errs={errs}")
        await pg.close()

        # ---- 5. Schedule then cancel via STOP
        pg, tid, errs = await fresh({"avail": 6})
        start_at = int(time.time()*1000) + 8000
        await ctl.evaluate("([b,t,s]) => chrome.runtime.sendMessage({type:'REGISTER_SCHEDULE', booking:b, tabId:t, startAt:s, targetDhakaMs:s, offsetMs:0})", [base, tid, start_at])
        await asyncio.sleep(1.5)
        await ctl.evaluate("() => chrome.runtime.sendMessage({type:'CANCEL_SCHEDULE'})")
        await asyncio.sleep(9)
        print("5 cancelled:", (await overlay_log(pg))["step"], "selected:", await pg.evaluate("document.querySelectorAll('.seat-selected').length"), "schedule:", (await sw.evaluate("chrome.storage.local.get('schedule')")), "loads", state["loads"])

        # ---- 6. Fill search form (no jQuery UI on mock: expect graceful failure) + passenger autofill
        res = await send(tid, {"type":"FILL_SEARCH_FORM","booking":base})
        print("6 fill:", [(x['field'], x['ok']) for x in res["results"]], await pg.evaluate("[doj.value, choose_class.value]"))
        await pg.evaluate("""document.body.insertAdjacentHTML('beforeend', `<form id=pf><label for=p1>Passenger Name</label><input id=p1><label for=p1t>Passenger Type</label><select id=p1t><option value=''>-</option><option value=A>Adult</option><option value=C>Child</option></select><label for=p2>Passenger Name</label><input id=p2><select name=gender><option>Male</option><option>Female</option></select></form>`)""")
        res = await send(tid, {"type":"AUTOFILL_PASSENGERS","profiles":[{"name":"Nusrat Jahan","passengerType":"adult","gender":"Female"},{"name":"Second Person","passengerType":"child"}]})
        print("6 pax:", res, await pg.evaluate("[p1.value,p1t.value,p2.value,document.querySelector('[name=gender]').value]"))
        # ---- 7. Time sync falls back to railway Date header
        print("7 sync:", await ctl.evaluate("BDR.U.syncDhakaTime().then(r=>[r.source, r.uncertaintyMs]).catch(e=>'ERR '+e.message)"))
        await ctx.close()
asyncio.run(main())
