/*
 * BD Rail App — full-page interface for the extension.
 *
 * It does not talk to the railway's servers. It drives YOUR signed-in tab of
 * eticket.railway.gov.bd through the extension's content script, over a live
 * port (see src/content/bridge.js):
 *   app  -> tab : search (navigation), BOOK, START, STOP, PRIMARY, FOCUS_OTP
 *   tab  -> app : page state + train list, and the run panel, as they change
 * Settings are shared with the popup through chrome.storage.local.
 */
(function () {
  "use strict";
  const { SITE, U, Stations, PassengersUI } = window.BDR;
  const $ = (id) => document.getElementById(id);
  const PORT_NAME = "bdrail-app";

  const S = {
    booking: U.sanitizeBooking({}),
    tabId: null,          // railway tab we are bound to
    port: null,
    connected: false,
    reachable: true,      // false = tab exists but has no content script (needs reload)
    site: null,           // { page, trains, run }
    panel: null,          // run panel mirror
    pending: new Map(),   // command id -> resolver
    timeFilter: "",
    timeSync: null,
    login: null,          // { wasOnResults } while waiting for Cloudflare's human check
    watch: null,          // set while "keep retrying until seats appear" is ticked
    otpWasOpen: false,
    otpLength: null
  };

  // ================================================================ utils
  function toast(text, kind = "") {
    const el = $("toast");
    el.textContent = text;
    el.className = `toast ${kind}`;
    el.hidden = !text;
    clearTimeout(toast.t);
    toast.t = setTimeout(() => { el.hidden = true; }, kind === "error" ? 12000 : 7000);
  }
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };
  const isRailwayUrl = (url) => typeof url === "string" && url.startsWith(SITE.origin + "/");

  // ========================================================= views / nav
  function showView(name) {
    document.querySelectorAll(".view").forEach((v) => { v.hidden = v.id !== `view-${name}`; });
    document.querySelectorAll(".nav-item").forEach((b) => {
      if (b.dataset.view === name) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
    });
    sessionStorage.setItem("view", name);
  }

  // ===================================================== railway tab link
  async function findRailTab() {
    if (Number.isInteger(S.tabId)) {
      try { const t = await chrome.tabs.get(S.tabId); if (isRailwayUrl(t.url)) return t; } catch (_) {}
    }
    const tabs = await chrome.tabs.query({ url: `${SITE.origin}/*` });
    return tabs.find((t) => new URL(t.url).pathname.startsWith(SITE.searchPath)) || tabs[0] || null;
  }

  async function connect() {
    const tab = await findRailTab();
    if (!tab) { bindTab(null); renderConn(); return; }
    bindTab(tab.id);
    if (tab.status !== "complete") { renderConn(); return; } // onUpdated will reconnect
    try {
      const port = chrome.tabs.connect(tab.id, { name: PORT_NAME });
      S.port = port;
      let greeted = false;
      port.onMessage.addListener((msg) => { greeted = true; onPortMessage(msg); });
      port.onDisconnect.addListener(() => {
        void chrome.runtime.lastError;
        if (S.port !== port) return;
        S.port = null; S.connected = false;
        S.reachable = greeted;               // never greeted = no content script in that tab
        renderConn();
        setTimeout(() => { if (!S.port) connect(); }, 1200);
      });
      setTimeout(() => { if (S.port === port && !greeted) { S.reachable = false; renderConn(); } }, 2500);
    } catch (_) { S.reachable = false; }
    renderConn();
  }

  function bindTab(id) {
    if (S.tabId !== id) { S.site = null; renderTrains(); }
    S.tabId = id;
    if (id !== null) sessionStorage.setItem("railTab", String(id));
  }

  function onPortMessage(msg) {
    if (msg.type === "hello") { S.connected = true; S.reachable = true; renderConn(); }
    else if (msg.type === "state") { S.site = msg.state; renderConn(); renderTrains(); renderLive(); }
    else if (msg.type === "panel") { S.panel = msg.panel; renderLive(); }
    else if (msg.type === "login") onLoginEvent(msg.result || {});
    else if (msg.type === "reply") {
      const r = S.pending.get(msg.id);
      if (r) { S.pending.delete(msg.id); r(msg.reply); }
    }
  }

  function cmd(name, payload = {}, timeoutMs = 10000) {
    return new Promise((resolve) => {
      if (!S.port) return resolve({ ok: false, note: "Not connected to the railway tab." });
      const id = crypto.randomUUID();
      S.pending.set(id, resolve);
      try { S.port.postMessage({ cmd: name, id, ...payload }); }
      catch (_) { S.pending.delete(id); return resolve({ ok: false, note: "Connection lost." }); }
      setTimeout(() => { if (S.pending.delete(id)) resolve({ ok: false, timeout: true, note: "The railway tab did not answer." }); }, timeoutMs);
    });
  }

  async function focusRailTab() {
    const tab = await findRailTab();
    if (!tab) return openSite();
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
  }

  async function openSite(url = SITE.origin + "/") {
    const tab = await chrome.tabs.create({ url, active: false });
    bindTab(tab.id);
    await dock();
    return tab;
  }

  /**
   * Put the railway tab in its own window beside this app. A tab hidden behind
   * the app has throttled timers (slow clicks); a visible window does not.
   */
  async function dock() {
    const tab = await findRailTab();
    if (!tab) return false;
    const me = await chrome.tabs.getCurrent();
    let box = null;
    try {
      const W = window.screen.availWidth, H = window.screen.availHeight;
      const L = window.screen.availLeft || 0, T = window.screen.availTop || 0;
      if (W >= 900 && H >= 500) {
        const appW = Math.round(W * 0.55);
        await chrome.windows.update(me.windowId, { state: "normal" });
        await chrome.windows.update(me.windowId, { left: L, top: T, width: appW, height: H });
        box = { left: L + appW, top: T, width: W - appW, height: H };
      }
    } catch (_) { box = null; } // unusual screen setup: skip resizing
    const place = async (bounds) => {
      if (tab.windowId === me.windowId) {
        await chrome.windows.create({ tabId: tab.id, focused: false, ...bounds });
      } else {
        await chrome.windows.update(tab.windowId, { state: "normal", ...bounds });
        await chrome.tabs.update(tab.id, { active: true });
      }
    };
    try { await place(box || {}); }
    catch (_) { await place({}); } // bounds refused: still give the site its own window
    await chrome.windows.update(me.windowId, { focused: true });
    return true;
  }

  async function ensureVisible() {
    const page = S.site && S.site.page;
    if (page && page.visible) return;
    await dock();
    toast("Placed the railway site beside the app so the booking runs at full speed.", "ok");
  }

  // ============================================================ rendering
  function renderConn() {
    const led = $("connLed"), title = $("connTitle"), text = $("connText");
    const page = S.site && S.site.page;
    $("reloadSiteBtn").hidden = true;
    $("openSiteBtn").hidden = true;
    if (S.tabId === null) {
      led.className = "led bad"; title.textContent = "No railway tab open";
      text.textContent = "Open the site and sign in. The app works through that tab.";
      $("openSiteBtn").hidden = false;
    } else if (!S.connected && !S.reachable) {
      led.className = "led warn"; title.textContent = "Railway tab needs a reload";
      text.textContent = "It was opened before the extension loaded.";
      $("reloadSiteBtn").hidden = false;
    } else if (!S.connected) {
      led.className = "led warn"; title.textContent = "Connecting…";
      text.textContent = "Waiting for the railway page to load.";
    } else {
      led.className = "led ok"; title.textContent = "Synced with railway tab";
      text.textContent = page
        ? `${page.onResults ? "Train list" : page.otpOpen ? "OTP window" : "Site page"} · ${page.signedIn === false ? "not signed in" : page.signedIn ? "signed in" : "sign-in not detected"}${page.visible ? "" : " · tab hidden"}`
        : "Connected.";
    }
    $("signinBanner").hidden = !(page && page.signedIn === false);
    $("signinOpenBtn").hidden = !!(page && page.signedIn === true);
  }

  const timeBucketOf = (txt) => {
    const mins = U.parseClockToMinutes((txt || "").replace(/\s+/g, " "));
    const key = U.classifyDepartureMinutes(mins);
    if (key === "midnight" || key === "early") return "night";
    return key;
  };

  function renderTrains() {
    const host = $("trainList");
    host.replaceChildren();
    const page = S.site && S.site.page;
    const all = (S.site && S.site.trains) || [];
    const q = page ? page.query : null;

    if (page && page.onResults && q) {
      $("resultsTitle").textContent = q.from && q.to ? `${q.from} → ${q.to}` : "Trains";
      $("resultsMeta").textContent = `${q.date || ""}${q.cls ? " · " + q.cls : ""} · ${all.length} train${all.length === 1 ? "" : "s"} · live from the railway site`;
    } else {
      $("resultsTitle").textContent = "Trains";
      $("resultsMeta").textContent = "Search to see trains here.";
    }

    const empty = (title, body, btnLabel, onClick) => {
      const box = el("div", "empty-state");
      box.append(el("strong", "", title), el("span", "", body));
      if (btnLabel) { const b = el("button", "btn ghost", btnLabel); b.type = "button"; b.onclick = onClick; box.append(el("br"), b); }
      host.append(box);
    };
    if (!S.connected) return empty("Not connected", "Open the railway site and sign in — the app syncs with that tab.", "Open railway site", () => openSite());
    if (!page || !page.onResults) return empty("No search yet", "Fill in the search above and press “Search trains”.");
    if (!all.length) return empty("Waiting for trains…", "The railway page is loading results, or no train runs on this route and date.");

    const n = S.booking.seats;
    const list = all.filter((t) => {
      if (S.timeFilter && timeBucketOf(t.depart) !== S.timeFilter) return false;
      if ($("bookableOnly").checked && !t.classes.some((c) => c.canBook && (c.seats === null || c.seats >= n))) return false;
      return true;
    });
    if (!list.length) return empty("No matching trains", "Try another time of day, or turn off “Seats only”.");

    for (const t of list) {
      const card = el("article", "train");
      const left = el("div");
      const name = el("div", "t-name", t.name.replace(/\s*\(\s*\d+\s*\)\s*$/, ""));
      if (t.number) name.append(el("span", "t-num", `#${t.number}`));
      const times = el("div", "t-times");
      times.append(el("b", "", t.depart || "--:--"), el("span", "t-line"), el("b", "", t.arrive || "--:--"));
      left.append(name, times);

      const classes = el("div", "classes");
      for (const c of t.classes) {
        const enough = c.canBook && (c.seats === null || c.seats >= n);
        const box = el("div", `cls${enough ? " has" : ""}`);
        const top = el("div", "cls-top");
        top.append(el("span", "cls-name", c.cls), el("span", "cls-fare", c.fare ? `৳ ${Number(c.fare).toLocaleString("en-US")}` : ""));
        const seats = el("span", `cls-seats ${c.seats ? "ok" : "none"}`,
          c.seats === null ? (c.canBook ? "Available" : "Not available") : `${c.seats} seat${c.seats === 1 ? "" : "s"} left`);
        const btn = el("button", `btn ${enough ? "primary" : "ghost"} sm`, enough ? `Book ${n}` : c.canBook ? `Only ${c.seats}` : "Sold out");
        btn.type = "button";
        btn.disabled = !enough || !!(S.site.run && S.site.run.running);
        btn.onclick = () => bookOne(t, c);
        box.append(top, seats, btn);
        classes.append(box);
      }
      card.append(left, classes);
      host.append(card);
    }
  }

  function renderLive() {
    const p = S.panel || { step: "Idle", mode: "IDLE", log: [] };
    const page = S.site && S.site.page;
    const running = !!(S.site && S.site.run && S.site.run.running);
    const mode = $("liveMode");
    mode.textContent = p.mode;
    mode.className = "mode" + (p.mode === "LIVE" ? " live" : p.mode === "DRY-RUN" ? " dry" : "");
    $("liveStep").textContent = p.step;
    $("liveTimer").hidden = !p.timer;
    if (p.timer) $("liveTimer").textContent = `${p.timer.label} ${p.timer.value}`;
    $("livePrimary").hidden = !p.primary;
    if (p.primary) $("livePrimary").textContent = p.primary;
    const run = (S.site && S.site.run) || {};
    const holding = !!(page && (page.otpOpen || page.seatMapOpen)) || /handed over|otp|seats selected|confirm|continu/i.test(p.step || "");
    // Stop stays usable for the whole session — including after the OTP hand-over.
    $("liveStop").disabled = !running && !run.armed && p.mode === "IDLE" && !p.primary && !holding && !S.watch;
    $("liveStop").textContent = holding ? "Cancel purchase" : "Stop";
    if (S.login && page && !page.loginForm && !page.path.toLowerCase().includes("/login")) signedIn();
    renderWatch();
    $("liveBadge").hidden = !(running || p.primary || (page && page.otpOpen));

    const otp = !!(page && page.otpOpen);
    $("otpCard").hidden = !otp;
    if (otp && !S.otpWasOpen) openOtp();
    S.otpWasOpen = otp;
    if (otp && p.timer) $("otpTimer").textContent = `${p.timer.label}: ${p.timer.value}`;

    const log = $("liveLog");
    if ((p.log || []).length) {
      const key = `${p.log.length}:${p.log[p.log.length - 1].t}:${p.log[p.log.length - 1].text}`;
      if (log.dataset.key !== key) {
        log.dataset.key = key;
        log.replaceChildren(...p.log.slice().reverse().map((l) => {
          const li = el("li", l.level);
          li.append(el("span", "t", l.t), el("span", "i", { ok: "✓", warn: "!", error: "×" }[l.level] || "•"), el("span", "", l.text));
          return li;
        }));
      }
    }
    if (S.lastRunning !== running) { S.lastRunning = running; renderTrains(); } // enable/disable Book buttons
  }

  function renderLastRun(r) {
    const dl = $("lastRun");
    dl.replaceChildren();
    if (!r) { dl.append(el("dt", "muted", "No run yet.")); return; }
    const stage = { "seats-selected": "Seats selected", otp: "At OTP step", "handed-over": "Handed over for payment" }[r.stage] || r.stage;
    const rows = [["Status", stage], ["Route", `${r.from} → ${r.to}`], ["Date", r.date], ["Train", r.train], ["Class", r.cls],
      ["Coach", r.coach], ["Seats", (r.seats || []).join(", ") + (r.partial ? ` (${r.partial} — partial)` : "")], ["Service charge", r.surcharge ? `${r.surcharge} accepted` : ""],
      ["When", new Date(r.at).toLocaleString("en-GB", { timeZone: "Asia/Dhaka" })]];
    for (const [k, v] of rows) if (v) dl.append(el("dt", "", k), el("dd", "", v));
  }

  // ============================================================ settings
  const fields = () => document.querySelectorAll("[data-key]");
  function setSeg(seg, value) {
    seg.querySelectorAll("button[data-value]").forEach((b) => {
      b.setAttribute("role", "radio");
      b.setAttribute("aria-checked", String(b.dataset.value === String(value)));
    });
  }
  function writeForm(b) {
    for (const f of fields()) {
      if (f === document.activeElement) continue; // don't fight the user's typing
      const k = f.dataset.key, v = b[k];
      if (f.classList.contains("seg")) setSeg(f, v);
      else if (f.type === "checkbox") f.checked = !!v;
      else if (k === "startTime") f.value = U.formatPickerTime(v);
      else f.value = v ?? "";
    }
  }
  function readForm() {
    const raw = { ...S.booking };
    for (const f of fields()) {
      const k = f.dataset.key;
      if (f.classList.contains("seg")) { const on = f.querySelector('[aria-checked="true"]'); if (on) raw[k] = on.dataset.value; }
      else if (f.type === "checkbox") raw[k] = f.checked;
      else raw[k] = f.value;
    }
    return U.sanitizeBooking(raw);
  }
  let saveTimer = null;
  const scheduleSave = () => { clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 250); };
  async function saveNow() {
    clearTimeout(saveTimer);
    S.booking = readForm();
    await chrome.storage.local.set({ booking: S.booking, settingsVersion: 2 });
    renderTrains();
  }

  function fillClassSelects() {
    for (const [id, first] of [["class1", "Choose class…"], ["class2", "None"]]) {
      const sel = $(id);
      sel.replaceChildren(new Option(first, ""));
      for (const c of SITE.classes) sel.append(new Option(`${c.label} (${c.value})`, c.value));
    }
  }

  function requireFields(b, keys) {
    const names = { from: "From", to: "To", date: "Date", class1: "Class" };
    document.querySelectorAll(".invalid").forEach((x) => x.classList.remove("invalid"));
    const missing = keys.filter((k) => !b[k]);
    missing.forEach((k) => $(k) && $(k).classList.add("invalid"));
    if (missing.length) { toast(`Please fill in: ${missing.map((k) => names[k]).join(", ")}.`, "error"); return false; }
    if (U.norm(b.from) === U.norm(b.to)) { toast("From and To are the same station.", "error"); return false; }
    return true;
  }

  // ============================================================ actions
  async function search(e) {
    e && e.preventDefault();
    await saveNow();
    const b = S.booking;
    if (!requireFields(b, ["from", "to", "date", "class1"])) return;
    const url = U.searchUrl(b);
    const tab = await findRailTab();
    if (tab) {
      bindTab(tab.id);
      await chrome.tabs.update(tab.id, { url });
    } else {
      await openSite(url);
    }
    S.connected = false; renderConn();
    toast("Searching on the railway site… results appear here as they load.");
  }

  async function bookOne(train, cls) {
    await saveNow();
    if (S.site && S.site.run && S.site.run.running) return toast("A booking is already running.", "error");
    await ensureVisible();
    const reply = await cmd("BOOK", { booking: S.booking, train: train.number || train.name, cls: cls.cls });
    if (!reply.ok) return toast(reply.note || "Could not start.", "error");
    showView("live");
    toast(S.booking.dryRun ? "Dry-run started — I’ll stop before CONTINUE PURCHASE." : "Booking started — confirm once, then I’ll take you to the OTP.", "ok");
  }

  async function autoBook() {
    await saveNow();
    if (!S.booking.class1) return toast("Choose a class first.", "error");
    await ensureVisible();
    const reply = await cmd("START", { booking: S.booking });
    if (!reply.ok) return toast(reply.note || "Could not start.", "error");
    showView("live");
  }

  async function goToOtp() {
    await focusRailTab();
    await cmd("FOCUS_OTP");
  }

  // ---- sign in (fills the official login form in your railway tab) ----
  const LOGIN_URL = SITE.origin + SITE.login.path;
  const pageNow = () => (S.site && S.connected ? S.site.page : null);
  async function waitPage(pred, ms) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const p = pageNow();
      if (p && pred(p)) return p;
      await U.sleep(200);
    }
    return null;
  }
  function signinStatus(text, kind = "") {
    const st = $("signinStatus"); st.textContent = text; st.className = `status ${kind}`;
  }

  async function openSignin() {
    const { rememberedUser } = await chrome.storage.local.get("rememberedUser");
    $("loginUser").value = rememberedUser || "";
    $("rememberUser").checked = !!rememberedUser;
    $("loginPass").value = "";
    $("loginPass").type = "password";
    signinStatus("");
    $("signinDialog").showModal();
    ($("loginUser").value ? $("loginPass") : $("loginUser")).focus();
  }

  async function submitSignin(e) {
    e.preventDefault();
    const user = $("loginUser").value.trim().replace(/[\s-]/g, "");
    let pass = $("loginPass").value;
    if (!user || !pass) return signinStatus("Enter your mobile number and password.", "error");
    if (/^\d+$/.test(user) && !/^(?:\+?88)?01\d{9}$/.test(user)) return signinStatus("That doesn’t look like a Bangladeshi mobile number (01XXXXXXXXX).", "error");
    if ($("rememberUser").checked) await chrome.storage.local.set({ rememberedUser: user });
    else await chrome.storage.local.remove("rememberedUser");

    const btn = $("signinSubmit"); btn.disabled = true;
    try {
      // 1) Get the railway tab onto its login page.
      signinStatus("Opening the railway login page…");
      let tab = await findRailTab();
      const wasOnResults = !!(pageNow() && pageNow().onResults);
      if (!tab) tab = await openSite(LOGIN_URL);
      else if (!(pageNow() && pageNow().loginForm)) {
        bindTab(tab.id);
        await chrome.tabs.update(tab.id, { url: LOGIN_URL });
        S.connected = false;
      }
      const page = await waitPage((p) => p.loginForm || p.signedIn === true || !p.path.toLowerCase().includes("/login"), 20000);
      if (!page) return signinStatus("The login page didn’t load. Check your connection, then try again.", "error");
      if (!page.loginForm) {
        signinStatus("You’re already signed in. ✓", "ok");
        pass = ""; $("loginPass").value = "";
        setTimeout(() => $("signinDialog").close(), 900);
        return;
      }

      // 2) Fill the site's form and press its Login button.
      signinStatus("Signing in…");
      const replyP = cmd("LOGIN", { username: user, password: pass }, 20000);
      pass = ""; $("loginPass").value = ""; // the app keeps no copy
      // A successful login usually navigates away, which ends the reply channel —
      // so also watch the page itself.
      const navigated = waitPage((p) => !p.loginForm && !p.path.toLowerCase().includes("/login"), 20000).then((p) => p && { ok: true, state: "submitted" });
      const reply = await Promise.race([replyP.then((r) => (r.timeout ? navigated : r)), navigated]) || { ok: false, state: "needs-user", note: "No answer from the site yet — check the railway tab." };

      if (reply.ok) {
        signinStatus("Signed in. ✓", "ok");
        toast("Signed in to Bangladesh Railway.", "ok");
        setTimeout(() => $("signinDialog").close(), 900);
        const b = S.booking;
        if (wasOnResults && b.from && b.to && b.date && b.class1) {
          const t = await findRailTab();
          if (t) await chrome.tabs.update(t.id, { url: U.searchUrl(b) });
        }
      } else if (reply.state === "captcha") {
        // Cloudflare's "Verify you are human": you tick it on the railway tab, then I press LOGIN.
        S.login = { wasOnResults };
        signinStatus(reply.note, "warn");
        setTimeout(() => $("signinDialog").close(), 1200);
        focusRailTab();
        toast("Tick “Verify you are human” on the railway tab. I’ll sign you in as soon as it’s accepted.");
      } else if (reply.state === "needs-user") {
        signinStatus(reply.note, "warn");
        focusRailTab();
      } else {
        signinStatus(reply.note || "Sign-in failed.", "error");
        $("loginPass").focus();
      }
    } finally {
      btn.disabled = false;
    }
  }

  function signedIn() {
    if (!S.login) return;
    const ctx = S.login; S.login = null;
    toast("Signed in to Bangladesh Railway. ✓", "ok");
    const b = S.booking;
    if (ctx.wasOnResults && b.from && b.to && b.date && b.class1) findRailTab().then((t) => t && chrome.tabs.update(t.id, { url: U.searchUrl(b) }));
  }
  /** Results pushed by the page after you tick Cloudflare's box. */
  function onLoginEvent(r) {
    if (!S.login) return;
    if (r.state === "verifying") { toast("Verified — signing in…"); return; }
    if (r.ok) return signedIn();
    S.login = null;
    openSignin().then(() => signinStatus(r.note || "Sign-in didn’t finish.", r.state === "needs-user" ? "warn" : "error"));
  }

  // ---- OTP: you type the SMS code here; the page fills its boxes and presses Verify ----
  function otpStatus(text, kind = "") { const st = $("otpStatus"); st.textContent = text; st.className = `status ${kind}`; }
  async function openOtp() {
    showView("live");
    $("otpInput").value = ""; otpStatus("");
    S.otpLength = null;
    setTimeout(() => $("otpInput").focus(), 100);
    const info = await cmd("OTP_INFO");
    if (info && info.length) { S.otpLength = info.length; $("otpInput").maxLength = info.length; $("otpInput").placeholder = "•".repeat(info.length); }
    $("otpResendBtn").disabled = !(info && info.canResend);
  }
  async function verifyOtp() {
    const code = $("otpInput").value.replace(/\D/g, "");
    if (!code) return otpStatus("Enter the code from the SMS.", "error");
    if (S.otpLength && code.length !== S.otpLength) return otpStatus(`Enter all ${S.otpLength} digits.`, "error");
    if (S.otpBusy) return;
    S.otpBusy = true; $("otpVerifyBtn").disabled = true; otpStatus("Verifying…");
    try {
      const r = await cmd("OTP_SUBMIT", { code }, 20000);
      $("otpInput").value = "";
      if (r.ok) { otpStatus("Code accepted ✓ Complete the payment on the railway tab.", "ok"); toast("OTP accepted. Payment is on the railway tab — over to you.", "ok"); setTimeout(focusRailTab, 900); }
      else if (r.state === "needs-user") otpStatus(r.note, "warn");
      else { otpStatus(r.note || "That didn’t work. Try again.", "error"); $("otpInput").focus(); }
    } finally { S.otpBusy = false; $("otpVerifyBtn").disabled = false; }
  }

  // ---- Stop / Cancel purchase ----
  async function stopAll() {
    const page = pageNow();
    const p = S.panel || {};
    const holding = !!(page && (page.otpOpen || page.seatMapOpen)) || /handed over|otp|seats selected|confirm|continu/i.test(p.step || "");
    if (holding && !confirm("Cancel this purchase?\n\nI’ll stop and release the seats held on the railway tab.")) return;
    S.watch = null; renderWatch();
    await chrome.runtime.sendMessage({ type: "CANCEL_SCHEDULE" }).catch(() => {});
    const tab = await findRailTab();
    let r = null;
    if (tab) r = await chrome.tabs.sendMessage(tab.id, { type: "CANCEL_SESSION" }).catch(() => null);
    if (!r) { await cmd("STOP"); toast("Stopped.", "ok"); }
    else toast(r.note, r.released ? "ok" : "");
    if (holding) setTimeout(focusRailTab, 1200);
    renderSchedule();
  }

  // ---- keep retrying until seats appear ----
  async function startWatch() {
    await saveNow();
    const b = S.booking;
    if (!requireFields(b, ["from", "to", "date", "class1"])) { $("watchToggle").checked = false; return; }
    if (S.site && S.site.run && S.site.run.running) { $("watchToggle").checked = false; return toast("A booking is already running.", "error"); }
    S.watch = { since: Date.now() };
    renderWatch();
    let page = pageNow();
    if (!(page && page.onResults)) {
      let tab = await findRailTab();
      if (!tab) tab = await openSite(U.searchUrl(b));
      else { await chrome.tabs.update(tab.id, { url: U.searchUrl(b) }); S.connected = false; }
      page = await waitPage((x) => x.onResults, 25000);
    }
    if (!S.watch) return;
    if (!page) { S.watch = null; renderWatch(); return toast("The train list didn’t load. Check you’re signed in, then try again.", "error"); }
    await ensureVisible();
    const r = await cmd("START", { booking: { ...b, watch: true } });
    if (!r.ok) { S.watch = null; renderWatch(); return toast(r.note || "Could not start watching.", "error"); }
    toast(`Watching: the railway page refreshes every ${b.watchEvery} s until seats appear. Keep Chrome open.`, "ok");
  }
  async function stopWatch() {
    if (!S.watch) return;
    S.watch = null; renderWatch();
    const p = S.panel || {};
    if (S.site && S.site.run && S.site.run.running && /^(Watching|Waiting|Refreshing)/i.test(p.step || "")) await cmd("STOP");
    toast("Stopped watching.", "ok");
  }
  function renderWatch() {
    const p = S.panel || {};
    const step = p.step || "";
    // The run lives in the railway tab: pick up a watch started from the popup, drop it when booking takes over.
    if (!S.watch && /^Watching for seats/.test(step)) S.watch = { since: Date.now() };
    if (S.watch && Date.now() - S.watch.since > 5000 && /^(Dry-run complete|Confirm to continue|Handed over|Stopped|Purchase cancelled|Error|Opening|Selecting|Checking)/.test(step)) S.watch = null;
    $("watchToggle").checked = !!S.watch;
    $("watchCard").classList.toggle("on", !!S.watch);
    $("watchStatus").textContent = S.watch
      ? `${/^Watching/.test(step) ? step : "Starting…"}${p.timer && /CHECK/.test(p.timer.label) ? ` · next in ${p.timer.value}` : ""}`
      : "Minimum 3 seconds.";
  }

  // ---- schedule (same rules as the popup) ----
  async function doSync(quiet) {
    $("syncBtn").disabled = true; $("syncStatus").textContent = "Syncing…";
    try {
      S.timeSync = await U.syncDhakaTime();
      await chrome.storage.local.set({ timeSync: S.timeSync });
      renderSync();
      if (!quiet) toast(`Clock synced via ${S.timeSync.source}.`, "ok");
      return S.timeSync;
    } catch (e) {
      $("syncStatus").textContent = "Sync failed — the device clock will be used.";
      if (!quiet) toast(`Time sync failed: ${e.message}`, "error");
      return null;
    } finally { $("syncBtn").disabled = false; }
  }
  function renderSync() {
    const t = S.timeSync;
    if (!t) return;
    const off = Math.abs(t.offsetMs) < 150 ? "in sync" : `${(Math.abs(t.offsetMs) / 1000).toFixed(2)} s ${t.offsetMs > 0 ? "behind" : "ahead"}`;
    $("syncStatus").textContent = `Synced via ${t.source} · device ${off} · ±${t.uncertaintyMs} ms`;
  }
  async function scheduleAuto() {
    await saveNow();
    const b = S.booking;
    if (!b.class1) return toast("Choose a class first (Book → Class).", "error");
    const tab = await findRailTab();
    if (!tab) return toast("Open the railway train list first.", "error");
    const fresh = await doSync(true);
    const offsetMs = fresh ? fresh.offsetMs : (S.timeSync ? S.timeSync.offsetMs : 0);
    const targetDhakaMs = U.nextDhakaTime(b.startTime, Date.now() + offsetMs);
    const startAt = targetDhakaMs - offsetMs;
    const reply = await chrome.runtime.sendMessage({ type: "REGISTER_SCHEDULE", booking: { ...b, startMode: "scheduled" }, tabId: tab.id, startAt, targetDhakaMs, offsetMs });
    if (!reply || !reply.ok) return toast(reply?.note || "Could not schedule.", "error");
    toast(`Auto-book scheduled for ${U.fmtClockDhaka12(targetDhakaMs, false)} Dhaka (in ${U.fmtDuration(startAt - Date.now())}). Keep Chrome open.`, "ok");
    renderSchedule();
  }
  async function renderSchedule() {
    const r = await chrome.runtime.sendMessage({ type: "GET_SCHEDULE" }).catch(() => null);
    const s = r && r.schedule;
    const on = s && (s.state === "pending" || s.state === "armed");
    $("scheduleBanner").hidden = !on;
    if (on) $("scheduleText").textContent = `⏰ Auto-book starts at ${U.fmtClockDhaka12(s.targetDhakaMs, false)} Dhaka · ${s.booking.dryRun ? "dry-run" : "live"}`;
  }

  // ================================================================ init
  document.addEventListener("DOMContentLoaded", async () => {
    $("version").textContent = `v${chrome.runtime.getManifest().version} · app`;
    fillClassSelects();

    document.querySelectorAll(".nav-item").forEach((b) => b.addEventListener("click", () => showView(b.dataset.view)));
    showView(sessionStorage.getItem("view") || "book");
    const remembered = Number(sessionStorage.getItem("railTab"));
    if (Number.isInteger(remembered) && remembered > 0) S.tabId = remembered;

    for (const f of fields()) {
      if (f.classList.contains("seg")) {
        f.addEventListener("click", (e) => { const b = e.target.closest("button[data-value]"); if (b) { setSeg(f, b.dataset.value); saveNow(); } });
      } else {
        f.addEventListener(f.type === "checkbox" || f.tagName === "SELECT" ? "change" : "input", scheduleSave);
      }
    }
    $("startTime").addEventListener("blur", () => {
      const t = U.parsePickerTime($("startTime").value);
      $("startTime").classList.toggle("invalid", !t);
      if (t) { $("startTime").value = U.formatPickerTime(t); saveNow(); }
    });

    $("searchForm").addEventListener("submit", search);
    $("swapBtn").addEventListener("click", () => { [$("from").value, $("to").value] = [$("to").value, $("from").value]; saveNow(); });
    document.querySelectorAll(".chip[data-days]").forEach((c) => c.addEventListener("click", () => { $("date").value = U.dhakaISODate(+c.dataset.days); saveNow(); }));
    $("date").min = U.dhakaISODate(0);
    $("timeFilter").addEventListener("click", (e) => {
      const b = e.target.closest("button[data-value]"); if (!b) return;
      S.timeFilter = b.dataset.value; setSeg($("timeFilter"), S.timeFilter); renderTrains();
    });
    $("bookableOnly").addEventListener("change", renderTrains);
    $("autoBtn").addEventListener("click", autoBook);

    $("livePrimary").addEventListener("click", async () => { $("livePrimary").hidden = true; const r = await cmd("PRIMARY"); if (!r.ok) toast("That step is no longer waiting.", "error"); });
    $("liveStop").addEventListener("click", stopAll);
    $("watchToggle").addEventListener("change", () => ($("watchToggle").checked ? startWatch() : stopWatch()));
    $("otpVerifyBtn").addEventListener("click", verifyOtp);
    $("otpInput").addEventListener("input", () => {
      const v = $("otpInput").value.replace(/\D/g, "");
      if ($("otpInput").value !== v) $("otpInput").value = v;
      if (S.otpLength && v.length === S.otpLength) verifyOtp();
    });
    $("otpInput").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); verifyOtp(); } });
    $("otpResendBtn").addEventListener("click", async () => {
      const r = await cmd("OTP_RESEND");
      toast(r.note || (r.ok ? "New code requested." : "Resend isn’t available yet."), r.ok ? "ok" : "error");
      $("otpResendBtn").disabled = true;
      setTimeout(async () => { const i = await cmd("OTP_INFO"); $("otpResendBtn").disabled = !(i && i.canResend); }, 30000);
    });
    $("liveShowSite").addEventListener("click", focusRailTab);
    $("goOtpBtn").addEventListener("click", goToOtp);
    $("summaryBtn").addEventListener("click", () => chrome.tabs.create({ url: chrome.runtime.getURL("src/receipt/receipt.html") }));

    $("showSiteBtn").addEventListener("click", focusRailTab);
    $("dockBtn").addEventListener("click", async () => { if (!(await dock())) toast("Open the railway site first.", "error"); });
    $("openSiteBtn").addEventListener("click", () => openSite());
    $("signinBtn").addEventListener("click", openSignin);
    $("signinOpenBtn").addEventListener("click", openSignin);
    $("signinForm").addEventListener("submit", submitSignin);
    $("signinCancel").addEventListener("click", () => { $("loginPass").value = ""; $("signinDialog").close(); });
    $("signinDialog").addEventListener("close", () => { $("loginPass").value = ""; });
    $("signinSiteBtn").addEventListener("click", async () => { $("signinDialog").close(); const t = await findRailTab(); if (t) { await chrome.tabs.update(t.id, { url: LOGIN_URL }); focusRailTab(); } else openSite(LOGIN_URL); });
    $("pwToggle").addEventListener("click", () => {
      const show = $("loginPass").type === "password";
      $("loginPass").type = show ? "text" : "password";
      $("pwToggle").setAttribute("aria-label", show ? "Hide password" : "Show password");
    });
    $("reloadSiteBtn").addEventListener("click", async () => { const t = await findRailTab(); if (t) chrome.tabs.reload(t.id); });
    $("syncBtn").addEventListener("click", () => doSync(false));
    $("scheduleBtn").addEventListener("click", scheduleAuto);
    $("cancelScheduleBtn").addEventListener("click", async () => { await chrome.runtime.sendMessage({ type: "CANCEL_SCHEDULE" }).catch(() => {}); renderSchedule(); toast("Schedule cancelled.", "ok"); });

    Stations.bind($("from"), $("fromList"), saveNow);
    Stations.bind($("to"), $("toList"), saveNow);
    Stations.init(() => {});
    PassengersUI.init({
      getRailwayTab: async () => { const t = await findRailTab(); return t || null; }
    });

    const data = await chrome.storage.local.get(["booking", "lastRun", "timeSync"]);
    S.booking = U.sanitizeBooking(data.booking || {});
    writeForm(S.booking);
    renderLastRun(data.lastRun || null);
    S.timeSync = data.timeSync || null; renderSync();

    // Keep everything in sync with the popup and the railway tab.
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local") return;
      if (changes.booking && changes.booking.newValue) {
        S.booking = U.sanitizeBooking(changes.booking.newValue);
        writeForm(S.booking);
      }
      if (changes.lastRun) renderLastRun(changes.lastRun.newValue || null);
      if (changes.schedule) renderSchedule();
    });
    chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
      if (info.status === "complete" && isRailwayUrl(tab.url) && (tabId === S.tabId || S.tabId === null || !S.port)) {
        bindTab(tabId);
        if (S.port) { try { S.port.disconnect(); } catch (_) {} S.port = null; }
        S.connected = false;
        connect();
      }
    });
    chrome.tabs.onRemoved.addListener((tabId) => {
      if (tabId !== S.tabId) return;
      S.tabId = null; S.port = null; S.connected = false; S.site = null;
      renderConn(); renderTrains(); connect();
    });

    renderConn(); renderTrains(); renderLive(); renderSchedule();
    connect();
  });
})();
