/*
 * BD Rail Helper — Android interface.
 *
 * Drives the railway page that lives underneath this screen, through the
 * helper scripts the app injects there (see assets/site). It never calls the
 * railway's servers itself; every booking step is a click on the real site,
 * signed in as you.
 *
 *   app  -> page : search (navigation), BOOK, START, STOP, PRIMARY, FOCUS_OTP,
 *                  LOGIN, PASSENGERS (port)  ·  ARM, DISARM, GET_STATIONS (route)
 *   page -> app  : page state + train list, and the run panel, as they change
 */
(function () {
  "use strict";
  const { SITE, U, Stations } = window.BDR;
  const $ = (id) => document.getElementById(id);
  const LOGIN_URL = SITE.origin + SITE.login.path;
  const ARM_LEAD_MS = 45_000;     // arm the page's own countdown this early
  const WAKE_LEAD_MS = 120_000;   // phone alarm brings the app forward this early
  const LATE_MS = 30_000;         // never start more than this late

  const S = {
    booking: U.sanitizeBooking({}),
    connected: false,     // port to the railway page is up
    site: null,           // { page, trains, run }
    panel: null,          // run panel mirror
    pending: new Map(),
    filter: "",
    timeSync: null,
    schedule: null,
    status: null,         // phone permissions
    screen: "home",
    otpWasOpen: false,
    awake: null,
    arming: false,
    armNavAt: 0,
    attn: null,
    watch: null,          // { since, lostAt, idleAt, restarts } while "keep retrying" is ticked
    login: null           // { wasOnResults, status } while waiting for the human check
  };

  // ================================================================ utils
  const rid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }
  function svgIcon(id) {
    const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const u = document.createElementNS("http://www.w3.org/2000/svg", "use");
    u.setAttribute("href", `#${id}`);
    s.append(u);
    return s;
  }
  function toast(text, kind = "") {
    const t = $("toast");
    t.textContent = text;
    t.className = `toast ${kind}`;
    t.hidden = !text;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => { t.hidden = true; }, kind === "error" ? 9000 : 5000);
  }
  const fmtFare = (f) => `৳ ${Number(f).toLocaleString("en-US")}`;
  const cleanName = (name) => String(name || "").replace(/\s*\(\s*\d+\s*\)\s*$/, "").trim();
  function prettyDate(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
    if (!m) return "";
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  }

  // ========================================================== navigation
  function showScreen(name) {
    S.screen = name;
    document.querySelectorAll(".screen").forEach((s) => { s.hidden = s.id !== `screen-${name}`; });
    document.querySelectorAll("#tabbar button").forEach((b) => {
      if (b.dataset.go === name) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
    });
    window.scrollTo(0, 0);
  }
  window.__onBack = () => {
    if (!$("signinSheet").hidden) { closeSignin(); return true; }
    if (S.screen !== "home") { showScreen("home"); return true; }
    return false;
  };
  const showSite = () => Native.call("showSite");

  // ======================================================= railway page link
  Native.on("port", (msg) => {
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "hello") { S.connected = true; renderConn(); Stations.refreshFromSite().catch(() => {}); }
    else if (msg.type === "state") { S.connected = true; S.site = msg.state; onSiteState(); }
    else if (msg.type === "panel") { S.panel = msg.panel; renderLive(); }
    else if (msg.type === "login") onLoginEvent(msg.result || {});
    else if (msg.type === "reply") {
      const r = S.pending.get(msg.id);
      if (r) { S.pending.delete(msg.id); r(msg.reply || { ok: false }); }
    }
  });
  Native.on("siteNav", () => { S.connected = false; renderConn(); });
  Native.on("attention", (m) => { S.attn = m; renderAttention(); });
  Native.on("scheduleStarted", (m) => {
    if (S.schedule && (!m || !m.scheduleId || m.scheduleId === S.schedule.id)) setSchedule({ ...S.schedule, state: "started", startedAt: Date.now() });
    Native.call("cancelAlarm");
    S.watch = { since: Date.now(), lostAt: 0, idleAt: 0, restarts: 0 }; // scheduled runs keep retrying
    showScreen("live");
  });
  Native.on("cancelSchedule", () => { if (S.schedule) clearSchedule(false); });
  Native.on("changed", (changes) => {
    if (changes.booking && changes.booking.newValue) { S.booking = U.sanitizeBooking(changes.booking.newValue); writeForm(S.booking); }
    if (changes.lastRun) renderLastRun(changes.lastRun.newValue || null);
  });
  Native.on("status", (st) => { S.status = st; renderPerms(); });
  Native.on("resume", (d) => { if (d && d.status) { S.status = d.status; renderPerms(); } tick(); });
  Native.on("wake", () => { showScreen("live"); tick(); });

  /** Command over the live port; the reply comes back as a port message. */
  function cmd(name, payload = {}, timeoutMs = 10000) {
    return new Promise((resolve) => {
      if (!S.connected) return resolve({ ok: false, note: "The railway page isn't ready yet." });
      const id = rid();
      S.pending.set(id, resolve);
      Native.call("portPost", { cmd: name, id, ...payload });
      setTimeout(() => { if (S.pending.delete(id)) resolve({ ok: false, timeout: true, note: "The railway page did not answer." }); }, timeoutMs);
    });
  }
  const route = async (msg, timeoutMs = 25000) => (await Native.call("toSite", msg, timeoutMs)) || { ok: false, note: "No answer from the railway page." };
  const pageNow = () => (S.connected && S.site ? S.site.page : null);

  async function waitPage(pred, ms) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const p = pageNow();
      if (p && pred(p)) return p;
      await U.sleep(200);
    }
    return null;
  }

  function onSiteState() {
    // Signed in while we waited for the human check (the page may have reloaded).
    const page = pageNow();
    if (S.login && page && !page.loginForm && !page.path.toLowerCase().includes("/login")) signedIn();
    maybeAutoFill();
    renderConn();
    renderTrains();
    renderLive();
    tick();
  }

  // ============================================================ rendering
  function renderConn() {
    const page = pageNow();
    const led = $("connLed"), title = $("connTitle"), text = $("connText");
    if (!S.connected) {
      led.className = "led warn"; title.textContent = "Loading the railway site…";
      text.textContent = "The helper attaches by itself — nothing to switch on.";
    } else {
      led.className = page && page.signedIn === false ? "led bad" : "led ok";
      title.textContent = page && page.signedIn === false ? "Railway site · not signed in" : "Railway site connected";
      text.textContent = page
        ? `${page.onResults ? "Train list open" : page.otpOpen ? "OTP window" : page.loginForm ? "Login page" : "Site page"} · ${page.signedIn === false ? "tap the person icon to sign in" : page.signedIn ? "signed in" : "sign-in not detected yet"}`
        : "Connected.";
    }
    $("signDot").hidden = !(page && page.signedIn === false);
  }

  const bucketOf = (txt) => {
    const key = U.classifyDepartureMinutes(U.parseClockToMinutes(String(txt || "").replace(/\s+/g, " ")));
    return key === "midnight" || key === "early" ? "night" : key;
  };

  function duration(dep, arr) {
    const a = U.parseClockToMinutes(String(dep || "").replace(/\s+/g, " "));
    const b = U.parseClockToMinutes(String(arr || "").replace(/\s+/g, " "));
    if (a === null || b === null) return "";
    const mins = (b - a + 1440) % 1440;
    return `${Math.floor(mins / 60)}h ${mins % 60}m${b < a ? " (+1 day)" : ""}`;
  }

  function renderDateStrip() {
    const host = $("dateStrip");
    host.replaceChildren();
    for (let i = 0; i <= 10; i++) {
      const iso = U.dhakaISODate(i);
      const [, y, m, d] = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
      const dt = new Date(Date.UTC(+y, +m - 1, +d));
      const b = el("button", `day${iso === S.booking.date ? " on" : ""}`);
      b.type = "button";
      b.append(el("small", "", i === 0 ? "Today" : dt.toLocaleDateString("en-GB", { weekday: "short", timeZone: "UTC" })),
        el("b", "", dt.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })));
      b.onclick = async () => { S.booking.date = iso; writeForm(S.booking); await saveNow(); search(); };
      host.append(b);
    }
    const on = host.querySelector(".on");
    if (on) on.scrollIntoView({ inline: "center", block: "nearest" });
  }

  function renderTrains() {
    const host = $("trainList");
    host.replaceChildren();
    const page = pageNow();
    const all = (S.site && S.site.trains) || [];
    const q = page && page.query;
    const b = S.booking;
    const from = (q && q.from) || b.from, to = (q && q.to) || b.to;
    const code = (name) => (name ? String(name).replace(/[^A-Za-z]/g, "").slice(0, 3).toUpperCase() : "—");
    $("codeFrom").textContent = code(from); $("nameFrom").textContent = from || "Departure";
    $("codeTo").textContent = code(to); $("nameTo").textContent = to || "Arrival";
    $("routeTitle").textContent = prettyDate(b.date) || "Pick a date";
    const count = page && page.onResults ? all.length : 0;
    $("routeMeta").textContent = [count ? `${count} train${count > 1 ? "s" : ""}` : "", `${b.seats} seat${b.seats > 1 ? "s" : ""}`, (q && q.cls) || b.class1]
      .filter(Boolean).join(" · ");

    const empty = (title, body, label, fn) => {
      const box = el("div", "empty-state");
      box.append(el("strong", "", title), el("span", "", body));
      if (label) { const btn = el("button", "btn soft", label); btn.type = "button"; btn.onclick = fn; box.append(el("br"), btn); }
      host.append(box);
    };
    if (!S.connected || !page) return empty("Loading the railway site…", "The train list appears here once the official page has loaded.", "Show railway page", showSite);
    if (!page.onResults) return empty("No search yet", "Pick your route and date on Home, then tap “Search trains”.", "Go to Home", () => showScreen("home"));
    if (page.signedIn === false && !all.length) return empty("Please sign in", "The railway site shows trains after you sign in.", "Sign in", openSignin);
    if (!all.length) return empty("Waiting for trains…", "The railway page is still loading, or no train runs on this date.", "Show railway page", showSite);

    const n = b.seats;
    const running = !!(S.site.run && S.site.run.running);
    const list = all.filter((t) => {
      if (S.filter === "seats") return t.classes.some((c) => c.canBook && (c.seats === null || c.seats >= n));
      if (S.filter) return bucketOf(t.depart) === S.filter;
      return true;
    });
    if (!list.length) return empty("No matching trains", "Try another filter.", "Show all", () => setFilter(""));

    for (const t of list) {
      const card = el("article", "ticket");
      const top = el("div", "t-top");
      const head = el("div", "t-head");
      const nm = el("div", "t-name", cleanName(t.name));
      if (t.number) nm.append(el("span", "t-num", `(${t.number})`));
      const fares = t.classes.map((c) => Number(c.fare)).filter((f) => f > 0);
      head.append(nm, el("div", "t-fare", fares.length ? fmtFare(Math.min(...fares)) : ""));
      const bookable = t.classes.filter((c) => c.canBook);
      const most = bookable.reduce((m, c) => Math.max(m, c.seats === null ? 999 : c.seats), 0);
      const sub = el("div", "t-sub");
      sub.append(el("span", "", t.classes.map((c) => c.cls).join(" · ")),
        el("span", `t-status ${most >= Math.max(10, n) ? "ok" : "low"}`, !bookable.length ? "Sold out" : most >= 10 ? "Available" : `${most} left`));
      top.append(head, sub);

      const times = el("div", "times");
      const dep = el("div"); dep.append(el("small", "", "Depart"), el("b", "", t.depart || "--:--"));
      const arr = el("div", "r"); arr.append(el("small", "", "Arrive"), el("b", "", t.arrive || "--:--"));
      const dur = duration(t.depart, t.arrive);
      times.append(dep, el("span", "dur-pill", dur || (from && to ? `${code(from)} → ${code(to)}` : "Train")), arr);
      top.append(el("div", "perf-gap"), times);
      const bottom = el("div", "t-bottom");

      const classes = el("div", "classes");
      for (const c of t.classes) {
        const enough = c.canBook && (c.seats === null || c.seats >= n);
        const row = el("div", `cls${enough ? " has" : ""}`);
        const meta = el("div", "cls-meta");
        if (c.fare) meta.append(`${fmtFare(c.fare)} · `);
        meta.append(el("span", c.seats === 0 || !c.canBook ? "low" : c.seats !== null && c.seats < 10 ? "low" : "ok",
          c.seats === null ? (c.canBook ? "Available" : "Not available") : c.seats === 0 ? "Sold out" : `${c.seats} seat${c.seats === 1 ? "" : "s"} left`));
        const btn = el("button", `btn ${enough ? "primary" : "ghost"} sm`, enough ? (b.dryRun ? `Try ${n}` : `Book ${n}`) : c.canBook ? `Only ${c.seats}` : "Sold out");
        btn.type = "button";
        btn.disabled = !enough || running;
        btn.onclick = () => bookOne(t, c);
        row.append(el("div", "cls-name", c.cls), btn, meta);
        classes.append(row);
      }
      bottom.append(classes);
      card.append(top, el("div", "perf"), bottom);
      host.append(card);
    }
  }

  function setFilter(v) {
    S.filter = v;
    $("timeFilter").querySelectorAll("button").forEach((x) => x.setAttribute("aria-checked", String(x.dataset.value === v)));
    renderTrains();
  }

  function renderLive() {
    const p = S.panel || { step: "Idle", mode: "IDLE", log: [] };
    const page = pageNow();
    const run = (S.site && S.site.run) || {};
    const running = !!run.running;

    const mode = $("liveMode");
    mode.textContent = p.mode === "DRY-RUN" ? "PRACTICE" : p.mode;
    mode.className = "tag";
    $("liveStep").textContent = p.step;
    $("liveTimer").hidden = !p.timer;
    if (p.timer) { $("liveTimerLabel").textContent = titleCase(p.timer.label); $("liveTimerVal").textContent = p.timer.value; }
    $("livePrimary").hidden = !p.primary;
    if (p.primary) $("livePrimary").textContent = p.primary;
    // Stop stays available while anything is in progress or held — including after the OTP.
    const sessionActive = running || run.armed || (page && (page.otpOpen || page.seatMapOpen)) || p.mode !== "IDLE" || !!p.primary;
    $("liveStop").disabled = !sessionActive && !(S.schedule && ["pending", "armed"].includes(S.schedule.state));
    $("liveStop").textContent = (page && (page.otpOpen || page.seatMapOpen)) || /handed over|otp|seats selected|confirm|continu/i.test(p.step || "") ? "Cancel purchase" : "Stop";
    const b = S.booking;
    $("liveRoute").textContent = b.from && b.to ? `${b.from} → ${b.to}` : "";
    $("liveRoute").hidden = !(b.from && b.to);
    $("liveDot").hidden = !(running || p.primary || (page && page.otpOpen));

    const busy = !!(running || run.armed);
    if (busy && !S.wasBusy) { S.attn = null; renderAttention(); }
    S.wasBusy = busy;
    const otp = !!(page && page.otpOpen);
    if (!otp && S.otpWasOpen && S.attn && /otp/i.test(S.attn.title || "")) { S.attn = null; renderAttention(); }
    $("otpCard").hidden = !otp;
    if (otp) $("otpTimer").textContent = p.timer ? `${titleCase(p.timer.label)} · ${p.timer.value}` : "Payment timer running";
    if (otp && !S.otpWasOpen) { openOtp(); renderAttention(); }
    S.otpWasOpen = otp;

    const log = $("liveLog");
    const lines = p.log || [];
    if (lines.length) {
      const last = lines[lines.length - 1];
      const key = `${lines.length}:${last.t}:${last.text}`;
      if (log.dataset.key !== key) {
        log.dataset.key = key;
        log.replaceChildren(...lines.slice().reverse().map((l) => {
          const li = el("li", l.level);
          li.append(el("span", "t", l.t), el("span", "i", { ok: "✓", warn: "!", error: "×" }[l.level] || "•"), el("span", "", l.text));
          return li;
        }));
      }
    }
    if (S.login) Native.call("siteStatus", { text: S.login.status });
    else Native.call("siteStatus", { text: `${p.mode === "IDLE" ? "Helper attached" : p.mode === "DRY-RUN" ? "Practice" : "Live"} · ${p.step}${p.timer ? ` · ${p.timer.value}` : ""}` });
    if (S.lastRunning !== running) { S.lastRunning = running; renderTrains(); }
    renderWatch();
    updateAwake();
  }

  const titleCase = (s) => String(s || "").toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());

  function renderAttention() {
    let a = S.attn;
    const otpOpen = !!(pageNow() && pageNow().otpOpen);
    if (a && otpOpen && /otp/i.test(a.title || "")) a = null; // the OTP card already says it
    $("attnCard").hidden = !a;
    if (!a) return;
    const title = String(a.title || "").replace(/^BD Rail:?\s*/i, "") || "Your turn";
    $("attnTitle").textContent = title.charAt(0).toUpperCase() + title.slice(1);
    $("attnText").textContent = a.message || "";
    if (S.screen !== "live") toast(`${$("attnTitle").textContent} — ${a.message || ""}`, "");
  }

  function renderLastRun(r) {
    $("lastRunSec").hidden = !r;
    const host = $("lastRunCard");
    host.replaceChildren();
    if (!r) return;
    const stage = { "seats-selected": "Seats selected", otp: "At the OTP step", "handed-over": "Handed over for payment" }[r.stage] || r.stage;
    const code = (name) => (name ? String(name).replace(/[^A-Za-z]/g, "").slice(0, 3).toUpperCase() : "—");
    const pass = el("article", "pass lr");
    const top = el("div", "pass-orange");
    const tags = el("div", "pass-row");
    tags.append(el("span", "tag", stage), el("span", "tag", prettyDate(r.date) || ""));
    const route = el("div", "lr-route");
    const a1 = el("div"); a1.append(el("b", "", code(r.from)), el("small", "", r.from || ""));
    const a2 = el("div", "r"); a2.append(el("b", "", code(r.to)), el("small", "", r.to || ""));
    route.append(a1, a2);
    top.append(tags, route, el("div", "lr-train", r.train || ""));
    const bottom = el("div", "pass-white");
    const kv = el("div", "kv");
    const cell = (k, v, right) => { const d = el("div", right ? "r" : ""); d.append(el("small", "", k), el("b", "", v || "—")); return d; };
    kv.append(cell("Class", r.cls), cell("Coach", r.coach, true), cell("Seats", r.partial ? `${r.partial} (partial)` : String((r.seats || []).length || "—")),
      cell("Service charge", r.surcharge ? `${r.surcharge} accepted` : "None", true));
    const seats = el("div", "seat-grid");
    (r.seats || []).forEach((x) => seats.append(el("span", "seat", x)));
    bottom.append(kv);
    if ((r.seats || []).length) bottom.append(seats);
    bottom.append(el("p", "pass-foot", `${new Date(r.at).toLocaleString("en-GB", { timeZone: "Asia/Dhaka", hour12: true, day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })} · Summary from the helper. Your e-ticket comes from the railway site.`));
    pass.append(top, bottom);
    host.append(pass);
  }

  function renderSchedule() {
    const s = S.schedule;
    const on = s && ["pending", "armed", "interrupted"].includes(s.state);
    $("scheduleBanner").hidden = !on;
    if (!on) return;
    if (s.state === "interrupted") {
      $("scheduleText").textContent = "Scheduled start didn’t run";
      $("scheduleSub").textContent = s.error || "";
      $("cancelScheduleBtn").textContent = "Dismiss";
    } else {
      $("scheduleText").textContent = `Starts ${U.fmtClockDhaka12(s.targetDhakaMs, false)} · ${s.booking.dryRun ? "practice" : "live"}`;
      $("scheduleSub").textContent = `${s.booking.from} → ${s.booking.to} · ${prettyDate(s.booking.date)} · ${s.booking.class1} · ${s.state === "armed" ? "counting down on the railway page" : `in ${U.fmtDuration(s.startAt - Date.now())}`}`;
      $("cancelScheduleBtn").textContent = "Cancel";
    }
  }

  function renderSync() {
    const t = S.timeSync;
    if (!t) return;
    const off = Math.abs(t.offsetMs) < 100 ? "matches" : `is ${(Math.abs(t.offsetMs) / 1000).toFixed(2)} s ${t.offsetMs > 0 ? "behind" : "ahead"}`;
    const line = `Using ${t.source}: your phone ${off} (±${t.uncertaintyMs} ms).`;
    $("syncStatus").textContent = line;
    const parts = [line];
    if (t.railway) parts.push(`Railway server: ${signed(t.railway.offsetMs)} ±${t.railway.uncertaintyMs} ms.`);
    if (t.ntp) parts.push(`Internet time: ${signed(t.ntp.offsetMs)} ±${t.ntp.uncertaintyMs} ms.`);
    $("syncDetail").textContent = parts.join(" ");
  }
  const signed = (ms) => `${ms >= 0 ? "+" : "−"}${(Math.abs(ms) / 1000).toFixed(3)} s`;

  function renderPerms() {
    const st = S.status;
    if (!st) { $("permNotif").textContent = "Only available in the Android app."; $("permAlarm").textContent = ""; return; }
    $("permNotif").textContent = st.notifications ? "On — you’ll be alerted when the booking needs you." : "Off — you won’t hear when it’s your turn.";
    $("permNotifBtn").hidden = !!st.notifications;
    $("permAlarm").textContent = st.exactAlarms ? "On — the phone wakes on time for a scheduled start." : "Off — a scheduled start may be late. Tap Allow.";
    $("permAlarmBtn").hidden = !!st.exactAlarms;
  }

  function updateAwake() {
    const run = (S.site && S.site.run) || {};
    const on = !!(run.running || run.armed || (S.schedule && ["pending", "armed"].includes(S.schedule.state)));
    if (on !== S.awake) { S.awake = on; Native.call("keepAwake", { on }); }
  }

  // ============================================================ settings form
  const fields = () => document.querySelectorAll("[data-key]");
  function setSeg(seg, value) {
    seg.querySelectorAll("button[data-value]").forEach((b) => {
      b.setAttribute("role", "radio");
      b.setAttribute("aria-checked", String(b.dataset.value === String(value)));
    });
  }
  function writeForm(b) {
    for (const f of fields()) {
      if (f === document.activeElement) continue;
      const k = f.dataset.key, v = b[k];
      if (f.classList.contains("seg")) setSeg(f, v);
      else if (f.type === "checkbox") f.checked = !!v;
      else if (k === "startTime") f.value = U.formatPickerTime(v);
      else f.value = v ?? "";
    }
    $("seatsVal").textContent = b.seats;
    $("dateText").textContent = b.date ? prettyDate(b.date) : "Pick a date";
    $("dryLabel").textContent = b.dryRun ? "Dry-run on" : "Live booking";
    document.querySelectorAll(".chip[data-days]").forEach((c) => c.classList.toggle("on", U.dhakaISODate(+c.dataset.days) === b.date));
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
  /** The same setting can appear twice (e.g. Dry-run on Home and in Settings). */
  function syncTwins(src) {
    for (const f of fields()) {
      if (f === src || f.dataset.key !== src.dataset.key) continue;
      if (f.type === "checkbox") f.checked = src.checked; else if (!f.classList.contains("seg")) f.value = src.value;
    }
  }
  let saveTimer = null;
  const scheduleSave = () => { clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 300); };
  async function saveNow() {
    clearTimeout(saveTimer);
    S.booking = readForm();
    await Native.storage.set({ booking: S.booking, settingsVersion: 2 });
    writeForm(S.booking);
    renderTrains();
  }

  function fillClassSelects() {
    for (const [id, first] of [["class1", "Choose class"], ["class2", "None"]]) {
      const sel = $(id);
      sel.replaceChildren(new Option(first, ""));
      for (const c of SITE.classes) sel.append(new Option(id === "class1" ? c.label : `${c.label} (${c.value})`, c.value));
    }
  }

  function requireFields(b, keys) {
    const names = { from: "From", to: "To", date: "Date", class1: "Class" };
    document.querySelectorAll(".invalid").forEach((x) => x.classList.remove("invalid"));
    const missing = keys.filter((k) => !b[k]);
    missing.forEach((k) => { const f = $(k); if (f) (f.closest(".pill-field, .glass-field") || f).classList.add("invalid"); });
    if (missing.length) { showScreen("home"); toast(`Please fill in: ${missing.map((k) => names[k]).join(", ")}.`, "error"); return false; }
    if (U.norm(b.from) === U.norm(b.to)) { showScreen("home"); toast("From and To are the same station.", "error"); return false; }
    return true;
  }

  // ============================================================== actions
  async function search(e) {
    if (e) e.preventDefault();
    await saveNow();
    const b = S.booking;
    if (!requireFields(b, ["from", "to", "date", "class1"])) return;
    S.connected = false;
    await Native.call("navigate", { url: U.searchUrl(b) });
    showScreen("trains");
    renderDateStrip();
    renderTrains();
  }

  async function bookOne(train, cls) {
    await saveNow();
    if (S.site && S.site.run && S.site.run.running) return toast("A booking is already running.", "error");
    const reply = await cmd("BOOK", { booking: S.booking, train: train.number || train.name, cls: cls.cls });
    if (!reply.ok) return toast(reply.note || "Could not start.", "error");
    S.attn = null; renderAttention();
    showScreen("live");
    toast(S.booking.dryRun ? "Practice run — I’ll stop before CONTINUE PURCHASE." : "Booking — I’ll ask once, then take you to the OTP.", "ok");
  }

  async function autoBook() {
    await saveNow();
    if (!S.booking.class1) return toast("Choose a class first.", "error");
    const reply = await cmd("START", { booking: S.booking });
    if (!reply.ok) return toast(reply.note || "Could not start.", "error");
    S.attn = null; renderAttention();
    showScreen("live");
  }

  async function stopAll() {
    if (S.watch) await stopWatch(true);
    const page = pageNow();
    const p = S.panel || {};
    const holding = (page && (page.otpOpen || page.seatMapOpen)) || /handed over|otp|seats selected|confirm|continu/i.test(p.step || "");
    if (holding && !window.confirm("Cancel this purchase?\n\nI’ll stop and release the seats held on the railway page.")) return;
    if (S.schedule && ["pending", "armed"].includes(S.schedule.state)) await clearSchedule(true);
    S.attn = null; renderAttention();
    const r = await route({ type: "CANCEL_SESSION" }, 15000);
    if (!r || r.ok === false) { await cmd("STOP"); return toast((r && r.note) || "Stopped.", "error"); }
    toast(r.note, r.released ? "ok" : "");
    if (holding) setTimeout(showSite, 1200); // so you can see (and confirm) the cancel on the site
  }

  // ---- sign in: fills the official login form in the railway page ----
  function signinStatus(text, kind = "") { const st = $("signinStatus"); st.textContent = text; st.className = `status ${kind}`; }
  async function openSignin(message, kind) {
    const data = await Native.storage.get("rememberedUser");
    $("loginUser").value = data.rememberedUser || "";
    $("rememberUser").checked = !!data.rememberedUser;
    $("loginPass").value = "";
    $("loginPass").type = "password";
    $("pwToggle").textContent = "Show";
    signinStatus(typeof message === "string" ? message : "", kind || "");
    $("signinSheet").hidden = false;
    ($("loginUser").value ? $("loginPass") : $("loginUser")).focus();
  }
  function closeSignin() { $("loginPass").value = ""; $("signinSheet").hidden = true; }

  async function submitSignin(e) {
    e.preventDefault();
    const user = $("loginUser").value.trim().replace(/[\s-]/g, "");
    let pass = $("loginPass").value;
    if (!user || !pass) return signinStatus("Enter your mobile number and password.", "error");
    if (/^\d+$/.test(user) && !/^(?:\+?88)?01\d{9}$/.test(user)) return signinStatus("That doesn’t look like a Bangladeshi mobile number (01XXXXXXXXX).", "error");
    if ($("rememberUser").checked) await Native.storage.set({ rememberedUser: user });
    else await Native.storage.remove("rememberedUser");

    const btn = $("signinSubmit");
    btn.disabled = true;
    try {
      const wasOnResults = !!(pageNow() && pageNow().onResults);
      if (!(pageNow() && pageNow().loginForm)) {
        signinStatus("Opening the railway login page…");
        S.connected = false;
        await Native.call("navigate", { url: LOGIN_URL });
      }
      const page = await waitPage((p) => p.loginForm || p.signedIn === true || !p.path.toLowerCase().includes("/login"), 20000);
      if (!page) return signinStatus("The login page didn’t load. Check your connection and try again.", "error");
      if (!page.loginForm) {
        pass = ""; $("loginPass").value = "";
        signinStatus("You’re already signed in. ✓", "ok");
        setTimeout(closeSignin, 900);
        return;
      }
      signinStatus("Signing in…");
      const replyP = cmd("LOGIN", { username: user, password: pass }, 20000);
      pass = ""; $("loginPass").value = ""; // the app keeps no copy
      const navigated = waitPage((p) => !p.loginForm && !p.path.toLowerCase().includes("/login"), 20000).then((p) => p && { ok: true });
      const reply = await Promise.race([replyP.then((r) => (r.timeout ? navigated : r)), navigated])
        || { ok: false, state: "needs-user", note: "No answer from the site yet — check the railway page." };
      if (reply.ok) {
        S.login = { wasOnResults, status: "" };
        signinStatus("Signed in. ✓", "ok");
        setTimeout(signedIn, 700);
      } else if (reply.state === "captcha") {
        // Cloudflare's "Verify you are human": you tick it on the real page.
        S.login = { wasOnResults, status: "Tick “Verify you are human” above — I’ll press LOGIN for you", at: Date.now() };
        closeSignin();
        Native.call("siteStatus", { text: S.login.status });
        showSite();
        toast("Tick “Verify you are human” on the railway page. I’ll sign you in as soon as it’s accepted.");
      } else if (reply.state === "needs-user") {
        signinStatus(reply.note, "warn");
        setTimeout(() => { closeSignin(); showSite(); }, 1600);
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
    const ctx = S.login;
    S.login = null;
    closeSignin();
    Native.call("showApp");
    toast("Signed in to Bangladesh Railway. ✓", "ok");
    const b = S.booking;
    if (ctx.wasOnResults && b.from && b.to && b.date && b.class1) { S.connected = false; Native.call("navigate", { url: U.searchUrl(b) }); }
    renderLive();
  }

  /** Results pushed by the page after the human check. */
  function onLoginEvent(r) {
    if (!S.login) return;
    if (r.state === "verifying") { S.login.status = "Verified ✓ — signing in…"; Native.call("siteStatus", { text: S.login.status }); return; }
    if (r.ok) return signedIn();
    S.login = null;
    Native.call("showApp");
    openSignin(r.note || "Sign-in didn’t finish.", r.state === "needs-user" ? "warn" : "error");
    renderLive();
  }

  // ---- OTP: you type the SMS code here; the page fills its own boxes and presses Verify ----
  async function openOtp() {
    showScreen("live");
    Native.call("showApp");
    $("otpInput").value = "";
    otpStatus("");
    S.otpLength = null;
    Native.call("notify", { title: "Enter your OTP", message: "Seats are held. Type the SMS code in the helper." });
    setTimeout(() => { $("otpInput").focus(); $("otpCard").scrollIntoView({ block: "center" }); }, 150);
    const info = await cmd("OTP_INFO");
    if (info && info.length) {
      S.otpLength = info.length;
      $("otpInput").maxLength = info.length;
      $("otpInput").placeholder = "•".repeat(info.length);
    }
    $("otpResendBtn").disabled = !(info && info.canResend);
  }
  function otpStatus(text, kind = "") { const st = $("otpStatus"); st.textContent = text; st.className = `status ${kind}`; }

  async function verifyOtp() {
    const input = $("otpInput");
    const code = input.value.replace(/\D/g, "");
    if (!code) return otpStatus("Enter the code from the SMS.", "error");
    if (S.otpLength && code.length !== S.otpLength) return otpStatus(`Enter all ${S.otpLength} digits.`, "error");
    if (S.otpBusy) return;
    S.otpBusy = true;
    $("otpVerifyBtn").disabled = true;
    otpStatus("Verifying…");
    try {
      const r = await cmd("OTP_SUBMIT", { code }, 20000);
      input.value = "";
      if (r.ok) {
        otpStatus("Code accepted ✓ Complete the payment on the railway page.", "ok");
        toast("OTP accepted. Payment is on the railway page — over to you.", "ok");
        setTimeout(showSite, 900);
      } else if (r.state === "needs-user") {
        otpStatus(r.note, "warn");
      } else {
        otpStatus(r.note || "That didn’t work. Try again.", "error");
        input.focus();
      }
    } finally {
      S.otpBusy = false;
      $("otpVerifyBtn").disabled = false;
    }
  }

  // ---- clock sync ----
  async function doSync(quiet) {
    $("syncBtn").disabled = true;
    $("syncDetail").textContent = "Syncing with the railway server and internet time…";
    try {
      const r = await Native.call("timeSync", null, 40000);
      let pick = null;
      if (r && r.railway && r.railway.uncertaintyMs <= 300) pick = { offsetMs: r.railway.offsetMs, uncertaintyMs: r.railway.uncertaintyMs, source: "the railway server clock" };
      else if (r && r.ntp) pick = { offsetMs: r.ntp.offsetMs, uncertaintyMs: r.ntp.uncertaintyMs, source: `internet time (${r.ntp.host})` };
      else if (r && r.railway) pick = { offsetMs: r.railway.offsetMs, uncertaintyMs: r.railway.uncertaintyMs, source: "the railway server clock" };
      if (!pick) {
        $("syncDetail").textContent = "Sync failed — the phone clock will be used.";
        if (!quiet) toast(`Clock sync failed${r && r.errors && r.errors.length ? `: ${r.errors.join("; ")}` : "."}`, "error");
        return null;
      }
      S.timeSync = { ...pick, ntp: r.ntp || null, railway: r.railway || null, syncedAt: Date.now() };
      await Native.storage.set({ timeSync: S.timeSync });
      renderSync();
      if (!quiet) toast(`Clock synced with ${pick.source}.`, "ok");
      return S.timeSync;
    } finally {
      $("syncBtn").disabled = false;
    }
  }

  // ---- scheduled auto-book ----
  async function setSchedule(s) {
    S.schedule = s;
    await Native.storage.set({ schedule: s });
    renderSchedule(); renderLive(); updateAwake();
  }
  async function clearSchedule(disarmPage) {
    const s = S.schedule;
    if (disarmPage && s && s.state === "armed") await route({ type: "DISARM", scheduleId: s.id }, 5000);
    S.schedule = null;
    await Native.storage.remove("schedule");
    await Native.call("cancelAlarm");
    renderSchedule(); renderLive(); updateAwake();
  }
  async function interruptSchedule(why) {
    await setSchedule({ ...S.schedule, state: "interrupted", error: why });
    await Native.call("cancelAlarm");
    Native.call("notify", { title: "Scheduled auto-book didn’t start", message: why });
  }

  async function scheduleAuto() {
    await saveNow();
    const b = S.booking;
    if (!requireFields(b, ["from", "to", "date", "class1"])) return;
    const t = U.parsePickerTime($("startTime").value);
    if (!t) { ($("startTime").closest(".glass-field") || $("startTime")).classList.add("invalid"); return toast("Enter a start time like 08:00:00 AM.", "error"); }
    $("scheduleBtn").disabled = true;
    try {
      toast("Syncing the clock…");
      const sync = await doSync(true);
      const offsetMs = sync ? sync.offsetMs : 0;
      const targetDhakaMs = U.nextDhakaTime(t, Date.now() + offsetMs);
      const startAt = targetDhakaMs - offsetMs;
      if (startAt - Date.now() < 5000) return toast("Pick a start time at least a few seconds away.", "error");
      await setSchedule({
        id: rid(), state: "pending", createdAt: Date.now(),
        booking: { ...b, startMode: "scheduled" }, startAt, targetDhakaMs, offsetMs,
        clock: sync ? sync.source : "the phone clock"
      });
      if (startAt - Date.now() > WAKE_LEAD_MS + 5000) {
        const alarm = await Native.call("setAlarm", { at: startAt - WAKE_LEAD_MS });
        if (alarm && alarm.exact === false) toast("Scheduled, but exact alarms are off — allow them in Settings so the phone wakes on time.", "error");
      }
      // Open the train list now so it's ready (and you can check you're signed in).
      const page = pageNow();
      if (!(page && page.onResults)) { S.connected = false; await Native.call("navigate", { url: U.searchUrl(b) }); }
      toast(`Auto-book set for ${U.fmtClockDhaka12(targetDhakaMs, false)} Dhaka (in ${U.fmtDuration(startAt - Date.now())}).`, "ok");
    } finally {
      $("scheduleBtn").disabled = false;
    }
  }

  async function arm() {
    if (S.arming || !S.schedule) return;
    S.arming = true;
    try {
      const s = S.schedule;
      const page = pageNow();
      if (!page || !page.onResults) {
        if (Date.now() - S.armNavAt > 15000) {
          S.armNavAt = Date.now();
          S.connected = false;
          await Native.call("navigate", { url: U.searchUrl(s.booking) });
        }
        return; // try again on the next tick, once the train list is up
      }
      const r = await route({ type: "ARM", scheduleId: s.id, booking: s.booking, startAt: s.startAt, offsetMs: s.offsetMs }, 8000);
      if (r && r.ok) {
        await setSchedule({ ...s, state: "armed", armedAt: Date.now() });
        showScreen("live");
      } else if (Date.now() > s.startAt) {
        await interruptSchedule(`The railway page refused to start: ${(r && r.note) || "no answer"}.`);
      }
    } finally {
      S.arming = false;
    }
  }

  function tick() {
    const s = S.schedule;
    renderSchedule();
    if (!s) return;
    const now = Date.now();
    const run = (S.site && S.site.run) || {};
    if (s.state === "pending") {
      if (now > s.startAt + LATE_MS) { interruptSchedule("The start time passed while the phone was asleep or the app was closed."); return; }
      if (now >= s.startAt - ARM_LEAD_MS) arm();
    } else if (s.state === "armed") {
      if (S.connected && !run.armed && !run.running && now - (s.armedAt || 0) > 4000) {
        if (now < s.startAt - 1500) setSchedule({ ...s, state: "pending" }).then(arm); // the page reloaded: arm it again
        else if (now > s.startAt + LATE_MS) setSchedule({ ...s, state: "started" });
      }
    }
  }

  // ---- passengers: saved list, each with an on/off switch; optional auto-fill ----
  const PAX_KEY = "passengerProfiles";
  const PAX_AUTO_KEY = "paxAutoFill";
  const PAX_MAX = 10;
  const PAX_FIELDS = [
    { key: "name", label: "Full name", type: "text", wide: true, placeholder: "As on your ID" },
    { key: "passengerType", label: "Type", options: [["adult", "Adult"], ["child", "Child"]] },
    { key: "gender", label: "Gender", options: [["", "—"], ["Male", "Male"], ["Female", "Female"], ["Other", "Other"]] },
    { key: "age", label: "Age", type: "number" },
    { key: "mobile", label: "Mobile (optional)", type: "tel", placeholder: "01XXXXXXXXX" },
    { key: "idType", label: "ID type", options: [["", "—"], ["NID", "NID"], ["Birth Registration", "Birth Registration"], ["Passport", "Passport"]] },
    { key: "idNumber", label: "ID number", type: "text" }
  ];
  const pax = { list: [], auto: false, filledKey: null };
  const paxStatus = (t) => { $("paxStatus").textContent = t; };
  const paxSelected = () => pax.list.filter((p) => p.use !== false && String(p.name || "").trim());

  function paxRead() {
    document.querySelectorAll("[data-pax]").forEach((f) => {
      const [i, k] = f.dataset.pax.split(":");
      if (!pax.list[i]) return;
      pax.list[i][k] = f.type === "checkbox" ? f.checked : f.value.trim();
    });
  }
  function paxRender() {
    const host = $("paxCards");
    host.replaceChildren();
    pax.list.forEach((p, i) => {
      const card = el("section", `card pax${p.use === false ? " off" : ""}`);
      const head = el("div", "pax-head");
      const use = el("input"); use.type = "checkbox"; use.className = "switch"; use.checked = p.use !== false;
      use.dataset.pax = `${i}:use`; use.setAttribute("aria-label", `Use passenger ${i + 1}`);
      use.addEventListener("change", () => { paxSave(); paxRender(); });
      const del = el("button", "pax-del", "×"); del.type = "button"; del.setAttribute("aria-label", `Delete passenger ${i + 1}`);
      del.onclick = () => { paxRead(); pax.list.splice(i, 1); paxRender(); paxSave(); };
      head.append(el("h3", "", String(p.name || "").trim() || `Passenger ${i + 1}`), el("span", "use", p.use === false ? "Off" : "Auto-fill"), use, del);
      card.append(head);
      const grid = el("div", "grid2");
      for (const f of PAX_FIELDS) {
        const wrap = el("label", "field", f.label);
        if (f.wide) wrap.style.gridColumn = "1 / -1";
        let input;
        if (f.options) { input = el("select"); for (const [v, t] of f.options) input.append(new Option(t, v)); }
        else { input = el("input"); input.type = f.type; input.autocomplete = "off"; if (f.placeholder) input.placeholder = f.placeholder; if (f.type === "number") { input.min = 1; input.max = 120; input.inputMode = "numeric"; } }
        input.dataset.pax = `${i}:${f.key}`;
        input.value = p[f.key] ?? (f.key === "passengerType" ? "adult" : "");
        input.addEventListener("change", () => { paxSave(); if (f.key === "name") head.querySelector("h3").textContent = input.value.trim() || `Passenger ${i + 1}`; });
        wrap.append(input);
        grid.append(wrap);
      }
      card.append(grid);
      host.append(card);
    });
    if (!pax.list.length) {
      const empty = el("div", "card"); empty.append(el("p", "small muted", "No saved passengers yet. Add the people you usually travel with."));
      host.append(empty);
    }
    $("paxAddBtn").disabled = pax.list.length >= PAX_MAX;
    $("paxAuto").checked = pax.auto;
  }
  function paxValidate(list) {
    for (const [i, p] of list.entries()) {
      if (p.age && (!/^\d{1,3}$/.test(p.age) || +p.age < 1 || +p.age > 120)) return `Passenger ${i + 1}: age must be 1–120.`;
      if (p.mobile && !/^\+?\d{10,14}$/.test(p.mobile.replace(/[\s-]/g, ""))) return `Passenger ${i + 1}: mobile number looks wrong.`;
    }
    return null;
  }
  async function paxSave() {
    paxRead();
    const err = paxValidate(pax.list);
    if (err) { paxStatus(err); return false; }
    await Native.storage.set({ [PAX_KEY]: pax.list });
    const n = paxSelected().length;
    paxStatus(n > 4 ? `${n} passengers are switched on — only the first 4 are used.` : `Saved on this phone. ${n} switched on for filling.`);
    return true;
  }
  /** Fill the railway form. auto=true: only empty passenger blocks, triggered by the page. */
  async function paxFill(auto = false) {
    if (!(await paxSave())) return null;
    const page = pageNow();
    let list = paxSelected();
    if (!list.length) { if (!auto) paxStatus("Switch on at least one passenger with a full name."); return null; }
    if (auto && page && page.passengerForm) list = list.slice(0, Math.max(1, page.passengerForm.empty));
    const reply = await cmd("PASSENGERS", { profiles: list.slice(0, 4), onlyEmpty: auto });
    const note = reply.note || "No passenger fields found — open the passenger-details page first.";
    paxStatus(note);
    if (auto) {
      toast(reply.ok ? `Passenger form auto-filled. ${note}` : `Auto-fill: ${note}`, reply.ok ? "ok" : "error");
      if (reply.ok) Native.call("notify", { title: "Passenger form filled", message: "Check every value on the railway page before you continue." });
    } else if (reply.ok) showSite();
    return reply;
  }
  /** Called on every page update: fill once per passenger page when auto-fill is on. */
  function maybeAutoFill() {
    const page = pageNow();
    if (!pax.auto || !page || !page.passengerForm) return;
    const f = page.passengerForm;
    if (!f.slots || !f.empty || page.loginForm || page.onResults || page.otpOpen) return;
    const key = `${page.url}#${f.slots}`;
    if (pax.filledKey === key) return;
    pax.filledKey = key;
    setTimeout(() => paxFill(true), 400); // let the site finish drawing the form
  }
  async function paxInit() {
    const data = await Native.storage.get([PAX_KEY, PAX_AUTO_KEY]);
    pax.list = Array.isArray(data[PAX_KEY]) ? data[PAX_KEY].slice(0, PAX_MAX).map((p) => (p && typeof p === "object" ? p : {})) : [];
    pax.auto = !!data[PAX_AUTO_KEY];
    paxRender();
    $("paxAuto").addEventListener("change", async () => {
      pax.auto = $("paxAuto").checked;
      pax.filledKey = null;
      await Native.storage.set({ [PAX_AUTO_KEY]: pax.auto });
      toast(pax.auto ? "Auto-fill on: the passenger form fills itself when it appears." : "Auto-fill off.", "ok");
      maybeAutoFill();
    });
    $("paxAddBtn").addEventListener("click", () => {
      paxRead();
      if (pax.list.length >= PAX_MAX) return;
      pax.list.push({ use: true, passengerType: "adult" });
      paxRender();
      const inputs = $("paxCards").querySelectorAll("[data-pax$=':name']");
      if (inputs.length) inputs[inputs.length - 1].focus();
    });
    $("paxFillBtn").addEventListener("click", () => paxFill(false));
    $("paxClearBtn").addEventListener("click", async () => {
      if (!window.confirm("Delete all saved passengers from this phone?")) return;
      await Native.storage.remove(PAX_KEY);
      pax.list = []; paxRender();
      paxStatus("Saved passengers deleted.");
    });
  }

  // ---- keep retrying until seats appear ----
  const WATCH_DONE = /^(Dry-run complete|Confirm to continue|Handed over|OTP|Stopped|Purchase cancelled|Error|Continuing|Selecting seats|Checking coaches|Opening)/i;
  async function startWatch() {
    await saveNow();
    const b = S.booking;
    if (!requireFields(b, ["from", "to", "date", "class1"])) { $("watchToggle").checked = false; return; }
    if (S.site && S.site.run && S.site.run.running) { $("watchToggle").checked = false; return toast("A booking is already running.", "error"); }
    S.watch = { since: Date.now(), lostAt: 0, idleAt: 0, restarts: 0 };
    renderWatch();
    let page = pageNow();
    if (!(page && page.onResults)) {
      S.connected = false;
      await Native.call("navigate", { url: U.searchUrl(b) });
      page = await waitPage((p) => p.onResults, 25000);
    }
    if (!S.watch) return; // unticked meanwhile
    if (!page) { $("watchToggle").checked = false; S.watch = null; renderWatch(); return toast("The train list didn’t load. Check you’re signed in, then try again.", "error"); }
    const r = await cmd("START", { booking: { ...b, watch: true } });
    if (!r.ok) { S.watch = null; $("watchToggle").checked = false; renderWatch(); return toast(r.note || "Could not start watching.", "error"); }
    toast(`Watching: refreshing every ${b.watchEvery} s until seats appear.`, "ok");
  }
  async function stopWatch(silent) {
    if (!S.watch) return;
    S.watch = null;
    renderWatch();
    const run = (S.site && S.site.run) || {};
    const p = S.panel || {};
    if (run.running && /^(Watching|Waiting|Refreshing)/i.test(p.step || "")) await cmd("STOP");
    if (!silent) toast("Stopped watching.", "ok");
  }
  function renderWatch() {
    const on = !!S.watch;
    $("watchToggle").checked = on;
    $("watchCard").classList.toggle("on", on);
    const p = S.panel || {};
    $("watchStatus").textContent = on
      ? `${/^Watching/.test(p.step || "") ? p.step : "Starting…"}${p.timer && /CHECK/.test(p.timer.label) ? ` · next in ${p.timer.value}` : ""}`
      : "Minimum 3 seconds. Uses your Home search, class and seat count.";
  }
  /** Keeps a watch alive across page reloads that fail, and ends it when booking takes over. */
  function watchTick() {
    const w = S.watch;
    if (!w) return;
    const now = Date.now();
    const run = (S.site && S.site.run) || {};
    const step = (S.panel && S.panel.step) || "";
    if (!S.connected) {
      if (!w.lostAt) w.lostAt = now;
      if (now - w.lostAt > 20000) { w.lostAt = now; Native.call("reloadSite"); } // the refresh failed to load
      return;
    }
    w.lostAt = 0;
    if (run.running) { w.idleAt = 0; return; }
    if (WATCH_DONE.test(step) && now - w.since > 3000) { S.watch = null; renderWatch(); return; } // seats found / stopped
    if (!w.idleAt) w.idleAt = now;
    if (now - w.idleAt > 8000 && w.restarts < 50) { // the page came back without resuming: start again
      w.idleAt = now; w.restarts++;
      cmd("START", { booking: { ...S.booking, watch: true } });
    }
  }

  // ================================================================ init
  function greet() {
    const h = new Date(Date.now() + U.DHAKA_OFFSET_MS).getUTCHours();
    $("helloLine").textContent = h < 12 ? "Good morning!" : h < 17 ? "Good afternoon!" : "Good evening!";
  }

  function startClock() {
    setInterval(() => {
      const off = S.timeSync ? S.timeSync.offsetMs : 0;
      $("clockPill").textContent = U.fmtClockDhaka12(Date.now() + off, false);
    }, 250);
    setInterval(tick, 500);
    setInterval(watchTick, 1000);
  }

  async function init() {
    fillClassSelects();
    greet();

    document.querySelectorAll("[data-go]").forEach((b) => b.addEventListener("click", () => {
      showScreen(b.dataset.go);
      if (b.dataset.go === "trains") { renderDateStrip(); renderTrains(); }
    }));

    for (const f of fields()) {
      if (f.classList.contains("seg")) {
        f.addEventListener("click", (e) => { const b = e.target.closest("button[data-value]"); if (b) { setSeg(f, b.dataset.value); saveNow(); } });
      } else {
        f.addEventListener(f.type === "checkbox" || f.tagName === "SELECT" || f.type === "date" ? "change" : "input", () => { syncTwins(f); scheduleSave(); });
      }
    }
    $("startTime").addEventListener("blur", () => {
      const t = U.parsePickerTime($("startTime").value);
      ($("startTime").closest(".glass-field") || $("startTime")).classList.toggle("invalid", !t && !!$("startTime").value);
      if (t) { $("startTime").value = U.formatPickerTime(t); saveNow(); }
    });
    document.querySelectorAll(".stepper button").forEach((b) => b.addEventListener("click", () => {
      S.booking.seats = U.clamp(S.booking.seats + Number(b.dataset.step), 1, 4);
      saveNow();
    }));
    document.querySelectorAll(".chip[data-days]").forEach((c) => c.addEventListener("click", () => {
      $("date").value = U.dhakaISODate(+c.dataset.days);
      saveNow();
    }));
    $("date").min = U.dhakaISODate(0);
    $("date").max = U.dhakaISODate(30);
    $("swapBtn").addEventListener("click", () => { [$("from").value, $("to").value] = [$("to").value, $("from").value]; saveNow(); });
    $("searchForm").addEventListener("submit", search);

    $("timeFilter").addEventListener("click", (e) => { const b = e.target.closest("button[data-value]"); if (b) setFilter(b.dataset.value); });
    $("refreshBtn").addEventListener("click", () => { S.connected = false; Native.call("reloadSite"); renderTrains(); });
    $("autoBtn").addEventListener("click", autoBook);
    $("watchToggle").addEventListener("change", () => ($("watchToggle").checked ? startWatch() : stopWatch()));

    $("livePrimary").addEventListener("click", async () => {
      $("livePrimary").hidden = true;
      const r = await cmd("PRIMARY");
      if (!r.ok) toast("That step is no longer waiting.", "error");
    });
    $("liveStop").addEventListener("click", stopAll);
    $("liveShowSite").addEventListener("click", showSite);
    $("liveSiteBtn").addEventListener("click", showSite);
    $("goOtpBtn").addEventListener("click", async () => { await showSite(); cmd("FOCUS_OTP"); });
    $("otpVerifyBtn").addEventListener("click", verifyOtp);
    $("otpInput").addEventListener("input", () => {
      const v = $("otpInput").value.replace(/\D/g, "");
      if ($("otpInput").value !== v) $("otpInput").value = v;
      if (S.otpLength && v.length === S.otpLength) verifyOtp(); // pasted from the SMS suggestion
    });
    $("otpInput").addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); verifyOtp(); } });
    $("otpResendBtn").addEventListener("click", async () => {
      const r = await cmd("OTP_RESEND");
      toast(r.note || (r.ok ? "New code requested." : "Resend isn’t available yet."), r.ok ? "ok" : "error");
      $("otpResendBtn").disabled = true;
      setTimeout(async () => { const i = await cmd("OTP_INFO"); $("otpResendBtn").disabled = !(i && i.canResend); }, 30000);
    });
    $("printBtn").addEventListener("click", () => Native.call("printSite"));
    $("attnSiteBtn").addEventListener("click", showSite);
    $("attnDismiss").addEventListener("click", () => { S.attn = null; renderAttention(); });
    $("openSiteBtn").addEventListener("click", showSite);

    $("signinBtn").addEventListener("click", openSignin);
    $("signinForm").addEventListener("submit", submitSignin);
    $("signinCancel").addEventListener("click", closeSignin);
    $("signinSheet").addEventListener("click", (e) => { if (e.target === $("signinSheet")) closeSignin(); });
    $("signinSiteBtn").addEventListener("click", async () => { closeSignin(); S.connected = false; await Native.call("navigate", { url: LOGIN_URL }); showSite(); });
    $("pwToggle").addEventListener("click", () => {
      const show = $("loginPass").type === "password";
      $("loginPass").type = show ? "text" : "password";
      $("pwToggle").textContent = show ? "Hide" : "Show";
    });

    $("scheduleBtn").addEventListener("click", scheduleAuto);
    $("cancelScheduleBtn").addEventListener("click", async () => {
      const was = S.schedule && S.schedule.state;
      await clearSchedule(true);
      if (was !== "interrupted") toast("Scheduled auto-book cancelled.", "ok");
    });
    $("syncBtn").addEventListener("click", () => doSync(false));
    $("permNotifBtn").addEventListener("click", () => Native.call("requestNotifications"));
    $("permAlarmBtn").addEventListener("click", () => Native.call("openAlarmSettings"));
    $("batteryBtn").addEventListener("click", () => Native.call("openBatterySettings"));
    $("signOutBtn").addEventListener("click", async () => { S.connected = false; await Native.call("signOutSite"); toast("Signed out of the railway site.", "ok"); });
    $("clearLastBtn").addEventListener("click", async () => { await Native.storage.remove("lastRun"); renderLastRun(null); toast("Last booking record cleared.", "ok"); });

    Stations.bind($("from"), $("fromList"), () => saveNow());
    Stations.bind($("to"), $("toList"), () => saveNow());
    Stations.init().catch(() => {});

    const hello = await Native.call("hello");
    if (hello) {
      $("versionLine").textContent = `BD Rail Helper v${hello.version} · Android`;
      S.status = hello.status;
    }
    renderPerms();

    const data = await Native.storage.get(["booking", "lastRun", "timeSync", "schedule"]);
    S.booking = U.sanitizeBooking(data.booking || {});
    if (!S.booking.date || S.booking.date < U.dhakaISODate(0)) S.booking.date = U.dhakaISODate(0);
    writeForm(S.booking);
    renderLastRun(data.lastRun || null);
    S.timeSync = data.timeSync || null;
    renderSync();
    S.schedule = data.schedule || null;
    if (S.schedule && S.schedule.state === "armed") S.schedule.state = "pending"; // the page's countdown didn't survive an app restart
    if (S.schedule && S.schedule.state === "started") S.schedule = null;

    await paxInit();
    renderConn(); renderTrains(); renderLive(); renderSchedule();
    startClock();
    tick();
    if (hello && hello.woke) showScreen("live");
  }

  document.addEventListener("DOMContentLoaded", () => { init().catch((e) => { console.error(e); toast(String(e.message || e), "error"); }); });
})();
