/*
 * OTP from the app: you type the SMS code in the helper app; this puts it
 * into the railway site's own OTP boxes and presses its Verify button.
 * The code is used once and never stored. Payment that follows stays on the
 * railway page, in your hands.
 */
(function () {
  "use strict";
  const { SITE, U } = window.BDR;
  const O = SITE.otp;
  const CLICKABLE = 'button, [role="button"], input[type="button"], input[type="submit"], a';

  const container = () => {
    const el = document.querySelector(O.container);
    return el && U.visible(el) ? el : null;
  };

  function boxes(root) {
    let list = [...root.querySelectorAll(O.input)].filter((el) => U.visible(el) && !el.disabled);
    if (!list.length) {
      list = [...root.querySelectorAll("input")].filter((el) => U.visible(el) && !el.disabled &&
        /^(text|tel|number|password)$/.test(el.type || "text"));
    }
    return list;
  }

  const textOf = (el) => U.norm(el.innerText || el.value || el.textContent || "");
  const buttons = (root) => [...root.querySelectorAll(CLICKABLE)].filter((b) => U.visible(b));
  const verifyBtn = (root) => buttons(root).find((b) => O.verifyText.test(textOf(b)) && !O.resendText.test(textOf(b))) || null;
  const resendBtn = (root) => buttons(root).find((b) => O.resendText.test(textOf(b))) || null;
  const enabled = (b) => !!b && !b.disabled && b.getAttribute("aria-disabled") !== "true" && !/\bdisabled\b/.test(b.className);

  function errors(root) {
    return [...root.querySelectorAll("*")]
      .filter((el) => el.children.length === 0 && U.visible(el) && !el.matches("input, button"))
      .map((el) => (el.innerText || el.textContent || "").trim())
      .filter((t) => t && t.length < 160 && O.errorText.test(t));
  }

  function setNative(el, value) {
    el.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: value.slice(-1) || "0" }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function info() {
    const root = container();
    if (!root) return { ok: true, open: false };
    const list = boxes(root);
    const max = list.length === 1 ? parseInt(list[0].getAttribute("maxlength"), 10) : list.length;
    const rs = resendBtn(root);
    return { ok: true, open: true, length: Number.isFinite(max) && max > 0 && max < 12 ? max : null, canResend: enabled(rs) };
  }

  async function submit(rawCode) {
    let code = String(rawCode || "").replace(/\D/g, "");
    const root = container();
    if (!root) return { ok: false, state: "closed", note: "The OTP window isn’t open on the railway page." };
    const list = boxes(root);
    if (!list.length) return { ok: false, state: "needs-user", note: "Couldn’t find the OTP boxes — enter it on the railway page." };
    const want = list.length > 1 ? list.length : null;
    if (!code || (want && code.length !== want)) {
      return { ok: false, state: "error", note: want ? `Enter all ${want} digits.` : "Enter the code from the SMS." };
    }
    const before = new Set(errors(root));
    if (list.length > 1) {
      for (let i = 0; i < list.length; i++) { setNative(list[i], code[i]); await U.sleep(40); }
    } else {
      setNative(list[0], code);
    }
    code = "";
    const btn = await U.waitFor(() => { const b = verifyBtn(root); return enabled(b) ? b : null; }, 2500, 100);
    if (!btn) return { ok: false, state: "needs-user", note: "Code filled in. Press Verify on the railway page." };
    btn.click();

    const end = Date.now() + 15000;
    while (Date.now() < end) {
      await U.sleep(250);
      if (!container()) return { ok: true, state: "verified", note: "Code accepted." };
      const fresh = errors(root).find((t) => !before.has(t));
      if (fresh) {
        boxes(root).forEach((el) => setNative(el, ""));
        return { ok: false, state: "error", note: `The site says: “${fresh}”` };
      }
    }
    return { ok: false, state: "needs-user", note: "No answer yet — check the railway page." };
  }

  function resend() {
    const root = container();
    const b = root && resendBtn(root);
    if (!enabled(b)) return { ok: false, note: "Resend isn’t available yet." };
    b.click();
    return { ok: true, note: "Asked the site to send a new code." };
  }

  window.BDR.Otp = Object.freeze({ info, submit, resend });
})();
