/*
 * Saved passengers (popup + app page). Profiles live in chrome.storage.local
 * under "passengerProfiles" (up to 10, each with an on/off "use" switch).
 * "paxAutoFill" = fill the railway's passenger form by itself when it appears
 * (done by the content script, only into empty passenger blocks). Nothing is
 * ever submitted.
 */
(function () {
  "use strict";
  const KEY = "passengerProfiles";
  const AUTO_KEY = "paxAutoFill";
  const MAX = 10;
  const FIELDS = [
    { key: "name", label: "Full name", type: "text", wide: true, placeholder: "As on your ID" },
    { key: "passengerType", label: "Type", options: [["adult", "Adult"], ["child", "Child"]] },
    { key: "gender", label: "Gender", options: [["", "—"], ["Male", "Male"], ["Female", "Female"], ["Other", "Other"]] },
    { key: "age", label: "Age", type: "number", min: 1, max: 120 },
    { key: "mobile", label: "Mobile (optional)", type: "tel", placeholder: "01XXXXXXXXX" },
    { key: "idType", label: "ID type", options: [["", "—"], ["NID", "NID"], ["Birth Registration", "Birth Registration"], ["Passport", "Passport"]] },
    { key: "idNumber", label: "ID number", type: "text" }
  ];

  let host, statusEl, autoEl, addBtn, profiles = [];
  const setStatus = (t) => { statusEl.textContent = t; };
  const selected = () => profiles.filter((p) => p.use !== false && String(p.name || "").trim());
  const mk = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };

  function readDom() {
    host.querySelectorAll("[data-pax]").forEach((el) => {
      const [i, k] = el.dataset.pax.split(":");
      if (!profiles[i]) return;
      profiles[i][k] = el.type === "checkbox" ? el.checked : el.value.trim();
    });
  }

  function render() {
    host.replaceChildren();
    profiles.forEach((p, i) => {
      const card = mk("section", `pax${p.use === false ? " off" : ""}`);
      const head = mk("div", "pax-head");
      const title = mk("h3", "", String(p.name || "").trim() || `Passenger ${i + 1}`);
      const use = mk("input"); use.type = "checkbox"; use.className = "switch"; use.checked = p.use !== false;
      use.dataset.pax = `${i}:use`; use.title = "Use this passenger when filling"; use.setAttribute("aria-label", `Use passenger ${i + 1}`);
      use.addEventListener("change", async () => { await save(); render(); });
      const del = mk("button", "pax-del", "×"); del.type = "button"; del.title = "Delete"; del.setAttribute("aria-label", `Delete passenger ${i + 1}`);
      del.addEventListener("click", () => { readDom(); profiles.splice(i, 1); render(); save(); });
      head.append(title, mk("span", "use", p.use === false ? "Off" : "Auto-fill"), use, del);
      const grid = mk("div", "grid2");
      for (const f of FIELDS) {
        const wrap = mk("div", "field");
        if (f.wide) wrap.style.gridColumn = "1 / -1";
        const id = `pax-${i}-${f.key}`;
        const lab = mk("label", "", f.label); lab.htmlFor = id;
        let el;
        if (f.options) { el = mk("select"); for (const [v, t] of f.options) el.append(new Option(t, v)); }
        else {
          el = mk("input"); el.type = f.type; el.autocomplete = "off";
          if (f.placeholder) el.placeholder = f.placeholder;
          if (f.min) { el.min = f.min; el.max = f.max; }
        }
        el.id = id; el.dataset.pax = `${i}:${f.key}`;
        el.value = p[f.key] ?? (f.key === "passengerType" ? "adult" : "");
        el.addEventListener("change", () => { save(); if (f.key === "name") title.textContent = el.value.trim() || `Passenger ${i + 1}`; });
        wrap.append(lab, el); grid.append(wrap);
      }
      card.append(head, grid); host.append(card);
    });
    if (!profiles.length) host.append(mk("p", "hint", "No saved passengers yet. Add the people you usually travel with."));
    addBtn.disabled = profiles.length >= MAX;
  }

  function validate(list) {
    for (const [i, p] of list.entries()) {
      if (p.age && (!/^\d{1,3}$/.test(p.age) || +p.age < 1 || +p.age > 120)) return `Passenger ${i + 1}: age must be 1–120.`;
      if (p.mobile && !/^\+?\d{10,14}$/.test(String(p.mobile).replace(/[\s-]/g, ""))) return `Passenger ${i + 1}: mobile number looks wrong.`;
    }
    return null;
  }

  async function save() {
    readDom();
    const err = validate(profiles);
    if (err) { setStatus(err); return false; }
    await chrome.storage.local.set({ [KEY]: profiles });
    const n = selected().length;
    setStatus(n > 4 ? `${n} passengers are switched on — only the first 4 are used.` : `Saved on this computer. ${n} switched on for filling.`);
    return true;
  }

  async function fill(getRailwayTab) {
    if (!(await save())) return;
    const list = selected().slice(0, 4);
    if (!list.length) { setStatus("Switch on at least one passenger with a full name."); return; }
    const tab = await getRailwayTab();
    if (!tab) { setStatus("Open the railway passenger-details page first."); return; }
    try {
      const reply = await chrome.tabs.sendMessage(tab.id, { type: "AUTOFILL_PASSENGERS", profiles: list });
      setStatus(reply?.note || "No passenger fields detected — please fill them manually.");
    } catch (_) { setStatus("Couldn’t reach the page. Refresh the railway tab and try again."); }
  }

  async function clear() {
    if (!confirm("Delete all saved passengers from this computer?")) return;
    await chrome.storage.local.remove(KEY);
    profiles = []; render();
    setStatus("Saved passengers deleted.");
  }

  async function init({ getRailwayTab }) {
    host = document.getElementById("paxCards");
    statusEl = document.getElementById("paxStatus");
    autoEl = document.getElementById("paxAuto");
    addBtn = document.getElementById("paxAddBtn");
    const data = await chrome.storage.local.get([KEY, AUTO_KEY]);
    profiles = Array.isArray(data[KEY]) ? data[KEY].slice(0, MAX).map((p) => (p && typeof p === "object" ? p : {})) : [];
    autoEl.checked = !!data[AUTO_KEY];
    render();
    autoEl.addEventListener("change", async () => {
      await chrome.storage.local.set({ [AUTO_KEY]: autoEl.checked });
      setStatus(autoEl.checked ? "Auto-fill on: the passenger form fills itself when it appears (empty boxes only)." : "Auto-fill off.");
    });
    addBtn.addEventListener("click", () => {
      readDom();
      if (profiles.length >= MAX) return;
      profiles.push({ use: true, passengerType: "adult" });
      render();
      const names = host.querySelectorAll("[data-pax$=':name']");
      if (names.length) names[names.length - 1].focus();
    });
    document.getElementById("paxFillBtn").addEventListener("click", () => fill(getRailwayTab));
    document.getElementById("paxClearBtn").addEventListener("click", clear);
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === "local" && changes[AUTO_KEY]) autoEl.checked = !!changes[AUTO_KEY].newValue;
    });
  }

  window.BDR.PassengersUI = Object.freeze({ init });
})();
