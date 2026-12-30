/*
 * Station autocomplete. Source priority: names read from the live railway
 * page (cached for a week) -> bundled offline list (348 stations).
 */
(function () {
  "use strict";
  const { U } = window.BDR;
  const CACHE_KEY = "liveStations";
  const CACHE_TTL = 7 * U.DAY_MS;

  const key = (v) => String(v || "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  let records = [];
  let bundled = [];
  let sourceLabel = "offline list";

  async function loadBundled() {
    const res = await fetch("../data/stations.json");
    const rows = await res.json();
    return rows.filter((r) => r && typeof r.name === "string").map((r) => ({
      name: r.name, meta: r.district || "",
      keys: [key(r.name), ...(r.aliases || []).map(key)].filter(Boolean)
    }));
  }

  function useLive(names) {
    const meta = new Map(bundled.map((r) => [r.keys[0], r.meta]));
    records = names.map((name) => ({ name, meta: meta.get(key(name)) || "", keys: [key(name)] }));
    sourceLabel = "railway website";
  }

  async function init() {
    bundled = await loadBundled().catch(() => []);
    records = bundled;
    const data = await Native.storage.get(CACHE_KEY);
    const cached = data[CACHE_KEY];
    if (cached && Array.isArray(cached.names) && Date.now() - cached.at < CACHE_TTL && cached.names.length >= 20) useLive(cached.names);
  }

  /** Ask the railway page for its own station list (call once it is connected). */
  async function refreshFromSite() {
    const data = await Native.storage.get(CACHE_KEY);
    const cached = data[CACHE_KEY];
    if (cached && Date.now() - cached.at < CACHE_TTL) return;
    const reply = await Native.call("toSite", { type: "GET_STATIONS" }, 8000);
    if (reply && reply.ok && Array.isArray(reply.names) && reply.names.length >= 20) {
      await Native.storage.set({ [CACHE_KEY]: { names: reply.names, at: Date.now() } });
      useLive(reply.names);
    }
  }

  function search(query, limit = 8) {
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

  function bind(input, list, onPick) {
    const close = () => { list.hidden = true; input.setAttribute("aria-expanded", "false"); };
    const pick = (r) => { input.value = r.name; close(); onPick(r.name); };
    const render = () => {
      const items = search(input.value);
      list.replaceChildren();
      if (!input.value.trim() || document.activeElement !== input) return close();
      if (items.length === 1 && key(items[0].name) === key(input.value)) return close();
      if (!items.length) {
        const d = document.createElement("div"); d.className = "empty"; d.textContent = "No matching station"; list.append(d);
      }
      items.forEach((r) => {
        const b = document.createElement("button");
        b.type = "button"; b.className = "opt"; b.setAttribute("role", "option");
        const name = document.createElement("span"); name.textContent = r.name;
        const meta = document.createElement("small"); meta.textContent = r.meta;
        b.append(name, meta);
        b.addEventListener("pointerdown", (e) => e.preventDefault());
        b.addEventListener("click", () => pick(r));
        list.append(b);
      });
      list.hidden = false; input.setAttribute("aria-expanded", "true");
    };
    input.addEventListener("input", render);
    input.addEventListener("focus", render);
    input.addEventListener("blur", () => setTimeout(close, 150));
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        const items = search(input.value);
        if (items.length && !list.hidden) pick(items[0]);
        else close();
      } else if (e.key === "Escape") close();
    });
  }

  window.BDR.Stations = Object.freeze({ init, refreshFromSite, search, bind, get source() { return sourceLabel; } });
})();
