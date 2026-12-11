/*
 * Stage 1 — fill the railway search form. Never presses Search.
 */
(function () {
  "use strict";
  const { SITE, U } = window.BDR;
  const q = (sel) => document.querySelector(sel);
  const fire = (el, type) => el.dispatchEvent(new Event(type, { bubbles: true }));
  const key = (el, type, k) => el.dispatchEvent(new KeyboardEvent(type, { key: k, bubbles: true }));

  /** Angular only notices programmatic changes through input/change events. */
  function setValue(el, value) {
    const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
    fire(el, "input");
    fire(el, "change");
  }

  function visibleSuggestions() {
    return [...document.querySelectorAll(SITE.autocompleteItems)].filter((li) => U.visible(li));
  }

  async function fillStation(input, name, label) {
    if (!name) return { field: label, ok: false, note: "Not set in the helper." };
    input.focus();
    setValue(input, name);
    key(input, "keydown", name.slice(-1));
    key(input, "keyup", name.slice(-1));

    const items = await U.waitFor(() => { const v = visibleSuggestions(); return v.length ? v : null; }, 3000, 100);
    if (!items) {
      input.blur();
      return { field: label, ok: false, note: `No suggestion list appeared for "${name}". Check the spelling.` };
    }
    const wanted = U.norm(name);
    const match = items.find((li) => U.norm(li.textContent) === wanted);
    if (!match) {
      const seen = items.slice(0, 5).map((li) => li.textContent.trim()).join(", ");
      return { field: label, ok: false, note: `No exact match for "${name}". Site suggests: ${seen}` };
    }
    const target = match.querySelector("a, div") || match;
    target.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    target.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await U.sleep(250);
    fire(input, "change");
    input.blur();
    const shown = input.value.trim();
    const ok = U.norm(shown) === wanted;
    return { field: label, ok, note: ok ? `"${shown}"` : `Expected "${name}", page shows "${shown}".` };
  }

  function fillDate(input, iso) {
    const text = U.formatDate(iso, SITE.dateFormatInBox);
    if (!text) return { field: "Date", ok: false, note: "No valid date set." };
    setValue(input, text);
    input.blur();
    return { field: "Date", ok: input.value === text, note: `"${input.value}"` };
  }

  function fillClass(select, cls) {
    if (!cls) return { field: "Class", ok: false, note: "Not set in the helper." };
    const opt = [...select.options].find((o) => U.normClass(o.value) === U.normClass(cls));
    if (!opt) return { field: "Class", ok: false, note: `The site has no "${cls}" option.` };
    setValue(select, opt.value);
    return { field: "Class", ok: select.value === opt.value, note: `"${opt.textContent.trim()}"` };
  }

  async function fill(b) {
    const from = await U.waitFor(() => q(SITE.form.from), 6000);
    if (!from) {
      return [{ field: "Form", ok: false, note: "Search form not found. Open the search page (click “Modify Search” if shown)." }];
    }
    const to = q(SITE.form.to), date = q(SITE.form.date), cls = q(SITE.form.seatClass);
    if (!to || !date || !cls) return [{ field: "Form", ok: false, note: "Some form fields are missing — the site may have changed." }];
    const results = [];
    results.push(await fillStation(from, b.from, "From"));
    await U.sleep(300);
    results.push(await fillStation(to, b.to, "To"));
    await U.sleep(300);
    results.push(fillDate(date, b.date));
    results.push(fillClass(cls, b.class1));
    return results;
  }

  window.BDR.SearchForm = Object.freeze({ fill });
})();
