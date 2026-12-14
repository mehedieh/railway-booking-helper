/*
 * Station autocomplete for the popup.
 * Source priority: names read from the live railway page (cached) ->
 * bundled offline list (data/stations.json).
 */
(function () {
  "use strict";
  const { SITE, U } = window.BDR;
  const CACHE_KEY = "liveStations";
  const CACHE_TTL = 7 * U.DAY_MS;

  const key = (v) => String(v || "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  let records = [];
  let sourceLabel = "offline list";

  async function loadBundled() {
    const res = await fetch(chrome.runtime.getURL("data/stations.json"));
    const rows = await res.json();
    return rows.filter((r) => r && typeof r.name === "string").map((r) => ({
      name: r.name, meta: r.district || "",
      keys: [key(r.name), ...(r.aliases || []).map(key)].filter(Boolean)
    }));
  }

  /** Runs in the PAGE's own JS world (content scripts can't see window.jQuery). */
  async function readSiteStationsInPage(selector) {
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
    return src.slice(0, 3000)
      .map((x) => (typeof x === "string" ? x : x && (x.label || x.value || x.name)))
      .filter((v) => typeof v === "string" && v.trim() && v.length < 90)
      .map((v) => v.trim());
  }

  async function readLive() {
    const tabs = await chrome.tabs.query({ url: `${SITE.origin}/*` });
    for (const tab of tabs) {
      try {
        const [res] = await chrome.scripting.executeScript({
          target: { tabId: tab.id }, world: "MAIN", func: readSiteStationsInPage, args: [SITE.form.from]
        });
        const names = res && Array.isArray(res.result) ? [...new Set(res.result)] : [];
        if (names.length >= 20) {
          await chrome.storage.local.set({ [CACHE_KEY]: { names, at: Date.now() } });
          return names;
        }
      } catch (_) { /* tab not ready or page blocked injection */ }
    }
    const { [CACHE_KEY]: cached } = await chrome.storage.local.get(CACHE_KEY);
    return cached && Array.isArray(cached.names) && Date.now() - cached.at < CACHE_TTL ? cached.names : null;
  }

  async function init(onSource) {
    const bundled = await loadBundled().catch(() => []);
    records = bundled;
    onSource && onSource(`Station list: offline (${bundled.length})`);
    const live = await readLive().catch(() => null);
    if (live) {
      const meta = new Map(bundled.map((r) => [r.keys[0], r.meta]));
      records = live.map((name) => ({ name, meta: meta.get(key(name)) || "", keys: [key(name)] }));
      sourceLabel = "railway website";
      onSource && onSource(`Station list: from the railway website (${records.length})`);
    }
  }

  function search(query, limit = 10) {
    const q = key(query);
    if (!q) return [];
    const scored = [];
    for (const r of records) {
      let best = 99;
      r.keys.forEach((k, i) => {
        const alias = i > 0 ? 3 : 0;
        const s = k === q ? 0 : k.startsWith(q) ? 1 : k.split(" ").some((w) => w.startsWith(q)) ? 2 : k.includes(q) ? 4 : 99;
        if (s < 99) best = Math.min(best, s + alias);
      });
      if (best < 99) scored.push([best, r]);
    }
    return scored.sort((a, b) => a[0] - b[0] || a[1].name.localeCompare(b[1].name)).slice(0, limit).map((x) => x[1]);
  }

  /** Accessible combobox behaviour for one input. */
  function bind(input, list, onPick) {
    let active = -1, items = [];
    const close = () => { list.hidden = true; input.setAttribute("aria-expanded", "false"); active = -1; };
    const highlight = () => [...list.querySelectorAll(".opt")].forEach((el, i) => {
      el.setAttribute("aria-selected", String(i === active));
      if (i === active) el.scrollIntoView({ block: "nearest" });
    });
    const pick = (r) => { input.value = r.name; close(); onPick(r.name); };
    const render = () => {
      items = search(input.value);
      list.replaceChildren();
      if (!input.value.trim()) return close();
      if (!items.length) {
        const d = document.createElement("div"); d.className = "empty"; d.textContent = "No matching station"; list.append(d);
      }
      items.forEach((r, i) => {
        const b = document.createElement("button");
        b.type = "button"; b.className = "opt"; b.setAttribute("role", "option"); b.id = `${list.id}-${i}`;
        const name = document.createElement("span"); name.textContent = r.name;
        const meta = document.createElement("small"); meta.textContent = r.meta;
        b.append(name, meta);
        b.addEventListener("mousedown", (e) => e.preventDefault());
        b.addEventListener("click", () => pick(r));
        list.append(b);
      });
      list.hidden = false; input.setAttribute("aria-expanded", "true");
    };
    input.addEventListener("input", () => { active = -1; render(); });
    input.addEventListener("blur", () => setTimeout(close, 120));
    input.addEventListener("keydown", (e) => {
      if (list.hidden || !items.length) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        active = (active + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
        highlight();
      } else if (e.key === "Enter" || e.key === "Tab") {
        if (active >= 0) { e.preventDefault(); pick(items[active]); }
        else if (e.key === "Enter" && items.length === 1) { e.preventDefault(); pick(items[0]); }
      } else if (e.key === "Escape") { e.preventDefault(); close(); }
    });
  }

  window.BDR.Stations = Object.freeze({ init, search, bind, get source() { return sourceLabel; } });
})();
