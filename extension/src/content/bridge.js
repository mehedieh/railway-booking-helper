/*
 * Live link between the railway tab and the app page (src/app/app.html).
 *
 * The app connects with chrome.tabs.connect(tabId, { name: "bdrail-app" }).
 * This tab then streams:
 *   - "state": page info + train list (on change, throttled)
 *   - "panel": the run panel (step, log, timer, action button) as it changes
 * and accepts commands: BOOK, START, STOP, PRIMARY, FOCUS_OTP, PASSENGERS, LOGIN, PING.
 * LOGIN fills the site's own login form (see login.js); the password is not kept.
 * It only reads the page and clicks the same controls you would; it never
 * calls the railway's API directly.
 */
(function () {
  "use strict";
  const { SITE, U, Flow, Overlay, Passengers, Login } = window.BDR;
  const PORT_NAME = "bdrail-app";
  const ports = new Set();
  let lastStateJson = "";
  let pending = null;

  function pageInfo() {
    const params = new URLSearchParams(location.search);
    const text = U.norm(document.body ? document.body.innerText.slice(0, 6000) : "");
    const path = location.pathname;
    const layout = document.querySelector(SITE.seat.layout);
    return {
      url: location.href,
      path,
      title: document.title,
      visible: document.visibilityState === "visible",
      onResults: path.startsWith(SITE.searchPath),
      // UNVERIFIED heuristic: the site shows a logout / profile link once signed in.
      signedIn: path.toLowerCase().includes("/login") || Login.hasLoginForm() ? false
        : /\blog ?out\b|\bsign ?out\b|my profile|my account|purchase history/.test(text) ? true : null,
      seatMapOpen: !!(layout && U.visible(layout)),
      otpOpen: Flow.otpOpen(),
      passengerForm: window.BDR.Passengers.detect(),
      loginForm: Login.hasLoginForm(),
      query: {
        from: params.get("fromcity") || "", to: params.get("tocity") || "",
        date: params.get("doj") || "", cls: params.get("class") || ""
      }
    };
  }

  const fullState = () => ({ page: pageInfo(), trains: Flow.snapshot().trains, run: Flow.state() });

  function post(port, msg) {
    try { port.postMessage(msg); } catch (_) { ports.delete(port); }
  }
  const broadcast = (msg) => ports.forEach((p) => post(p, msg));

  function pushState(force = false) {
    if (!ports.size) return;
    const state = fullState();
    const json = JSON.stringify(state);
    if (!force && json === lastStateJson) return;
    lastStateJson = json;
    broadcast({ type: "state", state, at: Date.now() });
  }

  function schedulePush() {
    if (pending || !ports.size) return;
    pending = setTimeout(() => { pending = null; pushState(); }, 500);
  }

  new MutationObserver(schedulePush).observe(document.documentElement, {
    childList: true, subtree: true, characterData: true, attributes: true,
    attributeFilter: ["class", "disabled", "style", "hidden"]
  });
  document.addEventListener("visibilitychange", schedulePush);
  setInterval(() => { if (ports.size) pushState(); }, 3000);

  Overlay.subscribe((panel) => broadcast({ type: "panel", panel }));

  const commands = {
    PING: () => ({ ok: true }),
    BOOK: (m) => Flow.book(m.booking, m.train, m.cls),
    START: (m) => Flow.start(m.booking),
    STOP: () => { Flow.stop(); return { ok: true }; },
    PRIMARY: () => ({ ok: Overlay.pressPrimary() }),
    FOCUS_OTP: () => {
      const input = document.querySelector(SITE.otp.input);
      document.querySelectorAll(SITE.otp.input).forEach((el) => {
        el.setAttribute("autocomplete", "one-time-code");
        el.setAttribute("inputmode", "numeric");
      });
      if (input) { input.scrollIntoView({ block: "center" }); input.focus(); }
      return { ok: !!input };
    },
    // Results that arrive after the human check are pushed as { type: "login" }.
    LOGIN: (m) => Login.signIn(m.username, m.password, (ev) => broadcast({ type: "login", result: ev })),
    OTP_INFO: () => window.BDR.Otp.info(),
    OTP_SUBMIT: (m) => window.BDR.Otp.submit(m.code),
    OTP_RESEND: () => window.BDR.Otp.resend(),
    LOGIN_CANCEL: () => { Login.cancel(); return { ok: true }; },
    PASSENGERS: (m) => (Array.isArray(m.profiles) ? Passengers.autofill(m.profiles, { onlyEmpty: !!m.onlyEmpty }) : { ok: false, note: "Invalid profiles." })
  };

  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== PORT_NAME || !port.sender || port.sender.id !== chrome.runtime.id) return;
    ports.add(port);
    port.onDisconnect.addListener(() => ports.delete(port));
    port.onMessage.addListener(async (msg) => {
      if (!msg || !Object.hasOwn(commands, msg.cmd)) return;
      let reply;
      try { reply = await commands[msg.cmd](msg); }
      catch (e) { reply = { ok: false, note: String(e?.message || e) }; }
      finally { if (msg.password) msg.password = ""; if (msg.code) msg.code = ""; }
      post(port, { type: "reply", id: msg.id, reply });
      pushState(true);
    });
    post(port, { type: "hello", version: chrome.runtime.getManifest().version });
    post(port, { type: "panel", panel: Overlay.getState() });
    lastStateJson = "";
    pushState(true);
  });
})();
