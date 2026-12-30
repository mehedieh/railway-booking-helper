"use strict";
/*
 * BD Rail Helper for Windows (v2.6.0)
 * Windows port of the Android app: two views in one window.
 *   - appView:  the helper interface (assets/ui), exact Android UI in a side panel
 *   - siteView: the real eticket.railway.gov.bd, signed in as you, helper injected
 * Desktop improvement: both stay visible side by side; the railway page keeps
 * running at full speed while you use the helper. Closing the window minimises
 * to the tray so a scheduled start still fires; Quit lives in the tray/menu.
 */
const { app, BrowserWindow, WebContentsView, ipcMain, session, shell, Notification,
        Tray, Menu, powerSaveBlocker, dialog, nativeImage } = require("electron");
const path = require("path");
const fs = require("fs");
const { Store } = require("./store");
const TimeSync = require("./timesync");
const { buildBundle } = require("./bundle");

const SITE_ORIGIN = "https://eticket.railway.gov.bd";
const VERSION = require("../package.json").version;
const SITE_READ_KEYS = new Set(["booking"]);
const SITE_WRITE_KEYS = new Set(["lastRun"]);
const ROUTE_TIMEOUT_MS = 25000;
const RESUME_TTL_MS = 120000;
const TOOLBAR_H = 48;

let win = null, appView = null, siteView = null, toolbarView = null, tray = null;
let store = null, bundle = null;
let siteReady = false, panelVisible = true, siteStatusText = "Railway site · helper attached";
let routeSeq = 0;
const routeWaiters = new Map();
let resumeToken = null, resumeSavedAt = 0;
let alarmTimer = null, awakeId = null, quitting = false, wokeByAlarm = false;
let lastNotifyAt = 0;

const isRailway = (url) => typeof url === "string" && (url === SITE_ORIGIN || url.startsWith(SITE_ORIGIN + "/"));
const ok = (note) => (note ? { ok: true, note } : { ok: true });
const fail = (note) => ({ ok: false, note });

// ------------------------------------------------------------------ layout
function layout() {
  if (!win || win.isDestroyed()) return;
  const { width, height } = win.getContentBounds();
  const narrow = width < 860;
  const panelW = !panelVisible ? 0 : narrow ? width : Math.min(460, Math.max(400, Math.round(width * 0.34)));
  appView.setBounds({ x: 0, y: 0, width: panelW, height });
  appView.setVisible(panelW > 0);
  const siteX = narrow && panelVisible ? width : panelW; // narrow: helper covers, site keeps running behind
  toolbarView.setBounds({ x: siteX, y: 0, width: Math.max(0, width - siteX), height: TOOLBAR_H });
  toolbarView.setVisible(width - siteX > 0);
  siteView.setBounds({ x: siteX, y: TOOLBAR_H, width: Math.max(0, width - siteX), height: Math.max(0, height - TOOLBAR_H) });
  siteView.setVisible(width - siteX > 0);
  pushToolbarState();
}
function pushToolbarState() {
  if (!toolbarView || toolbarView.webContents.isDestroyed()) return;
  const wc = siteView.webContents;
  toolbarView.webContents.send("bdr:toolbar-state", {
    url: wc.getURL(), status: siteStatusText, panelVisible,
    canGoBack: wc.navigationHistory ? wc.navigationHistory.canGoBack() : wc.canGoBack(),
    canGoForward: wc.navigationHistory ? wc.navigationHistory.canGoForward() : wc.canGoForward()
  });
}
function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
}

// --------------------------------------------------------------- messaging
function replyTo(view, channel, id, data) {
  if (!id || !view || view.webContents.isDestroyed()) return;
  view.webContents.send(channel, JSON.stringify({ kind: "reply", id, data: data === undefined ? null : data }));
}
function emit(name, data) {
  if (!appView || appView.webContents.isDestroyed()) return;
  appView.webContents.send("bdr:app-reply", JSON.stringify({ kind: "event", name, data: data === undefined ? null : data }));
}
function toSite(msg) {
  if (!siteView || siteView.webContents.isDestroyed()) return;
  siteView.webContents.send("bdr:site-reply", JSON.stringify(msg));
}
function broadcastChanged(changes) {
  if (!changes || !Object.keys(changes).length) return;
  emit("changed", changes);
  const forSite = {};
  for (const k of SITE_READ_KEYS) if (k in changes) forSite[k] = changes[k];
  if (Object.keys(forSite).length) toSite({ kind: "changed", data: forSite });
}
function attention(title, message) {
  const now = Date.now();
  if (now - lastNotifyAt < 800) return; // avoid notification spam from the page
  lastNotifyAt = now;
  try { shell.beep(); } catch (_) {}
  if (win && !win.isFocused()) win.flashFrame(true);
  if (Notification.isSupported()) {
    const n = new Notification({ title: String(title || "BD Rail Helper"), body: String(message || ""), icon: fs.existsSync(path.join(__dirname, "..", "assets", "icon.png")) ? path.join(__dirname, "..", "assets", "icon.png") : undefined });
    n.on("click", showWindow);
    n.show();
  }
}
function phoneStatus() {
  return { notifications: Notification.isSupported(), exactAlarms: true, sdk: process.platform, platform: "windows" };
}

// ------------------------------------------------------------ app messages
function onAppMessage(raw) {
  let m; try { m = JSON.parse(raw); } catch (_) { return; }
  const id = m.id || 0, data = m.data, obj = data && typeof data === "object" ? data : {};
  const reply = (d) => replyTo(appView, "bdr:app-reply", id, d);
  switch (m.kind) {
    case "hello":
      reply({ version: VERSION, siteReady, woke: wokeByAlarm, status: phoneStatus() });
      toSite({ kind: "connect" });
      break;
    case "storageGet": reply(store.get(Store.keysOf(data))); break;
    case "storageSet": broadcastChanged(store.set(obj)); reply(true); break;
    case "storageRemove": broadcastChanged(store.remove(Store.keysOf(data) || [])); reply(true); break;
    case "toSite": {
      if (!siteReady) { reply(fail("The railway page is still loading.")); break; }
      const rid = ++routeSeq;
      routeWaiters.set(rid, id);
      toSite({ kind: "route", id: rid, data: data === undefined ? null : data });
      setTimeout(() => {
        if (routeWaiters.delete(rid)) replyTo(appView, "bdr:app-reply", id, { ...fail("The railway page did not answer."), timeout: true });
      }, ROUTE_TIMEOUT_MS);
      break;
    }
    case "portPost": toSite({ kind: "portMsg", data: data === undefined ? null : data }); reply(siteReady); break;
    case "navigate":
      if (isRailway(obj.url)) { siteReady = false; siteView.webContents.loadURL(obj.url); reply(true); } else reply(false);
      break;
    case "reloadSite": siteReady = false; siteView.webContents.reload(); reply(true); break;
    case "showSite": panelVisible = win.getContentBounds().width < 860 ? false : panelVisible; layout(); showWindow(); siteView.webContents.focus(); reply(true); break;
    case "showApp": panelVisible = true; layout(); showWindow(); appView.webContents.focus(); reply(true); break;
    case "siteStatus": siteStatusText = String(obj.text || "Railway site · helper attached"); pushToolbarState(); reply(true); break;
    case "timeSync": TimeSync.run().then(reply).catch((e) => reply({ error: String(e.message || e) })); break;
    case "setAlarm": reply(setAlarm(Number(obj.at) || 0)); break;
    case "cancelAlarm": cancelAlarm(); reply(true); break;
    case "keepAwake":
      if (obj.on && awakeId === null) awakeId = powerSaveBlocker.start("prevent-display-sleep");
      if (!obj.on && awakeId !== null) { powerSaveBlocker.stop(awakeId); awakeId = null; }
      reply(true); break;
    case "notify": attention(obj.title || "BD Rail Helper", obj.message || ""); reply(true); break;
    case "status": reply(phoneStatus()); break;
    case "requestNotifications":
      attention("BD Rail Helper", "Notifications are on. You'll be alerted when the booking needs you.");
      if (process.platform === "win32") shell.openExternal("ms-settings:notifications").catch(() => {});
      reply(true); break;
    case "openAlarmSettings":
      dialog.showMessageBox(win, { type: "info", title: "Scheduled starts on Windows",
        message: "Keep BD Rail Helper running (it stays in the system tray when you close the window) and it will wake itself 2 minutes before your scheduled start. For a start while the PC is asleep, also turn on wake timers in Windows power settings." }).catch(() => {});
      reply(true); break;
    case "openBatterySettings":
      if (process.platform === "win32") shell.openExternal("ms-settings:powersleep").catch(() => {});
      reply(true); break;
    case "printSite": printSite(); reply(true); break;
    case "signOutSite": signOut().then(() => reply(true)); break;
    case "toast": siteStatusText = String(obj.text || ""); pushToolbarState(); reply(true); break;
    default: reply(null);
  }
}

// ----------------------------------------------------------- site messages
function onSiteMessage(raw) {
  if (!isRailway(siteView.webContents.getURL())) return; // only the railway origin may talk
  let m; try { m = JSON.parse(raw); } catch (_) { return; }
  siteReady = true; // any valid message proves the injected bridge is alive
  const id = m.id || 0, data = m.data, obj = data && typeof data === "object" ? data : {};
  const reply = (d) => replyTo(siteView, "bdr:site-reply", id, d);
  switch (m.kind) {
    case "hello": {
      siteReady = true;
      const url = String(obj.url || "");
      if (url.startsWith(SITE_ORIGIN + "/booking/train/search")) store.putRaw("lastSiteUrl", url);
      toSite({ kind: "connect" });
      emit("siteHello", { url });
      pushToolbarState();
      break;
    }
    case "runtime": reply(handleRuntime(obj)); break;
    case "storageGet": {
      const keys = (Store.keysOf(data) || [...SITE_READ_KEYS]).filter((k) => SITE_READ_KEYS.has(k));
      reply(store.get(keys));
      break;
    }
    case "storageSet": {
      const allowed = {};
      for (const k of SITE_WRITE_KEYS) if (k in obj) allowed[k] = obj[k];
      broadcastChanged(store.set(allowed));
      reply(true);
      break;
    }
    case "storageRemove": reply(false); break;
    case "routeReply": {
      const appId = routeWaiters.get(id);
      if (appId !== undefined) { routeWaiters.delete(id); replyTo(appView, "bdr:app-reply", appId, data); }
      break;
    }
    case "portPost": emit("port", data); break;
    case "print": printSite(); break;
  }
}
function handleRuntime(msg) {
  const now = Date.now();
  switch (msg.type) {
    case "SAVE_RESUME":
      resumeToken = { booking: msg.booking || {}, attempt: Math.min(1000000, Math.max(1, msg.attempt || 1)),
                      scheduleId: typeof msg.scheduleId === "string" ? msg.scheduleId : null };
      resumeSavedAt = now;
      return ok();
    case "TAKE_RESUME": {
      const t = resumeToken; resumeToken = null;
      return { ok: true, token: t && now - resumeSavedAt < RESUME_TTL_MS ? t : null };
    }
    case "NOTIFY":
      attention(msg.title || "BD Rail Helper", msg.message || "");
      emit("attention", { title: msg.title || "BD Rail Helper", message: msg.message || "", at: now });
      return ok();
    case "SCHEDULE_STARTED": emit("scheduleStarted", msg); return ok();
    case "CANCEL_SCHEDULE": emit("cancelSchedule", msg); return ok();
    default: return fail("Unknown request.");
  }
}

// ------------------------------------------------------------------- alarm
function setAlarm(at) {
  cancelAlarm();
  const delay = at - Date.now();
  if (delay > 0) {
    alarmTimer = setTimeout(() => {
      wokeByAlarm = true;
      showWindow();
      emit("wake", { at: Date.now() });
      attention("BD Rail Helper", "Your scheduled auto-book starts in about 2 minutes.");
    }, Math.min(delay, 2147483647));
    if (alarmTimer.unref) alarmTimer.unref();
  }
  return { exact: true };
}
function cancelAlarm() { if (alarmTimer) { clearTimeout(alarmTimer); alarmTimer = null; } }

// ------------------------------------------------------------------ helpers
function printSite() {
  siteView.webContents.print({ printBackground: true }, (success, reason) => {
    if (!success && reason !== "cancelled") siteStatusText = "Printing isn't available here.";
    pushToolbarState();
  });
}
async function signOut() {
  const ses = siteView.webContents.session;
  await ses.clearStorageData({ origin: SITE_ORIGIN }).catch(() => {});
  await ses.clearCache().catch(() => {});
  siteReady = false;
  siteView.webContents.loadURL(SITE_ORIGIN + "/");
}
function openExternal(url) {
  if (/^(https?|mailto|tel):/i.test(url)) shell.openExternal(url).catch(() => {});
  else if (/^(bkash|nagad|intent):/i.test(url)) {
    // Payment-app deep links: try the registered protocol, ignore failures.
    shell.openExternal(url).catch(() => { siteStatusText = "No app on this PC can open that payment link — pay on the railway page instead."; pushToolbarState(); });
  }
}

// -------------------------------------------------------------------- setup
function createWindow() {
  const saved = store.get(["__windowBounds"]).__windowBounds || {};
  win = new BrowserWindow({
    width: saved.width || 1380, height: saved.height || 900,
    x: saved.x, y: saved.y, minWidth: 430, minHeight: 640,
    title: "BD Rail Helper", icon: fs.existsSync(path.join(__dirname, "..", "assets", "icon.png")) ? path.join(__dirname, "..", "assets", "icon.png") : undefined,
    backgroundColor: "#EDEDED", show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false }
  });
  win.removeMenu();
  buildMenu();

  const appSes = session.fromPartition("persist:app");
  const siteSes = session.fromPartition("persist:site");
  for (const ses of [appSes, siteSes]) {
    ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
    ses.on("will-download", (_e, item) => {
      const dir = app.getPath("downloads");
      let name = item.getFilename() || "bd-rail-download";
      let dest = path.join(dir, name), i = 1;
      while (fs.existsSync(dest)) { const ext = path.extname(name); dest = path.join(dir, `${path.basename(name, ext)} (${i++})${ext}`); }
      item.setSavePath(dest);
      item.once("done", (_ev, state) => {
        if (state === "completed") attention("Download finished", dest);
      });
    });
  }

  appView = new WebContentsView({ webPreferences: {
    session: appSes, preload: path.join(__dirname, "preload-app.js"),
    contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
  toolbarView = new WebContentsView({ webPreferences: {
    preload: path.join(__dirname, "preload-toolbar.js"),
    contextIsolation: true, nodeIntegration: false, sandbox: true } });
  siteView = new WebContentsView({ webPreferences: {
    session: siteSes, preload: path.join(__dirname, "preload-site.js"),
    contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: false } });

  win.contentView.addChildView(siteView);
  win.contentView.addChildView(toolbarView);
  win.contentView.addChildView(appView);

  appView.webContents.setWindowOpenHandler(({ url }) => { openExternal(url); return { action: "deny" }; });
  appView.webContents.on("will-navigate", (e, url) => { if (!url.startsWith("file://")) { e.preventDefault(); openExternal(url); } });
  siteView.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) siteView.webContents.loadURL(url); else openExternal(url);
    return { action: "deny" };
  });
  siteView.webContents.on("will-navigate", (e, url) => {
    if (!/^(https?|about|blob|data):/i.test(url)) { e.preventDefault(); openExternal(url); }
  });
  const nav = () => { pushToolbarState(); };
  siteView.webContents.on("did-start-navigation", (_e, url, _inPlace, isMainFrame) => {
    if (isMainFrame) { siteReady = false; emit("siteNav", { url }); }
    nav();
  });
  siteView.webContents.on("did-navigate", nav);
  siteView.webContents.on("did-navigate-in-page", nav);
  siteView.webContents.on("page-title-updated", nav);
  siteView.webContents.on("dom-ready", async () => {
    nav();
    if (!isRailway(siteView.webContents.getURL())) return;
    try {
      const injected = await siteView.webContents.executeJavaScript("!!window.__bdrBundle");
      if (!injected) await siteView.webContents.executeJavaScript(bundle);
    } catch (_) {}
  });

  const last = store.getRaw("lastSiteUrl");
  siteView.webContents.loadURL(last && isRailway(last) ? last : SITE_ORIGIN + "/");
  toolbarView.webContents.loadFile(path.join(__dirname, "toolbar.html"));
  appView.webContents.loadFile(path.join(__dirname, "assets", "ui", "index.html"));

  win.on("resize", layout);
  win.on("focus", () => { win.flashFrame(false); emit("resume", { status: phoneStatus() }); });
  win.on("close", (e) => {
    store.set({ __windowBounds: win.getBounds() });
    if (!quitting) { // stay alive in the tray so scheduled starts still fire
      e.preventDefault(); win.hide();
      if (!store.getFlag("trayHintShown")) {
        store.setFlag("trayHintShown");
        attention("BD Rail Helper is still running", "It stays in the system tray so scheduled bookings fire on time. Right-click the tray icon to quit.");
      }
    }
  });
  win.once("ready-to-show", () => { layout(); win.show(); });
  layout();
}

function buildMenu() {
  const template = [
    { label: "File", submenu: [
      { label: "Show helper panel", accelerator: "Ctrl+H", click: () => { panelVisible = !panelVisible; layout(); } },
      { label: "Start with Windows", type: "checkbox",
        checked: process.platform === "win32" && app.getLoginItemSettings().openAtLogin,
        click: (item) => { if (process.platform === "win32") app.setLoginItemSettings({ openAtLogin: item.checked }); } },
      { type: "separator" },
      { label: "Quit BD Rail Helper", accelerator: "Ctrl+Q", click: () => { quitting = true; app.quit(); } }
    ]},
    { label: "Railway page", submenu: [
      { label: "Reload", accelerator: "Ctrl+R", click: () => siteView.webContents.reload() },
      { label: "Back", accelerator: "Alt+Left", click: () => siteView.webContents.navigationHistory.goBack() },
      { label: "Forward", accelerator: "Alt+Right", click: () => siteView.webContents.navigationHistory.goForward() },
      { label: "Railway home", click: () => siteView.webContents.loadURL(SITE_ORIGIN + "/") },
      { label: "Print / save as PDF", accelerator: "Ctrl+P", click: printSite },
      { label: "Open in browser", click: () => openExternal(siteView.webContents.getURL()) },
      { type: "separator" },
      { label: "Zoom in", accelerator: "Ctrl+=", click: () => siteView.webContents.setZoomLevel(siteView.webContents.getZoomLevel() + 0.5) },
      { label: "Zoom out", accelerator: "Ctrl+-", click: () => siteView.webContents.setZoomLevel(siteView.webContents.getZoomLevel() - 0.5) },
      { label: "Reset zoom", accelerator: "Ctrl+0", click: () => siteView.webContents.setZoomLevel(0) }
    ]},
    { label: "Help", submenu: [
      { label: "About BD Rail Helper", click: () => dialog.showMessageBox(win, { type: "info", title: "About",
        message: `BD Rail Helper v${VERSION} for Windows`,
        detail: "The Android v2.6.0 helper, rebuilt for Windows. It clicks the same buttons you would on eticket.railway.gov.bd, signed in as you. It never types CAPTCHA codes, never touches payment, asks once before CONTINUE PURCHASE (or stops there in practice mode), and keeps retrying until seats appear or you press Stop. Max 4 seats. Use it for your own journeys." }) },
      { label: "Railway e-ticket site", click: () => openExternal(SITE_ORIGIN + "/") }
    ]}
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createTray() {
  try {
    const icon = nativeImage.createFromPath(path.join(__dirname, "..", "assets", "icon.png")).resize({ width: 16, height: 16 });
    tray = new Tray(icon);
    tray.setToolTip("BD Rail Helper");
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: "Open BD Rail Helper", click: showWindow },
      { label: "Railway page", click: () => { showWindow(); siteView.webContents.focus(); } },
      { type: "separator" },
      { label: "Quit", click: () => { quitting = true; app.quit(); } }
    ]));
    tray.on("click", showWindow);
  } catch (_) { tray = null; }
}

ipcMain.on("bdr:app-message", (e, raw) => { if (appView && e.sender === appView.webContents) onAppMessage(raw); });
ipcMain.on("bdr:site-message", (e, raw) => { if (siteView && e.sender === siteView.webContents) onSiteMessage(raw); });
ipcMain.on("bdr:toolbar", (e, action) => {
  if (!toolbarView || e.sender !== toolbarView.webContents) return;
  const wc = siteView.webContents;
  if (action === "toggle") { panelVisible = !panelVisible; layout(); }
  else if (action === "back") wc.navigationHistory.goBack();
  else if (action === "forward") wc.navigationHistory.goForward();
  else if (action === "reload") wc.reload();
  else if (action === "home") wc.loadURL(SITE_ORIGIN + "/");
  else if (action === "print") printSite();
  else if (action === "external") openExternal(wc.getURL());
});

if (process.env.BDR_SMOKE) app.commandLine.appendSwitch("ignore-certificate-errors"); // test VMs behind a TLS proxy
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
else {
  app.on("second-instance", showWindow);
  app.whenReady().then(() => {
    if (process.platform === "win32") app.setAppUserModelId("bd.rail.helper.windows");
    store = new Store(path.join(app.getPath("userData"), "store.json"));
    bundle = buildBundle(VERSION);
    createWindow();
    createTray();
    if (process.env.BDR_SMOKE) { // diagnostics: BDR_SMOKE=/path/shot.png npm start
      setTimeout(async () => {
        try {
          const appText = await appView.webContents.executeJavaScript(
            "({native: !!window.BDRNative, version: document.getElementById('versionLine')?.textContent, conn: document.getElementById('connTitle')?.textContent, title: document.title, text: document.body.innerText.slice(0, 400)})");
          const site = await siteView.webContents.executeJavaScript(
            "({url: location.href, bundle: !!window.__bdrBundle, bdr: !!window.BDR})").catch((e) => ({ error: String(e) }));
          console.log("BDR_SMOKE", JSON.stringify({ appText, site, siteReady }));
          if (process.env.BDR_SMOKE.endsWith(".png")) {
            const appImg = await appView.webContents.capturePage();
            fs.writeFileSync(process.env.BDR_SMOKE, appImg.toPNG());
            const siteImg = await siteView.webContents.capturePage().catch(() => null);
            if (siteImg && !siteImg.isEmpty()) fs.writeFileSync(process.env.BDR_SMOKE.replace(/\.png$/, "-site.png"), siteImg.toPNG());
          }
        } catch (e) { console.error("BDR_SMOKE failed", e); }
        quitting = true; app.quit();
      }, 9000);
    }
    app.on("activate", showWindow);
  });
  app.on("before-quit", () => { quitting = true; });
  app.on("window-all-closed", () => { /* tray app: keep running until Quit */ });
}
