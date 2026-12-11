/*
 * Sign in from the app: fills the railway site's OWN login form and presses
 * its Login button — exactly what you would do by hand.
 *
 *  - Runs only when you press "Sign in" in the app.
 *  - The password is passed straight to the form field; it is never stored,
 *    logged or sent anywhere else.
 *  - CAPTCHA, OTP or anything unexpected is left for you on the site.
 */
(function () {
  "use strict";
  const { SITE, U } = window.BDR;
  const L = SITE.login;

  const shown = (el) => el && !el.disabled && U.visible(el);

  function setNative(el, value) {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    el.dispatchEvent(new Event("blur", { bubbles: true }));
  }

  function captchaVisible() {
    return SITE.pause.captcha.some((sel) => [...document.querySelectorAll(sel)].some(U.visible));
  }

  /** Locate the login form's fields, or null. */
  function findForm() {
    const pw = [...document.querySelectorAll(L.password)].find(shown);
    if (!pw) return null;
    const scope = pw.closest("form") || pw.closest("app-login, [class*='login' i]") || document;
    const inputs = [...scope.querySelectorAll("input")].filter(shown);
    let user = [...scope.querySelectorAll(L.username)].find((el) => shown(el) && el !== pw);
    if (!user) {
      // Fallback: the last visible text-like input before the password field.
      const before = inputs.slice(0, inputs.indexOf(pw)).filter((el) => /^(text|tel|email|number)$/.test(el.type));
      user = before[before.length - 1] || null;
    }
    const buttons = [...scope.querySelectorAll('button, input[type="submit"], [role="button"]')].filter(shown);
    const submit = buttons.find((b) => L.submitText.test(U.norm(b.innerText || b.value))) ||
      buttons.find((b) => b.type === "submit") || null;
    return { user, pw, submit, form: pw.closest("form") };
  }

  const ERROR_NODES = '.alert, .error, .invalid-feedback, .text-danger, [role="alert"], .toast-message, .swal2-html-container, mat-error, small';

  /** Visible error messages as [{ node, text }]. */
  function pageErrors() {
    return [...document.querySelectorAll(ERROR_NODES)]
      .map((node) => ({ node, text: (node.innerText || "").trim() }))
      .filter((e) => e.text && e.text.length < 200 && U.visible(e.node) && L.errorText.test(e.text));
  }

  const hasLoginForm = () => !!findForm();

  async function signIn(username, password) {
    const user = String(username || "").trim();
    let pass = String(password || "");
    if (!user || !pass) return { ok: false, state: "error", note: "Enter your mobile number and password." };

    const f = findForm();
    if (!f) return { ok: false, state: "no-form", note: "The login form isn’t on this page." };
    if (!f.user) return { ok: false, state: "needs-user", note: "Couldn’t find the mobile-number box. Please sign in on the site." };

    setNative(f.user, user);
    setNative(f.pw, pass);
    pass = ""; // drop our copy right away
    await U.sleep(250);

    if (captchaVisible()) {
      return { ok: false, state: "needs-user", note: "The site wants a CAPTCHA. Your details are filled in — solve it and press Login on the railway tab." };
    }
    // Errors already on screen are from an earlier attempt; only trust them
    // if they are still there after the site had time to react.
    const stale = new Set(pageErrors().map((e) => e.node));
    const pressedAt = Date.now();
    if (f.submit) f.submit.click();
    else if (f.form) f.form.requestSubmit ? f.form.requestSubmit() : f.form.submit();
    else return { ok: false, state: "needs-user", note: "Couldn’t find the Login button. Press it on the railway tab." };

    // Watch what the site does with it.
    const end = Date.now() + 15000;
    while (Date.now() < end) {
      await U.sleep(250);
      const errs = pageErrors();
      const fresh = errs.find((e) => !stale.has(e.node));
      const old = errs.find((e) => stale.has(e.node));
      const err = fresh ? fresh.text : (old && Date.now() - pressedAt > 3000 && hasLoginForm() ? old.text : null);
      if (err) { f.pw.isConnected && setNative(f.pw, ""); return { ok: false, state: "error", note: `The site says: “${err}”` }; }
      if (captchaVisible()) return { ok: false, state: "needs-user", note: "The site asked for a CAPTCHA — finish on the railway tab." };
      const otpLike = [...document.querySelectorAll('input[autocomplete="one-time-code"], input[name*="otp" i], input[id*="otp" i]')].some(U.visible);
      if (otpLike) return { ok: false, state: "needs-user", note: "The site sent a login code — enter it on the railway tab." };
      if (!hasLoginForm()) return { ok: true, state: "submitted", note: "Signed in." };
    }
    return { ok: false, state: "needs-user", note: "No response from the site yet — check the railway tab." };
  }

  window.BDR.Login = Object.freeze({ signIn, hasLoginForm });
})();
