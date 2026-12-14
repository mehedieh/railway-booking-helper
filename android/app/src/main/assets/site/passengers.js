/*
 * Passenger autofill. User-triggered only; never submits anything.
 * Fields are matched by their visible label / name / placeholder, and a
 * field is only filled when the match is unambiguous.
 */
(function () {
  "use strict";
  const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

  const PATTERNS = {
    name: /\b(passenger|traveller|traveler)\b.*\bname\b|\bfull name\b|\bname of passenger\b|^name$/,
    age: /\bage\b/,
    gender: /\bgender\b|\bsex\b/,
    passengerType: /\b(passenger|traveller|traveler)\s*(type|category)\b/,
    idType: /\b(identity|id|document)\s*type\b/,
    idNumber: /\b(identity|id|document|nid|passport|birth\s*reg\w*)\s*(no|number)\b|\bnid\b/,
    mobile: /\b(mobile|phone|contact)\b/
  };

  function labelText(el) {
    const parts = [];
    if (el.id) {
      const lab = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (lab) parts.push(lab.textContent);
    }
    const wrapping = el.closest("label");
    if (wrapping) parts.push(wrapping.textContent);
    parts.push(el.getAttribute("aria-label"), el.getAttribute("placeholder"), el.name, el.id,
      el.getAttribute("formcontrolname"));
    return norm(parts.filter(Boolean).join(" "));
  }

  function setNative(el, value) {
    const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype
      : el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function pickOption(select, value) {
    const v = norm(value);
    const opts = [...select.options].filter((o) => o.value !== "");
    return opts.find((o) => norm(o.textContent) === v || norm(o.value) === v)
      || opts.find((o) => norm(o.textContent).startsWith(v))
      || null;
  }

  const fillable = () => [...document.querySelectorAll("input:not([type=hidden]):not([type=password]), select, textarea")]
    .filter((el) => !el.disabled && !el.readOnly && el.getClientRects().length &&
      !el.closest("#bdrail-helper-overlay") && !/otp|captcha/i.test(el.className + " " + el.name + " " + el.id));
  const isEmpty = (el) => el.tagName === "SELECT" ? (!el.value || el.selectedIndex <= 0) : !String(el.value || "").trim();

  /** Passenger-name boxes on the page: how many, and how many are still empty. */
  function detect() {
    const names = fillable().filter((el) => el.tagName !== "SELECT" && PATTERNS.name.test(labelText(el)));
    return { slots: names.length, empty: names.filter(isEmpty).length };
  }

  /**
   * opts.onlyEmpty: leave anything already filled (e.g. the account holder the
   * site pre-fills as passenger 1) and put the profiles into the empty blocks.
   */
  function autofill(profiles, opts = {}) {
    if (!Array.isArray(profiles) || profiles.length < 1 || profiles.length > 4) {
      return { ok: false, note: "Provide between one and four passenger profiles." };
    }
    let controls = fillable();
    if (opts.onlyEmpty) {
      // Skip whole passenger blocks whose name is already filled in.
      const names = controls.filter((el) => el.tagName !== "SELECT" && PATTERNS.name.test(labelText(el)));
      const taken = names.filter((el) => !isEmpty(el));
      if (taken.length) {
        const blocks = names.map((el, i) => ({ el, next: names[i + 1] || null }));
        const skip = new Set();
        for (const { el, next } of blocks) {
          if (isEmpty(el)) continue;
          controls.forEach((c) => {
            const afterStart = el === c || (el.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING);
            const beforeNext = !next || (next.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_PRECEDING);
            if (afterStart && beforeNext) skip.add(c);
          });
        }
        controls = controls.filter((c) => !skip.has(c));
      }
    }
    const used = new Set();
    const missing = [];
    let filled = 0;

    profiles.forEach((profile, index) => {
      for (const [key, re] of Object.entries(PATTERNS)) {
        const value = String(profile[key] || "").trim();
        if (!value) continue;
        const candidates = controls.filter((el) => !used.has(el) && re.test(labelText(el)) &&
          (key !== "passengerType" || el.tagName === "SELECT"));
        // Fields are taken in document order, so passenger N gets the N-th match.
        const field = candidates[0];
        if (!field) { missing.push(`P${index + 1} ${key}`); continue; }
        if (field.tagName === "SELECT") {
          const opt = pickOption(field, value);
          if (!opt) { missing.push(`P${index + 1} ${key} (no "${value}" option)`); continue; }
          setNative(field, opt.value);
        } else {
          setNative(field, value);
        }
        used.add(field);
        filled++;
      }
    });

    const tail = missing.length ? ` Please fill manually: ${missing.join(", ")}.` : " Review every value before continuing.";
    return { ok: filled > 0, note: filled ? `Filled ${filled} field(s).${tail}` : `No matching passenger fields found.${tail}` };
  }

  window.BDR.Passengers = Object.freeze({ autofill, detect });
})();
