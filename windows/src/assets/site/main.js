/*
 * Content-script entry point: routes messages from the popup / service
 * worker, and resumes a run that reloaded the train list.
 */
(function () {
  "use strict";
  const { U, Flow, SearchForm, Passengers, Overlay } = window.BDR;
  if (window.__bdrailHelperLoaded) return; // guard against double injection
  window.__bdrailHelperLoaded = true;

  /** Station names from the site's own jQuery autocomplete, if present. */
  async function readSiteStations(selector) {
    const jq = window.jQuery, input = document.querySelector(selector);
    if (!jq || !input || !jq.fn || !jq.fn.autocomplete) return null;
    let inst = null;
    try { inst = jq(input).autocomplete("instance"); } catch (_) { return null; }
    if (!inst || !inst.options) return null;
    let src = inst.options.source;
    if (typeof src === "function") {
      src = await new Promise((resolve) => {
        let done = false;
        const finish = (v) => { if (!done) { done = true; resolve(v); } };
        try { src.call(inst, { term: "" }, finish); } catch (_) { finish(null); }
        setTimeout(() => finish(null), 2500);
      });
    }
    if (!Array.isArray(src)) return null;
    return [...new Set(src.slice(0, 3000)
      .map((x) => (typeof x === "string" ? x : x && (x.label || x.value || x.name)))
      .filter((v) => typeof v === "string" && v.trim() && v.length < 90)
      .map((v) => v.trim()))];
  }

  const isPlainObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);

  const routes = {
    PING: () => {
      const layout = document.querySelector(window.BDR.SITE.seat.layout);
      return { ok: true, page: location.pathname, ...Flow.state(), otpOpen: Flow.otpOpen(), seatMapOpen: !!(layout && U.visible(layout)) };
    },
    FILL_SEARCH_FORM: async (msg) => {
      if (!isPlainObject(msg.booking)) return { results: [{ field: "Error", ok: false, note: "Invalid data." }] };
      return { results: await SearchForm.fill(U.sanitizeBooking(msg.booking)) };
    },
    START_RUN: (msg) => (isPlainObject(msg.booking) ? Flow.start(msg.booking) : { ok: false, note: "Invalid booking settings." }),
    STOP_RUN: () => { Flow.stop(); return { ok: true }; },
    CANCEL_SESSION: () => Flow.cancelSession(),
    RESET_SESSION: () => { Flow.stop({ silent: true }); Overlay.reset(); Overlay.hide(); return { ok: true }; },
    ARM: (msg) => (isPlainObject(msg.booking) ? Flow.arm(msg) : { ok: false, note: "Invalid schedule." }),
    DISARM: (msg) => { Flow.disarmFromBackground(msg.scheduleId); return { ok: true }; },
    GET_STATIONS: async () => {
      const names = await readSiteStations(window.BDR.SITE.form.from);
      return { ok: !!(names && names.length >= 20), names: names || [] };
    },
    AUTOFILL_PASSENGERS: (msg) => (Array.isArray(msg.profiles) ? Passengers.autofill(msg.profiles, { onlyEmpty: !!msg.onlyEmpty }) : { ok: false, note: "Invalid profiles." })
  };

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || sender.id !== chrome.runtime.id || !Object.hasOwn(routes, msg.type)) return false;
    Promise.resolve()
      .then(() => routes[msg.type](msg))
      .then(sendResponse)
      .catch((e) => sendResponse({ ok: false, note: String(e?.message || e) }));
    return true;
  });

  // ---- automatic passenger fill (extension) --------------------------------
  // When "Auto-fill passenger form" is on, fill the switched-on saved
  // passengers into the EMPTY passenger blocks as soon as the form appears.
  // Never submits. On Android the app does this instead: there the page is
  // not allowed to read saved passengers, so this stays idle.
  let autoFilledKey = null, autoTimer = null;
  async function autoFillCheck() {
    const f = Passengers.detect();
    if (!f.slots || !f.empty) return;
    const SITE = window.BDR.SITE;
    if (location.pathname.startsWith(SITE.searchPath) || location.pathname.toLowerCase().includes(SITE.login.path) || Flow.otpOpen()) return;
    const key = `${location.href}#${f.slots}`;
    if (autoFilledKey === key) return;
    autoFilledKey = key;
    let data = {};
    try { data = await chrome.storage.local.get(["paxAutoFill", "passengerProfiles"]); } catch (_) { return; }
    if (!data || !data.paxAutoFill || !Array.isArray(data.passengerProfiles)) return;
    const list = data.passengerProfiles.filter((p) => p && p.use !== false && String(p.name || "").trim()).slice(0, Math.min(4, f.empty));
    if (!list.length) return;
    await U.sleep(400); // let the site finish drawing the form
    const r = Passengers.autofill(list, { onlyEmpty: true });
    Overlay.show();
    Overlay.log(`Passenger form auto-filled: ${r.note}`, r.ok ? "ok" : "warn");
    chrome.runtime.sendMessage({ type: "NOTIFY", title: "BD Rail: passenger form filled", message: "Check every value before you continue." }).catch(() => {});
  }
  new MutationObserver(() => { clearTimeout(autoTimer); autoTimer = setTimeout(() => autoFillCheck().catch(() => {}), 600); })
    .observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["style", "class", "hidden"] });

  // A run that refreshed this page left a single-use token with the worker.
  chrome.runtime.sendMessage({ type: "TAKE_RESUME" }).then((reply) => {
    const token = reply && reply.token;
    if (!token || !location.pathname.startsWith(window.BDR.SITE.searchPath)) return;
    Flow.start(token.booking, { attempt: token.attempt, resumed: true, scheduleId: token.scheduleId });
  }).catch(() => { /* worker asleep or extension updated: nothing to resume */ });
})();
