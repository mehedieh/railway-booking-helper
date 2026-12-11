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
    PING: () => ({ ok: true, page: location.pathname, ...Flow.state() }),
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
    AUTOFILL_PASSENGERS: (msg) => (Array.isArray(msg.profiles) ? Passengers.autofill(msg.profiles) : { ok: false, note: "Invalid profiles." })
  };

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || sender.id !== chrome.runtime.id || !Object.hasOwn(routes, msg.type)) return false;
    Promise.resolve()
      .then(() => routes[msg.type](msg))
      .then(sendResponse)
      .catch((e) => sendResponse({ ok: false, note: String(e?.message || e) }));
    return true;
  });

  // A run that refreshed this page left a single-use token with the worker.
  chrome.runtime.sendMessage({ type: "TAKE_RESUME" }).then((reply) => {
    const token = reply && reply.token;
    if (!token || !location.pathname.startsWith(window.BDR.SITE.searchPath)) return;
    Flow.start(token.booking, { attempt: token.attempt, resumed: true, scheduleId: token.scheduleId });
  }).catch(() => { /* worker asleep or extension updated: nothing to resume */ });
})();
