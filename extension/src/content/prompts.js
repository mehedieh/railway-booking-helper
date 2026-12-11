/*
 * Auto-accept for the site's coach service-charge prompt:
 *
 *   "Attention — Additional 20% Service Charge will be applicable for booking
 *    any seat in this coach. Seat(s) selected in other coaches would be
 *    released. Are you sure you want to proceed?   [OKAY] [CANCEL]"
 *
 * Active only while the "Auto-accept service-charge prompt" setting is on.
 * Works on its own (MutationObserver + polling), so it also handles the
 * prompt when you click seats yourself or while a run is waiting for you.
 * It does not rely on dialog class names: it finds a visible OKAY control
 * and checks the text of the box around it.
 */
(function () {
  "use strict";
  const { U } = window.BDR;

  const PROMPT = /(additional\s*\d+\s*%\s*service\s*charge|service\s*charge\s*will\s*be\s*applicable|seat\s*\(?s?\)?\s*selected\s*in\s*other\s*coach)/i;
  const NEVER = /payment|pay now|\botp\b|captcha|log ?in|password|blocked|disabled|rate.?limit|too many|repeated attempts|try again/i;
  const OK_TEXT = /^(ok|okay|yes|proceed|continue)$/i;
  const CLICKABLE = 'button, a, [role="button"], input[type="button"], input[type="submit"], .swal2-confirm, .btn, [class*="confirm" i]';

  let enabled = false;
  let releaseCount = 0;
  let acceptCount = 0;
  let lastPct = null;
  const recentlyClicked = new WeakMap(); // element -> timestamp

  const textOf = (el) => U.norm(el.innerText || el.value || el.textContent || "");

  /** Find the OKAY control of a visible service-charge prompt, if any. */
  function findPrompt() {
    for (const btn of document.querySelectorAll(CLICKABLE)) {
      if (btn.closest("#bdrail-helper-overlay") || !OK_TEXT.test(textOf(btn)) || !U.visible(btn)) continue;
      let box = btn.parentElement;
      for (let depth = 0; box && box !== document.body && depth < 10; depth++, box = box.parentElement) {
        const t = textOf(box);
        if (t.length > 1500) break; // climbed out of the dialog
        if (PROMPT.test(t)) return NEVER.test(t) ? null : { btn, box, text: t };
      }
    }
    return null;
  }

  function hardClick(el) {
    el.click();
    if (!el.isConnected || !U.visible(el)) return;
    const r = el.getBoundingClientRect();
    const opts = { bubbles: true, cancelable: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
      el.dispatchEvent(new (type.startsWith("pointer") ? PointerEvent : MouseEvent)(type, opts));
    }
  }

  /** Accept the prompt if it is on screen. Returns {pct} when accepted. */
  async function tryAccept(force = false) {
    if (!enabled && !force) return null;
    const found = findPrompt();
    if (!found) return null;
    const last = recentlyClicked.get(found.btn) || 0;
    if (Date.now() - last < 700) return null; // a click is already in flight
    recentlyClicked.set(found.btn, Date.now());
    found.btn.click();
    let gone = await U.waitFor(() => !U.visible(found.btn), 600, 30);
    if (!gone) { hardClick(found.btn); gone = await U.waitFor(() => !U.visible(found.btn), 1500, 50); }
    if (!gone) return null;
    lastPct = (/(\d+)\s*%/.exec(found.text) || [])[1] || null;
    if (/other\s*coach/.test(found.text)) releaseCount++;
    acceptCount++;
    const note = `Accepted the site's ${lastPct ? lastPct + "% " : ""}service-charge prompt (your setting).`;
    if (window.BDR.Overlay && window.BDR.Flow && window.BDR.Flow.state().running) window.BDR.Overlay.log(note, "warn");
    console.info("[BD Rail helper]", note);
    return { pct: lastPct };
  }

  // ---- background watcher ------------------------------------------------
  let scheduled = false;
  const kick = () => {
    if (!enabled || scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => { scheduled = false; tryAccept(); });
  };
  new MutationObserver(kick).observe(document.documentElement, {
    childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "hidden", "aria-hidden"]
  });
  setInterval(kick, 400);

  const setEnabled = (b) => { enabled = !!(b && b.autoAcceptSurcharge); if (enabled) kick(); };
  chrome.storage.local.get("booking").then((d) => setEnabled(d.booking)).catch(() => {});
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.booking) setEnabled(changes.booking.newValue);
  });

  window.BDR.Prompts = Object.freeze({
    tryAccept,
    setEnabled,
    get enabled() { return enabled; },
    get releaseCount() { return releaseCount; },
    get acceptCount() { return acceptCount; },
    get lastPct() { return lastPct; }
  });
})();
