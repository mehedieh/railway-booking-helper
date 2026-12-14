/*
 * Popup controller: form state, tabs, and the commands sent to the railway
 * tab / service worker. Settings are stored in chrome.storage.local
 * ("booking"); nothing leaves this computer except an optional time lookup.
 */
(function () {
  "use strict";
  const { SITE, U, Stations, PassengersUI } = window.BDR;
  const $ = (id) => document.getElementById(id);
  const fields = () => document.querySelectorAll("[data-key]");

  let booking = U.sanitizeBooking({});
  let timeSync = null;

  // ================================================================ helpers
  function toast(text, kind = "") {
    const el = $("msg");
    el.textContent = text;
    el.className = `toast ${kind}`;
    el.hidden = !text;
    clearTimeout(toast.t);
    if (text && kind !== "error") toast.t = setTimeout(() => { el.hidden = true; }, 9000);
  }

  const isRailway = (tab) => !!tab && typeof tab.url === "string" && tab.url.startsWith(SITE.origin + "/");

  async function activeTab() {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab || null;
  }
  async function railwayTab() {
    const tab = await activeTab();
    return isRailway(tab) ? tab : null;
  }
  async function send(tabId, msg) {
    try { return await chrome.tabs.sendMessage(tabId, msg); }
    catch (_) { return null; }
  }
  const NOT_REACHABLE = "Couldn’t reach the railway page. Reload that tab once (F5) — tabs opened before installing/updating the extension need it.";

  // ============================================================= form state
  function setSeg(seg, value) {
    seg.querySelectorAll("button[data-value]").forEach((b) => {
      b.setAttribute("role", "radio");
      b.setAttribute("aria-checked", String(b.dataset.value === String(value)));
    });
  }

  function writeForm(b) {
    for (const el of fields()) {
      const k = el.dataset.key, v = b[k];
      if (el.classList.contains("seg")) setSeg(el, v);
      else if (el.type === "checkbox") el.checked = !!v;
      else if (k === "startTime") el.value = U.formatPickerTime(v);
      else el.value = v ?? "";
    }
    syncVisibility();
  }

  function readForm() {
    const raw = { ...booking };
    for (const el of fields()) {
      const k = el.dataset.key;
      if (el.classList.contains("seg")) {
        const on = el.querySelector('button[aria-checked="true"]');
        if (on) raw[k] = on.dataset.value;
      } else if (el.type === "checkbox") raw[k] = el.checked;
      else raw[k] = el.value;
    }
    return U.sanitizeBooking(raw);
  }

  let saveTimer = null;
  function scheduleSave() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 250);
  }
  async function saveNow() {
    clearTimeout(saveTimer);
    booking = readForm();
    await chrome.storage.local.set({ booking, settingsVersion: 2 });
    syncVisibility();
    refreshStartLabel();
  }

  function syncVisibility() {
    const b = readFormLoose();
    $("seatNumbersField").hidden = b.seatPref !== "specific";
    $("fallbackField").hidden = b.seatPref === "any";
    $("scheduleFields").hidden = b.startMode !== "scheduled";
  }
  // Read only segmented values without sanitising (used before first save).
  function readFormLoose() {
    const out = {};
    document.querySelectorAll(".seg[data-key]").forEach((seg) => {
      const on = seg.querySelector('button[aria-checked="true"]');
      out[seg.dataset.key] = on ? on.dataset.value : booking[seg.dataset.key];
    });
    return out;
  }

  function refreshStartLabel() {
    const b = booking;
    const btn = $("startBtn");
    btn.textContent = b.startMode === "scheduled"
      ? `Schedule · ${U.formatPickerTime(b.startTime)}`
      : (b.dryRun ? "Start dry-run" : "Start booking");
  }

  function fillClassSelects() {
    for (const [id, first] of [["class1", "Choose class…"], ["class2", "None"]]) {
      const sel = $(id);
      sel.replaceChildren(new Option(first, ""));
      for (const c of SITE.classes) sel.append(new Option(`${c.label} (${c.value})`, c.value));
    }
  }

  function requireTrip(b, keys = ["from", "to", "date", "class1"]) {
    const names = { from: "From", to: "To", date: "Journey date", class1: "Class" };
    const missing = keys.filter((k) => !b[k]);
    document.querySelectorAll("input.invalid, select.invalid").forEach((el) => el.classList.remove("invalid"));
    missing.forEach((k) => $(k) && $(k).classList.add("invalid"));
    if (missing.length) { showTab("trip"); toast(`Please fill in: ${missing.map((k) => names[k]).join(", ")}.`, "error"); return false; }
    if (b.from && b.to && U.norm(b.from) === U.norm(b.to)) { showTab("trip"); toast("From and To are the same station.", "error"); return false; }
    return true;
  }

  // =================================================================== tabs
  function showTab(name) {
    document.querySelectorAll('[role="tab"]').forEach((t) => {
      const on = t.id === `tab-btn-${name}`;
      t.setAttribute("aria-selected", String(on));
      t.tabIndex = on ? 0 : -1;
      $(t.getAttribute("aria-controls")).hidden = !on;
    });
    chrome.storage.local.set({ popupTab: name });
  }

  function bindTabs() {
    const tabs = [...document.querySelectorAll('[role="tab"]')];
    tabs.forEach((t, i) => {
      t.addEventListener("click", () => showTab(t.id.replace("tab-btn-", "")));
      t.addEventListener("keydown", (e) => {
        if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
        const next = tabs[(i + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length];
        next.focus(); next.click();
      });
    });
  }

  // =============================================================== commands
  async function openSearch() {
    const b = readForm();
    if (!requireTrip(b)) return;
    await chrome.tabs.create({ url: U.searchUrl(b) });
  }

  async function fillPage() {
    const b = readForm();
    if (!requireTrip(b)) return;
    const tab = await railwayTab();
    if (!tab) return toast("Switch to the Bangladesh Railway tab first.", "error");
    toast("Filling the search form…");
    const reply = await send(tab.id, { type: "FILL_SEARCH_FORM", booking: b });
    if (!reply) return toast(NOT_REACHABLE, "error");
    const lines = reply.results.map((r) => `${r.ok ? "✓" : "!"} ${r.field}: ${r.note}`);
    const allOk = reply.results.every((r) => r.ok);
    toast(`${lines.join("\n")}\n\nCheck the values, then press Search on the page yourself.`, allOk ? "ok" : "error");
  }

  async function start() {
    await saveNow();
    const b = booking;
    if (!requireTrip(b, ["class1"])) return;
    const tab = await railwayTab();
    if (!tab) return toast("Open the railway train-list tab first (Trip → Open search page), then press Start.", "error");
    if (b.startMode === "scheduled") return schedule(tab, b);

    const reply = await send(tab.id, { type: "START_RUN", booking: b });
    if (!reply) return toast(NOT_REACHABLE, "error");
    if (!reply.ok) return toast(reply.note || "Could not start.", "error");
    toast(b.dryRun
      ? "Dry-run started. Follow the panel on the page — I’ll stop before CONTINUE PURCHASE."
      : "Started. I’ll ask you before CONTINUE PURCHASE and stop at the OTP window.", "ok");
    refreshStatus();
  }

  async function schedule(tab, b) {
    const btn = $("startBtn");
    btn.disabled = true;
    try {
      const ping = await send(tab.id, { type: "PING" });
      if (!ping) return toast(NOT_REACHABLE, "error");
      if (ping.running) return toast("A run is already in progress on that tab. Stop it first.", "error");
      let offsetMs = 0;
      const fresh = await doSync(true);
      if (fresh) offsetMs = fresh.offsetMs;
      else if (timeSync && Date.now() - timeSync.syncedAt < 6 * 3600_000) offsetMs = timeSync.offsetMs;
      const targetDhakaMs = U.nextDhakaTime(b.startTime, Date.now() + offsetMs);
      const startAt = targetDhakaMs - offsetMs; // device clock
      const reply = await chrome.runtime.sendMessage({ type: "REGISTER_SCHEDULE", booking: b, tabId: tab.id, startAt, targetDhakaMs, offsetMs });
      if (!reply || !reply.ok) return toast(reply?.note || "Could not register the schedule.", "error");
      const inMs = startAt - Date.now();
      toast(`Scheduled for ${U.fmtClockDhaka12(targetDhakaMs, false)} Dhaka (in ${U.fmtDuration(inMs)}). You can close this popup.`, "ok");
      refreshStatus();
    } finally { btn.disabled = false; }
  }

  /** Stop everything; on a held purchase this also releases the seats (asks first). */
  async function stop() {
    $("watchToggle").checked = false;
    await chrome.runtime.sendMessage({ type: "CANCEL_SCHEDULE" }).catch(() => null);
    const tabs = await chrome.tabs.query({ url: `${SITE.origin}/*` });
    const pings = await Promise.all(tabs.map((t) => send(t.id, { type: "PING" })));
    const holding = pings.some((p) => p && (p.otpOpen || p.seatMapOpen));
    if (holding && !confirm("Cancel this purchase?\n\nI’ll stop and release the seats held on the railway page.")) return;
    const replies = await Promise.all(tabs.map((t) => send(t.id, { type: "CANCEL_SESSION" })));
    const released = replies.find((r) => r && r.released);
    toast(released ? released.note : replies.some(Boolean) ? "Stopped." : "Nothing was running.", released ? "ok" : "ok");
    refreshStatus();
  }

  /** Keep retrying until seats appear: starts a watch run on the train-list tab. */
  async function toggleWatch() {
    const on = $("watchToggle").checked;
    if (!on) {
      const tabs = await chrome.tabs.query({ url: `${SITE.origin}/*` });
      await Promise.all(tabs.map((t) => send(t.id, { type: "STOP_RUN" })));
      toast("Stopped watching.", "ok");
      return refreshStatus();
    }
    await saveNow();
    const b = booking;
    if (!requireTrip(b)) { $("watchToggle").checked = false; return; }
    const tab = await railwayTab();
    if (!tab || !new URL(tab.url).pathname.startsWith(SITE.searchPath)) {
      $("watchToggle").checked = false;
      return toast("Open the train list first (Trip → Open search page), then tick this on that tab.", "error");
    }
    const reply = await send(tab.id, { type: "START_RUN", booking: { ...b, watch: true } });
    if (!reply) { $("watchToggle").checked = false; return toast(NOT_REACHABLE, "error"); }
    if (!reply.ok) { $("watchToggle").checked = false; return toast(reply.note || "Could not start watching.", "error"); }
    toast(`Watching: the page refreshes every ${b.watchEvery} s and books as soon as seats appear. You can close this popup.`, "ok");
    refreshStatus();
  }

  async function resetSession() {
    await chrome.runtime.sendMessage({ type: "CANCEL_SCHEDULE" }).catch(() => null);
    const tabs = await chrome.tabs.query({ url: `${SITE.origin}/*` });
    await Promise.all(tabs.map((t) => send(t.id, { type: "RESET_SESSION" })));
    await chrome.storage.local.remove("lastRun");
    renderLastRun(null);
    toast("Session reset. Your saved trip settings were kept.", "ok");
    refreshStatus();
  }

  // ============================================================ time sync
  async function doSync(quiet = false) {
    const btn = $("syncBtn"), status = $("syncStatus");
    btn.disabled = true; status.textContent = "Syncing…";
    try {
      timeSync = await U.syncDhakaTime();
      await chrome.storage.local.set({ timeSync });
      renderSync();
      if (!quiet) toast(`Clock synced via ${timeSync.source}. Your device is ${describeOffset(timeSync.offsetMs)}.`, "ok");
      return timeSync;
    } catch (e) {
      status.textContent = "Sync failed — the device clock will be used.";
      if (!quiet) toast(`Time sync failed: ${e.message}`, "error");
      return null;
    } finally { btn.disabled = false; }
  }
  function describeOffset(ms) {
    const a = Math.abs(ms);
    if (a < 150) return "in sync";
    return `${(a / 1000).toFixed(2)} s ${ms > 0 ? "behind" : "ahead"}`;
  }
  function renderSync() {
    if (!timeSync) return;
    const age = Date.now() - timeSync.syncedAt;
    $("syncStatus").textContent = age < 6 * 3600_000
      ? `Synced via ${timeSync.source} · device ${describeOffset(timeSync.offsetMs)} · ±${timeSync.uncertaintyMs} ms`
      : "Last sync is old — sync again before scheduling.";
  }

  // ============================================================ status
  async function refreshStatus() {
    const pill = $("statusPill");
    const { schedule } = (await chrome.runtime.sendMessage({ type: "GET_SCHEDULE" }).catch(() => null)) || {};
    const banner = $("scheduleBanner");
    banner.classList.remove("warn");
    if (schedule && (schedule.state === "pending" || schedule.state === "armed")) {
      banner.hidden = false;
      $("scheduleText").textContent = `Starts at ${U.fmtClockDhaka12(schedule.targetDhakaMs, false)} Dhaka · ${schedule.booking.dryRun ? "dry-run" : "live"}`;
      $("cancelScheduleBtn").textContent = "Cancel";
      pill.dataset.state = "scheduled"; pill.textContent = "Scheduled";
      return;
    }
    if (schedule && schedule.state === "interrupted") {
      banner.hidden = false; banner.classList.add("warn");
      $("scheduleText").textContent = `Schedule interrupted: ${schedule.error || "unknown reason"}`;
      $("cancelScheduleBtn").textContent = "Dismiss";
    } else banner.hidden = true;

    const tab = await activeTab();
    if (!isRailway(tab)) { pill.dataset.state = "offline"; pill.textContent = "Not on railway tab"; return; }
    const ping = await send(tab.id, { type: "PING" });
    if (!ping) { pill.dataset.state = "offline"; pill.textContent = "Reload tab"; return; }
    pill.dataset.state = ping.running ? "running" : "idle";
    pill.textContent = ping.watching ? "Watching" : ping.running ? "Running" : "Ready";
    $("watchToggle").checked = !!ping.watching;
  }

  function renderLastRun(r) {
    const host = $("lastRun");
    host.replaceChildren();
    if (!r) { const s = document.createElement("span"); s.className = "muted"; s.textContent = "No run recorded yet."; host.append(s); return; }
    const stage = { "seats-selected": "Seats selected", otp: "At OTP step", "handed-over": "Handed over for payment" }[r.stage] || r.stage;
    const rows = [["Status", stage], ["Route", `${r.from} → ${r.to}`], ["Date", r.date], ["Train", r.train],
      ["Class", r.cls], ["Coach", r.coach], ["Service charge", r.surcharge ? `${r.surcharge} accepted` : ""], ["Seats", (r.seats || []).join(", ") + (r.partial ? ` (${r.partial} — partial)` : "")],
      ["When", new Date(r.at).toLocaleString("en-GB", { timeZone: "Asia/Dhaka" })]];
    const dl = document.createElement("dl"); dl.className = "lastrun"; dl.style.margin = "0";
    for (const [k, v] of rows) {
      if (!v) continue;
      const dt = document.createElement("dt"); dt.textContent = k;
      const dd = document.createElement("dd"); dd.textContent = v;
      dl.append(dt, dd);
    }
    host.append(dl);
  }

  // ================================================================ init
  document.addEventListener("DOMContentLoaded", async () => {
    $("version").textContent = `v${chrome.runtime.getManifest().version}`;
    fillClassSelects();
    bindTabs();

    // Generic field binding
    for (const el of fields()) {
      if (el.classList.contains("seg")) {
        el.addEventListener("click", (e) => {
          const b = e.target.closest("button[data-value]");
          if (!b) return;
          setSeg(el, b.dataset.value);
          syncVisibility();
          saveNow();
        });
      } else {
        el.addEventListener(el.type === "checkbox" || el.tagName === "SELECT" ? "change" : "input", scheduleSave);
      }
    }
    $("startTime").addEventListener("blur", () => {
      const t = U.parsePickerTime($("startTime").value);
      $("startTime").classList.toggle("invalid", !t);
      if (t) { $("startTime").value = U.formatPickerTime(t); saveNow(); }
    });
    $("watchEvery").addEventListener("blur", () => { $("watchEvery").value = readForm().watchEvery; });

    $("swapBtn").addEventListener("click", () => {
      [$("from").value, $("to").value] = [$("to").value, $("from").value];
      saveNow();
    });
    document.querySelectorAll(".chip[data-days]").forEach((c) =>
      c.addEventListener("click", () => { $("date").value = U.dhakaISODate(Number(c.dataset.days)); saveNow(); }));
    $("date").min = U.dhakaISODate(0);

    $("openAppBtn").addEventListener("click", async () => {
      const url = chrome.runtime.getURL("src/app/app.html");
      const [existing] = await chrome.tabs.query({ url });
      if (existing) { await chrome.tabs.update(existing.id, { active: true }); await chrome.windows.update(existing.windowId, { focused: true }); }
      else await chrome.tabs.create({ url });
      window.close();
    });
    $("openBtn").addEventListener("click", openSearch);
    $("fillBtn").addEventListener("click", fillPage);
    $("startBtn").addEventListener("click", start);
    $("stopBtn").addEventListener("click", stop);
    $("watchToggle").addEventListener("change", toggleWatch);
    $("syncBtn").addEventListener("click", () => doSync(false));
    $("resetBtn").addEventListener("click", resetSession);
    $("receiptBtn").addEventListener("click", () => chrome.tabs.create({ url: chrome.runtime.getURL("src/receipt/receipt.html") }));
    $("cancelScheduleBtn").addEventListener("click", async () => {
      const isDismiss = $("cancelScheduleBtn").textContent === "Dismiss";
      await chrome.runtime.sendMessage({ type: isDismiss ? "CLEAR_SCHEDULE_NOTICE" : "CANCEL_SCHEDULE" }).catch(() => null);
      if (!isDismiss) toast("Scheduled start cancelled.", "ok");
      refreshStatus();
    });

    Stations.bind($("from"), $("fromList"), saveNow);
    Stations.bind($("to"), $("toList"), saveNow);

    // Restore state
    const data = await chrome.storage.local.get(["booking", "timeSync", "lastRun", "popupTab", "settingsVersion"]);
    booking = U.sanitizeBooking(data.booking || {});
    writeForm(booking);
    refreshStartLabel();
    if (data.settingsVersion !== 2) await chrome.storage.local.set({ booking, settingsVersion: 2 }); // migrate legacy keys
    timeSync = data.timeSync && Number.isFinite(data.timeSync.offsetMs) ? data.timeSync : null;
    renderSync();
    renderLastRun(data.lastRun || null);
    showTab(["trip", "prefs", "pax", "run"].includes(data.popupTab) ? data.popupTab : "trip");

    PassengersUI.init({ getRailwayTab: railwayTab });
    Stations.init((label) => { $("stationSource").textContent = label; });
    refreshStatus();

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local") return;
      if (changes.lastRun) renderLastRun(changes.lastRun.newValue || null);
      if (changes.schedule) refreshStatus();
    });
  });
})();
