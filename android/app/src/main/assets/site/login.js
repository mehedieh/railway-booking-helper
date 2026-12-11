/*
 * Sign in from the app: fills the railway site's OWN login form and presses
 * its LOGIN button — exactly what you would do by hand.
 *
 *  - Runs only when you press "Sign in" in the app.
 *  - The password goes straight into the site's field; it is never stored,
 *    logged or sent anywhere else.
 *  - Cloudflare's "Verify you are human" box is ticked by YOU on the railway
 *    page. The helper only waits until Cloudflare has accepted it, then
 *    presses LOGIN for you and reports back to the app.
 */
(function () {
  "use strict";
  const { SITE, U } = window.BDR;
  const L = SITE.login;
  const T = L.turnstile;

  const shown = (el) => el && !el.disabled && U.visible(el);

  function setNative(el, value) {
    el.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: value.slice(-1) || "a" }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    el.dispatchEvent(new Event("blur", { bubbles: true }));
  }

  // ---- Cloudflare Turnstile (read-only) ---------------------------------
  function turnstileWidget() {
    const els = [...document.querySelectorAll(T.widget)].filter((el) => !el.closest("#bdrail-helper-overlay"));
    return els.find(U.visible) || null;
  }
  function turnstileToken() {
    const inputs = [...document.querySelectorAll(T.token)];
    return inputs.map((i) => i.value).find((v) => v && v.length > 10) || "";
  }
  const turnstilePresent = () => !!(turnstileWidget() || document.querySelector(T.token));

  /** Other CAPTCHA kinds (image, reCAPTCHA, hCaptcha) — left for you on the site. */
  function otherCaptchaVisible() {
    return SITE.pause.captcha.some((sel) => [...document.querySelectorAll(sel)]
      .some((el) => U.visible(el) && !el.matches(T.widget) && !el.closest(T.widget)));
  }

  /** Locate the login form's fields, or null. */
  function findForm() {
    const pw = [...document.querySelectorAll(L.password)].find(shown);
    if (!pw) return null;
    const scope = pw.closest("form") || pw.closest("app-login, [class*='login' i]") || document;
    const inputs = [...scope.querySelectorAll("input")].filter(shown);
    let user = [...scope.querySelectorAll(L.username)].find((el) => shown(el) && el !== pw);
    if (!user) {
      const before = inputs.slice(0, inputs.indexOf(pw)).filter((el) => /^(text|tel|email|number)$/.test(el.type));
      user = before[before.length - 1] || null;
    }
    // The site's LOGIN button starts disabled, so look for it among visible buttons.
    const buttons = [...scope.querySelectorAll('button, input[type="submit"], [role="button"]')].filter((b) => U.visible(b));
    const submit = buttons.find((b) => L.submitText.test(U.norm(b.innerText || b.value))) ||
      buttons.find((b) => b.type === "submit") || null;
    return { user, pw, submit, form: pw.closest("form") };
  }

  const ERROR_NODES = '.alert, .error, .invalid-feedback, .text-danger, [role="alert"], .toast-message, .toast, .swal2-html-container, mat-error, small';
  function pageErrors() {
    return [...document.querySelectorAll(ERROR_NODES)]
      .map((node) => ({ node, text: (node.innerText || "").trim() }))
      .filter((e) => e.text && e.text.length < 200 && U.visible(e.node) && L.errorText.test(e.text));
  }

  const hasLoginForm = () => !!findForm();
  const submitReady = (f) => !!(f && f.submit && !f.submit.disabled && f.submit.getAttribute("aria-disabled") !== "true");

  /** Press LOGIN and watch what the site does with it. */
  async function submitAndWatch(f) {
    const stale = new Set(pageErrors().map((e) => e.node));
    const pressedAt = Date.now();
    if (f.submit) f.submit.click();
    else if (f.form) f.form.requestSubmit ? f.form.requestSubmit() : f.form.submit();
    else return { ok: false, state: "needs-user", note: "Couldn’t find the LOGIN button. Press it on the railway page." };

    const end = Date.now() + 20000;
    while (Date.now() < end) {
      await U.sleep(250);
      const errs = pageErrors();
      const fresh = errs.find((e) => !stale.has(e.node));
      const old = errs.find((e) => stale.has(e.node));
      const err = fresh ? fresh.text : (old && Date.now() - pressedAt > 3000 && hasLoginForm() ? old.text : null);
      if (err) {
        if (f.pw.isConnected) setNative(f.pw, "");
        return { ok: false, state: "error", note: `The site says: “${err}”` };
      }
      const otpLike = [...document.querySelectorAll('input[autocomplete="one-time-code"], input[name*="otp" i], input[id*="otp" i]')].some(U.visible);
      if (otpLike) return { ok: false, state: "needs-user", note: "The site sent a login code — enter it on the railway page." };
      if (!hasLoginForm() && !location.pathname.toLowerCase().includes(L.path)) return { ok: true, state: "signed-in", note: "Signed in." };
    }
    return { ok: false, state: "needs-user", note: "No response from the site yet — check the railway page." };
  }

  let waiting = null; // { cancel }

  /**
   * After you tick "Verify you are human": wait for Cloudflare's token, then
   * press LOGIN once. Reports the outcome through report(). Gives up after
   * 5 minutes. If you press LOGIN yourself, that counts too.
   */
  function awaitHumanCheck(report) {
    if (waiting) waiting.cancel();
    let cancelled = false;
    waiting = { cancel: () => { cancelled = true; } };
    (async () => {
      const end = Date.now() + 5 * 60_000;
      while (!cancelled && Date.now() < end) {
        await U.sleep(300);
        const f = findForm();
        if (!f) {
          if (!location.pathname.toLowerCase().includes(L.path)) { report({ ok: true, state: "signed-in", note: "Signed in." }); return; }
          continue;
        }
        if (!f.pw.value) { report({ ok: false, state: "error", note: "The password box was cleared — please sign in again." }); return; }
        if (turnstileToken() && submitReady(f)) {
          await U.sleep(150);
          report({ ok: false, state: "verifying", note: "Verified — signing in…" });
          report(await submitAndWatch(f));
          return;
        }
      }
      if (!cancelled) report({ ok: false, state: "error", note: "The human check wasn’t completed in time. Try again." });
    })().finally(() => { waiting = null; });
  }

  /**
   * Fill the form, then:
   *  - no check needed  -> press LOGIN, resolve with the result;
   *  - Turnstile shown  -> resolve { state: "captcha" } and keep watching;
   *                        later results go to onEvent().
   */
  async function signIn(username, password, onEvent) {
    const user = String(username || "").trim();
    let pass = String(password || "");
    if (!user || !pass) return { ok: false, state: "error", note: "Enter your mobile number and password." };

    const f = findForm();
    if (!f) return { ok: false, state: "no-form", note: "The login form isn’t on this page." };
    if (!f.user) return { ok: false, state: "needs-user", note: "Couldn’t find the mobile-number box. Please sign in on the site." };

    setNative(f.user, user);
    setNative(f.pw, pass);
    pass = ""; // drop our copy right away

    // The Turnstile box appears a moment after typing; LOGIN stays disabled until it passes.
    const settled = await U.waitFor(() => (turnstilePresent() || otherCaptchaVisible() || submitReady(findForm())) || null, 4000, 150);
    const form = findForm() || f;

    if (otherCaptchaVisible()) {
      return { ok: false, state: "needs-user", note: "The site wants a CAPTCHA. Your details are filled in — solve it and press LOGIN on the railway page." };
    }
    // Cloudflare often passes you without a tick: give it a moment first.
    if (turnstilePresent()) await U.waitFor(() => turnstileToken() || null, 2500, 150);
    if (turnstilePresent() && !turnstileToken()) {
      const w = turnstileWidget();
      if (w) w.scrollIntoView({ block: "center" });
      awaitHumanCheck((ev) => { try { onEvent && onEvent(ev); } catch (_) {} });
      return { ok: false, state: "captcha", note: "Tick “Verify you are human” on the railway page — I’ll press LOGIN for you." };
    }
    if (turnstileToken()) await U.waitFor(() => submitReady(findForm()) || null, 2000, 100);
    if (!settled && !submitReady(findForm() || form)) {
      return { ok: false, state: "needs-user", note: "LOGIN is still greyed out — check the railway page." };
    }
    return submitAndWatch(findForm() || form);
  }

  function cancel() { if (waiting) waiting.cancel(); }

  window.BDR.Login = Object.freeze({ signIn, cancel, hasLoginForm, turnstilePresent });
})();
