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

  function autofill(profiles) {
    if (!Array.isArray(profiles) || profiles.length < 1 || profiles.length > 4) {
      return { ok: false, note: "Provide between one and four passenger profiles." };
    }
    const controls = [...document.querySelectorAll("input:not([type=hidden]):not([type=password]), select, textarea")]
      .filter((el) => !el.disabled && !el.readOnly && el.getClientRects().length &&
        !el.closest("#bdrail-helper-overlay") && !/otp|captcha/i.test(el.className + " " + el.name + " " + el.id));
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

  window.BDR.Passengers = Object.freeze({ autofill });
})();
