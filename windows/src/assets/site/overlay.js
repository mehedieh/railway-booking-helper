/*
 * On-page status panel. Lives in a shadow root so the railway site's
 * CSS cannot break it, and is hidden from printouts.
 */
(function () {
  "use strict";
  const { U } = window.BDR;

  let host = null, root = null, clockRAF = null;
  let primaryHandler = null;     // one-shot action (Confirm / Continue)
  let stopHandler = null;
  let restoreTitle = null;

  // Mirror of what the panel shows, streamed to the app page (see bridge.js).
  const S = { step: "Idle", mode: "IDLE", timer: null, primary: null, print: false, log: [], seq: 0 };
  const listeners = new Set();
  let notifyQueued = false;
  function notify() {
    S.seq++;
    if (notifyQueued) return;
    notifyQueued = true;
    queueMicrotask(() => { notifyQueued = false; const snap = getState(); listeners.forEach((fn) => { try { fn(snap); } catch (_) {} }); });
  }
  function getState() { return { ...S, log: S.log.slice(-80) }; }
  function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }
  const $ = (id) => root.getElementById(id);
  const ICON = { info: "•", ok: "✓", warn: "!", error: "×" };

  const CSS = `
    :host { all: initial; }
    .box { position: fixed; right: 16px; bottom: 16px; width: 320px; z-index: 2147483647;
      background: #15181E; color: #F2F4F7; border: 1px solid #343A45; border-radius: 18px;
      box-shadow: 0 14px 40px rgba(0,0,0,.45); padding: 12px 14px 14px;
      font: 12px/1.45 Inter, -apple-system, "Segoe UI", Roboto, Arial, sans-serif; }
    .head { display: flex; align-items: center; gap: 8px; }
    .led { width: 8px; height: 8px; border-radius: 50%; background: #6B7380; flex: none; }
    .led.live { background: #F5A623; box-shadow: 0 0 0 4px rgba(245,166,35,.18); }
    .led.dry { background: #4FB3FF; }
    .brand { font-weight: 800; letter-spacing: .08em; font-size: 11px; }
    .mode { margin-left: auto; font-size: 10px; font-weight: 800; letter-spacing: .1em;
      padding: 2px 8px; border-radius: 999px; background: #252A33; color: #AEB6C2; }
    .mode.live { background: #3A2A10; color: #F5A623; } .mode.dry { background: #102A3A; color: #4FB3FF; }
    .icon { all: unset; cursor: pointer; width: 22px; height: 22px; border-radius: 8px; text-align: center;
      line-height: 22px; color: #AEB6C2; } .icon:hover { background: #252A33; color: #fff; }
    .icon:focus-visible, button.b:focus-visible { outline: 2px solid #F5A623; outline-offset: 2px; }
    .min .body { display: none; }
    .step { margin-top: 10px; font-size: 15px; font-weight: 800; letter-spacing: .02em; }
    .row { display: none; justify-content: space-between; align-items: baseline; margin-top: 8px;
      padding: 7px 10px; border-radius: 10px; background: #1E232B; }
    .row span { color: #AEB6C2; font-size: 10px; font-weight: 700; letter-spacing: .1em; }
    .row b { font-variant-numeric: tabular-nums; font-size: 14px; color: #F5A623; }
    .clock { display: none; margin-top: 8px; text-align: center; }
    .clock .t { font-size: 22px; font-weight: 800; font-variant-numeric: tabular-nums; }
    .clock .s { font-size: 10px; color: #AEB6C2; }
    .log { margin-top: 10px; max-height: 150px; overflow: auto; border-top: 1px solid #2A3039; padding-top: 6px; }
    .log div { padding: 2px 0; word-break: break-word; color: #C4C9D2; }
    .log .ok { color: #5BD69A; } .log .warn { color: #F5C26B; } .log .error { color: #FF7A8A; }
    .btns { display: flex; gap: 8px; margin-top: 12px; }
    button.b { all: unset; box-sizing: border-box; flex: 1; text-align: center; cursor: pointer; padding: 9px 10px;
      border-radius: 12px; font-size: 12px; font-weight: 800; background: #252A33; color: #F2F4F7; }
    button.b:hover { filter: brightness(1.15); }
    button.primary { background: #F5A623; color: #17130B; display: none; }
    button.stop { background: #3A1820; color: #FF8C9C; }
    button.print { display: none; }
    @media (max-width: 560px) {
      .box { left: 8px; right: 8px; bottom: 8px; width: auto; border-radius: 24px; padding: 12px 14px 14px;
        background: #FFFFFF; color: #121826; border-color: #E3E7F0; box-shadow: 0 10px 30px rgba(20,32,90,.22); }
      .step { font-size: 14px; margin-top: 6px; }
      .log { max-height: 64px; border-top-color: #EEF0F5; }
      .log div { color: #4A5368; } .log .ok { color: #13803F; } .log .warn { color: #B4580A; } .log .error { color: #C9303A; }
      .row { background: #FFF0E6; } .row span { color: #B4580A; } .row b { color: #FF6B1A; }
      .mode { background: #FDEBE3; color: #F4581C; } .icon { color: #6B7489; } .icon:hover { background: #EEF0F5; color: #121826; }
      button.b { background: #F3F3F3; color: #111; padding: 11px 10px; border-radius: 999px; }
      button.primary { background: #F4581C; color: #fff; } button.stop { background: #FDECEE; color: #C9303A; }
      .clock .s { color: #6B7489; }
    }
  `;

  function ensure() {
    if (host && host.isConnected) return;
    host = document.createElement("div");
    host.id = "bdrail-helper-overlay";
    root = host.attachShadow({ mode: "open" });
    root.innerHTML = `
      <style>${CSS}</style>
      <div class="box" id="box" role="status" aria-live="polite">
        <div class="head">
          <span class="led" id="led"></span><span class="brand">BD RAIL HELPER</span>
          <span class="mode" id="mode">IDLE</span>
          <button class="icon" id="min" title="Minimise" aria-label="Minimise">–</button>
          <button class="icon" id="close" title="Hide panel" aria-label="Hide panel">×</button>
        </div>
        <div class="body">
          <div class="step" id="step">Idle</div>
          <div class="row" id="timerRow"><span id="timerLabel"></span><b id="timerVal"></b></div>
          <div class="clock" id="clockRow"><div class="t" id="clockVal"></div><div class="s" id="clockSrc"></div></div>
          <div class="log" id="log"></div>
          <div class="btns">
            <button class="b primary" id="primary"></button>
            <button class="b stop" id="stop">Stop</button>
          </div>
          <div class="btns"><button class="b print" id="print">Print / Save page as PDF</button></div>
        </div>
      </div>`;
    document.documentElement.appendChild(host);
    $("min").addEventListener("click", () => $("box").classList.toggle("min"));
    $("close").addEventListener("click", hide);
    $("stop").addEventListener("click", () => stopHandler && stopHandler());
    $("primary").addEventListener("click", () => {
      const fn = primaryHandler;
      clearPrimary();
      if (fn) fn();
    });
    $("print").addEventListener("click", () => window.print());
    if (!document.getElementById("bdrail-print-style")) {
      const st = document.createElement("style");
      st.id = "bdrail-print-style";
      st.textContent = "@media print { #bdrail-helper-overlay { display: none !important; } }";
      (document.head || document.documentElement).appendChild(st);
    }
  }

  function show() { ensure(); host.style.display = ""; }
  function hide() { if (host) host.style.display = "none"; stopClock(); }
  function reset() {
    S.log = []; S.print = false;
    ensure();
    $("log").textContent = ""; step("Idle"); mode("IDLE"); timer(null); clearPrimary(); stopClock();
    $("print").style.display = "none";
  }

  function step(text) { ensure(); $("step").textContent = String(text); S.step = String(text); notify(); }
  function mode(text) {
    ensure();
    const m = $("mode"), led = $("led");
    m.textContent = text;
    m.className = "mode" + (text === "LIVE" ? " live" : text === "DRY-RUN" ? " dry" : "");
    led.className = "led" + (text === "LIVE" ? " live" : text === "DRY-RUN" ? " dry" : "");
    S.mode = text; notify();
  }
  function timer(label, value) {
    ensure();
    S.timer = value == null ? null : { label, value }; notify();
    if (value == null) { $("timerRow").style.display = "none"; return; }
    $("timerRow").style.display = "flex";
    $("timerLabel").textContent = label;
    $("timerVal").textContent = value;
  }
  function log(text, level = "info") {
    ensure();
    const d = document.createElement("div");
    d.className = level;
    const t = new Date().toLocaleTimeString("en-GB", { hour12: false, timeZone: "Asia/Dhaka" });
    d.textContent = `${ICON[level] || ICON.info} ${t}  ${text}`;
    S.log.push({ t, text: String(text), level }); if (S.log.length > 120) S.log.shift(); notify();
    const box = $("log");
    box.appendChild(d);
    while (box.children.length > 60) box.removeChild(box.firstChild);
    box.scrollTop = box.scrollHeight;
  }

  /** Show the amber action button. It fires once, then hides itself. */
  function offer(label, fn) { ensure(); primaryHandler = fn; $("primary").textContent = label; $("primary").style.display = "block"; S.primary = label; notify(); }
  function clearPrimary() { S.primary = null; notify(); if (!root) return; primaryHandler = null; $("primary").style.display = "none"; }
  function onStop(fn) { stopHandler = fn; }
  function showPrint() { ensure(); $("print").style.display = "block"; S.print = true; notify(); }
  /** Remote buttons for the app page: same effect as clicking the panel. */
  function pressPrimary() { const fn = primaryHandler; clearPrimary(); if (fn) fn(); return !!fn; }
  function pressStop() { if (stopHandler) stopHandler(); }

  function startClock(offsetMs, sourceLabel) {
    ensure(); stopClock();
    $("clockRow").style.display = "block";
    $("clockSrc").textContent = sourceLabel;
    const tick = () => {
      $("clockVal").textContent = U.fmtClockDhaka12(Date.now() + offsetMs);
      clockRAF = requestAnimationFrame(tick);
    };
    tick();
  }
  function stopClock() {
    if (clockRAF !== null) { cancelAnimationFrame(clockRAF); clockRAF = null; }
    if (root) $("clockRow").style.display = "none";
  }

  // ---- Attention: sound + desktop notification + tab title ------------
  function beep() {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const now = ctx.currentTime;
      [0, 0.25, 0.5].forEach((t) => {
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.type = "sine"; o.frequency.value = 880;
        g.gain.setValueAtTime(0.0001, now + t);
        g.gain.exponentialRampToValueAtTime(0.3, now + t + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, now + t + 0.2);
        o.connect(g); g.connect(ctx.destination);
        o.start(now + t); o.stop(now + t + 0.22);
      });
      setTimeout(() => ctx.close(), 1500);
    } catch (_) { /* audio may be blocked until the page is clicked once */ }
  }

  function flashTitle(text) {
    if (restoreTitle === null) restoreTitle = document.title;
    document.title = `(!) ${text}`;
    const restore = () => {
      if (restoreTitle !== null) { document.title = restoreTitle; restoreTitle = null; }
      window.removeEventListener("focus", restore);
    };
    window.addEventListener("focus", restore);
  }

  function attention(title, message) {
    beep();
    flashTitle(title);
    chrome.runtime.sendMessage({ type: "NOTIFY", title, message }).catch(() => {});
  }

  window.BDR.Overlay = Object.freeze({
    show, hide, reset, step, mode, timer, log, offer, clearPrimary, onStop, showPrint,
    getState, subscribe, pressPrimary, pressStop,
    startClock, stopClock, attention
  });
})();
