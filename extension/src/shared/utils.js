/*
 * BD Rail Booking Helper — shared helpers.
 * Loaded by the popup, the content scripts and the service worker
 * (via importScripts). Pure functions only, except syncDhakaTime().
 */
(function (global) {
  "use strict";
  const BDR = (global.BDR = global.BDR || {});

  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const DHAKA_OFFSET_MS = 6 * 60 * 60 * 1000; // Bangladesh: fixed UTC+6, no DST.
  const DAY_MS = 24 * 60 * 60 * 1000;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
  const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
  const jitter = (min, max) => Math.round(min + Math.random() * (max - min));
  const norm = (s) => String(s ?? "").replace(/\s+/g, " ").trim().toLowerCase();
  /** Compare class codes loosely: "S_CHAIR", "S CHAIR", "s-chair" are equal. */
  const normClass = (s) => norm(s).replace(/[\s_-]+/g, "");

  /** "2026-10-05" -> "05-Oct-2026" or "05/10/2026". */
  function formatDate(iso, style) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
    if (!m) return "";
    const [, y, mo, d] = m;
    if (Number(mo) < 1 || Number(mo) > 12) return "";
    if (style === "DD/MM/YYYY") return `${d}/${mo}/${y}`;
    return `${d}-${MONTHS[Number(mo) - 1]}-${y}`;
  }

  /** Today's date in Dhaka as YYYY-MM-DD, optionally shifted by whole days. */
  function dhakaISODate(addDays = 0, nowMs = Date.now()) {
    const d = new Date(nowMs + DHAKA_OFFSET_MS + addDays * DAY_MS);
    return d.toISOString().slice(0, 10);
  }

  async function waitFor(fn, timeoutMs = 8000, everyMs = 200) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      const v = fn();
      if (v) return v;
      await sleep(everyMs);
    }
    return null;
  }

  function visible(el) {
    if (!el || !el.isConnected || !el.getClientRects().length) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== "hidden" && cs.display !== "none";
  }

  /** ms -> "M:SS" or "H:MM:SS". */
  function fmtDuration(ms) {
    let s = Math.max(0, Math.round(ms / 1000));
    const h = Math.floor(s / 3600); s -= h * 3600;
    const m = Math.floor(s / 60); s -= m * 60;
    const ss = String(s).padStart(2, "0");
    return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
  }

  const looksLikeClock = (t) => /\b\d{1,2}:\d{2}(:\d{2})?\b/.test(String(t || ""));

  // Coach names spelled two ways on different trips (Uma/Umo, Neo/Nio).
  const COACH_ALIAS_GROUPS = [["uma", "umo"], ["neo", "nio"]];
  function coachKey(name) {
    const n = norm(name);
    for (const group of COACH_ALIAS_GROUPS) if (group.includes(n)) return group[0];
    return n;
  }
  /** "CHA, umo  ;KA" -> ["CHA","UMO","KA"] */
  const splitList = (text) => String(text || "").split(/[\s,;]+/).map((t) => t.trim()).filter(Boolean);

  // ---- Departure-time buckets (inclusive minute ranges) ---------------
  const TIME_BUCKETS = Object.freeze([
    { key: "midnight", label: "Midnight", start: 0, end: 299 },
    { key: "early", label: "Early morning", start: 300, end: 479 },
    { key: "morning", label: "Morning", start: 480, end: 719 },
    { key: "afternoon", label: "Afternoon", start: 720, end: 1019 },
    { key: "evening", label: "Evening", start: 1020, end: 1439 }
  ]);

  /** "02:15 PM" / "14:15" -> minutes since midnight, or null. Never guesses. */
  function parseClockToMinutes(text) {
    const m = /^\s*(\d{1,2}):(\d{2})\s*([AaPp]\.?[Mm]\.?)?\s*$/.exec(String(text || ""));
    if (!m) return null;
    let h = parseInt(m[1], 10);
    const min = parseInt(m[2], 10);
    if (min > 59) return null;
    const ampm = m[3] ? m[3].toLowerCase().replace(/\./g, "") : null;
    if (ampm) {
      if (h < 1 || h > 12) return null;
      if (ampm === "am") { if (h === 12) h = 0; } else if (h !== 12) h += 12;
    } else if (h > 23) return null;
    return h * 60 + min;
  }

  function classifyDepartureMinutes(mins) {
    if (mins === null || mins === undefined || Number.isNaN(mins)) return null;
    const b = TIME_BUCKETS.find((x) => mins >= x.start && mins <= x.end);
    return b ? b.key : null;
  }

  // ---- 12-hour picker <-> canonical "HH:MM:SS" -------------------------
  function parsePickerTime(value) {
    const v = String(value || "").trim();
    const m12 = /^(0?[1-9]|1[0-2]):([0-5]\d)(?::([0-5]\d))?\s*([AaPp])\.?\s*[Mm]?\.?$/.exec(v);
    if (m12) {
      let h = Number(m12[1]) % 12;
      if (m12[4].toUpperCase() === "P") h += 12;
      return `${String(h).padStart(2, "0")}:${m12[2]}:${m12[3] || "00"}`;
    }
    const m24 = /^([01]?\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/.exec(v);
    if (m24) return `${m24[1].padStart(2, "0")}:${m24[2]}:${m24[3] || "00"}`;
    return null;
  }

  function formatPickerTime(value) {
    const m = /^(\d{1,2}):([0-5]\d)(?::([0-5]\d))?$/.exec(String(value || ""));
    if (!m || Number(m[1]) > 23) return "";
    const h24 = Number(m[1]);
    return `${String(h24 % 12 || 12).padStart(2, "0")}:${m[2]}:${m[3] || "00"} ${h24 >= 12 ? "PM" : "AM"}`;
  }

  /**
   * Next real instant at which a Dhaka wall clock reads "HH:MM[:SS]",
   * measured from fromMs (a Dhaka-referenced "now"). Rolls to tomorrow when
   * the time has passed. Independent of the device's own time zone.
   */
  function nextDhakaTime(hhmmss, fromMs = Date.now()) {
    const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(String(hhmmss || "").trim());
    if (!m) return null;
    const h = Number(m[1]), mi = Number(m[2]), s = m[3] !== undefined ? Number(m[3]) : 0;
    if (h > 23 || mi > 59 || s > 59) return null;
    const d = new Date(fromMs + DHAKA_OFFSET_MS);
    let target = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h, mi, s) - DHAKA_OFFSET_MS;
    if (target <= fromMs + 250) target += DAY_MS;
    return target;
  }

  function fmtClockDhaka12(ms, withMs = true) {
    const d = new Date(ms + DHAKA_OFFSET_MS);
    const h24 = d.getUTCHours();
    const p2 = (n) => String(n).padStart(2, "0");
    const frac = withMs ? `.${String(d.getUTCMilliseconds()).padStart(3, "0")}` : "";
    return `${p2(h24 % 12 || 12)}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())}${frac} ${h24 >= 12 ? "PM" : "AM"}`;
  }

  // ---- Time synchronisation --------------------------------------------
  // Tries a millisecond-precision public clock first, then the railway
  // server's own HTTP Date header (1-second resolution, but it is the clock
  // that actually decides when tickets open). Nothing about the booking is
  // sent anywhere. Needs host permissions, so call it from extension pages.
  async function timedFetch(url, init, timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const t0Wall = Date.now(), t0 = performance.now();
    try {
      const res = await fetch(url, { cache: "no-store", credentials: "omit", ...init, signal: controller.signal });
      const rtt = performance.now() - t0;
      return { res, rtt, midWall: t0Wall + rtt / 2 };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * The railway server's own clock, which decides when tickets open. Its Date
   * header has whole seconds only, so sample it ~8 times at spread-out moments
   * and intersect the ranges: about ±(round-trip/2) instead of ±500 ms.
   */
  async function railwayClock(samples = 8) {
    const origin = BDR.SITE ? BDR.SITE.origin : "https://eticket.railway.gov.bd";
    let lo = -Infinity, hi = Infinity, n = 0, minRtt = Infinity;
    for (let i = 0; i < samples; i++) {
      const a = Date.now();
      const { res } = await timedFetch(`${origin}/`, { method: "HEAD", cache: "no-store" }, 4000);
      const b = Date.now();
      const ms = Date.parse(res.headers.get("date") || "");
      if (Number.isFinite(ms)) { lo = Math.max(lo, ms - b); hi = Math.min(hi, ms + 1000 - a); n++; minRtt = Math.min(minRtt, b - a); }
      await new Promise((r) => setTimeout(r, 117));
    }
    if (!n) throw new Error("no Date header");
    if (lo > hi) throw new Error("inconsistent server clock");
    return { offsetMs: Math.round((lo + hi) / 2), rtt: minRtt, uncertaintyMs: Math.max(10, Math.round((hi - lo) / 2)) };
  }

  async function syncDhakaTime() {
    const failures = [];
    // 0) Railway server clock, sampled precisely.
    try {
      const r = await railwayClock();
      if (r.uncertaintyMs <= 300) return finish(r.offsetMs, "Railway server clock (precise)", r.rtt, r.uncertaintyMs);
      failures.push(`railway clock: ±${r.uncertaintyMs} ms, too loose`);
    } catch (e) {
      failures.push(`railway clock: ${e.name === "AbortError" ? "timed out" : e.message}`);
    }
    // 1) worldtimeapi.org — JSON with millisecond timestamps.
    try {
      const { res, rtt, midWall } = await timedFetch("https://worldtimeapi.org/api/timezone/Asia/Dhaka",
        { headers: { Accept: "application/json" } }, 4000);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!data || data.timezone !== "Asia/Dhaka") throw new Error("unexpected response");
      const serverMs = Date.parse(data.utc_datetime || data.datetime);
      if (!Number.isFinite(serverMs)) throw new Error("unparseable time");
      return finish(serverMs - midWall, "worldtimeapi.org", rtt, Math.ceil(rtt / 2));
    } catch (e) {
      failures.push(`worldtimeapi.org: ${e.name === "AbortError" ? "timed out" : e.message}`);
    }
    // 2) Railway server Date header.
    try {
      const { res, rtt, midWall } = await timedFetch(`${BDR.SITE ? BDR.SITE.origin : "https://eticket.railway.gov.bd"}/`,
        { method: "HEAD" }, 4000);
      const header = res.headers.get("date");
      const serverMs = header ? Date.parse(header) : NaN;
      if (!Number.isFinite(serverMs)) throw new Error("no Date header");
      // Date header truncates to whole seconds: true time is in [t, t+1s).
      return finish(serverMs + 500 - midWall, "Railway server clock", rtt, 500 + Math.ceil(rtt / 2));
    } catch (e) {
      failures.push(`railway server: ${e.name === "AbortError" ? "timed out" : e.message}`);
    }
    throw new Error(failures.join("; "));

    function finish(offsetMs, source, rtt, uncertaintyMs) {
      if (!Number.isFinite(offsetMs) || Math.abs(offsetMs) > DAY_MS) throw new Error("implausible offset");
      return { offsetMs: Math.round(offsetMs), source, roundTripMs: Math.round(rtt), uncertaintyMs, syncedAt: Date.now() };
    }
  }

  // ---- Booking settings: defaults + validation --------------------------
  const BOOKING_DEFAULTS = Object.freeze({
    from: "", to: "", date: "", class1: "", class2: "",
    seats: 1, splitCoaches: false,
    train1: "", train2: "", train3: "", timeFilter: "",
    coaches: "", restrictCoaches: false,
    seatPref: "any", seatNumbers: "", fallback: "any",
    startMode: "now", startTime: "20:00:00",
    maxTries: 30, retryEvery: 5, speed: "fast",
    refreshBetweenRetries: true, reloadAtStart: true, focusTab: true,
    dryRun: true,
    autoAcceptSurcharge: false,
    allowPartial: false,   // keep fewer seats than asked instead of moving on
    watch: false,          // "keep retrying until seats appear" (set per run, never saved on)
    watchEvery: 5          // seconds between page refreshes while watching (min 3)
  });

  const oneOf = (v, list, dflt) => (list.includes(v) ? v : dflt);
  const str = (v, max = 120) => String(v ?? "").trim().slice(0, max);

  /** Coerce untrusted/legacy data into a valid booking object. */
  function sanitizeBooking(raw) {
    const b = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    const D = BOOKING_DEFAULTS;
    // Legacy (<=0.11.x) stored coach1..coach3 separately.
    const legacyCoaches = [b.coach1, b.coach2, b.coach3].filter(Boolean).join(", ");
    const from = str(b.from).replace(/^(dhaka \(kamalapur\)|kamalapur \(dhaka\))$/i, "Dhaka");
    const to = str(b.to).replace(/^(dhaka \(kamalapur\)|kamalapur \(dhaka\))$/i, "Dhaka");
    const startTime = parsePickerTime(b.startTime) || D.startTime;
    return {
      from, to,
      date: /^\d{4}-\d{2}-\d{2}$/.test(b.date || "") ? b.date : "",
      class1: str(b.class1, 20), class2: str(b.class2, 20),
      seats: clamp(parseInt(b.seats, 10) || 1, 1, 4),
      splitCoaches: !!b.splitCoaches,
      train1: str(b.train1, 60), train2: str(b.train2, 60), train3: str(b.train3, 60),
      timeFilter: oneOf(b.timeFilter, ["", ...TIME_BUCKETS.map((x) => x.key)], ""),
      coaches: str(b.coaches ?? legacyCoaches, 80),
      restrictCoaches: !!b.restrictCoaches,
      seatPref: oneOf(b.seatPref, ["any", "window", "specific"], D.seatPref),
      seatNumbers: str(b.seatNumbers, 60),
      fallback: oneOf(b.fallback, ["any", "skip"], D.fallback),
      startMode: oneOf(b.startMode, ["now", "scheduled"], D.startMode),
      startTime,
      maxTries: clamp(parseInt(b.maxTries, 10) || D.maxTries, 1, 50),
      retryEvery: clamp(parseInt(b.retryEvery, 10) || D.retryEvery, 3, 60),
      speed: oneOf(b.speed, ["human", "fast", "max"], D.speed),
      refreshBetweenRetries: b.refreshBetweenRetries === undefined ? D.refreshBetweenRetries : !!b.refreshBetweenRetries,
      reloadAtStart: b.reloadAtStart === undefined ? D.reloadAtStart : !!b.reloadAtStart,
      focusTab: b.focusTab === undefined ? D.focusTab : !!b.focusTab,
      dryRun: b.dryRun === undefined ? D.dryRun : !!b.dryRun,
      autoAcceptSurcharge: !!b.autoAcceptSurcharge,
      allowPartial: !!b.allowPartial,
      watch: !!b.watch,
      watchEvery: clamp(parseInt(b.watchEvery, 10) || D.watchEvery, 3, 300)
    };
  }

  function searchUrl(b) {
    const params = new URLSearchParams({
      fromcity: b.from, tocity: b.to,
      doj: formatDate(b.date, BDR.SITE.dateFormatInUrl), class: b.class1
    });
    return `${BDR.SITE.origin}${BDR.SITE.searchPath}?${params}`;
  }

  BDR.U = Object.freeze({
    MONTHS, DHAKA_OFFSET_MS, DAY_MS, TIME_BUCKETS, BOOKING_DEFAULTS,
    sleep, clamp, jitter, norm, normClass, formatDate, dhakaISODate, waitFor, visible,
    fmtDuration, looksLikeClock, coachKey, splitList,
    parseClockToMinutes, classifyDepartureMinutes, parsePickerTime, formatPickerTime,
    nextDhakaTime, fmtClockDhaka12, syncDhakaTime, sanitizeBooking, searchUrl
  });
})(typeof globalThis !== "undefined" ? globalThis : this);
