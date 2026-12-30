"use strict";
/*
 * Only the railway origin gets BDRNative (mirrors Android's WebMessageListener
 * origin lock). The helper bundle is injected at document start, like Android's
 * addDocumentStartJavaScript; main.js re-checks on dom-ready as a fallback.
 */
const { contextBridge, ipcRenderer, webFrame } = require("electron");

const SITE_ORIGIN = "https://eticket.railway.gov.bd";
if (location.origin === SITE_ORIGIN) {
  let handler = null;
  const queued = [];
  ipcRenderer.on("bdr:site-reply", (_e, data) => {
    if (handler) handler({ data });
    else queued.push(data);
  });
  const api = {
    setOnMessage(fn) { handler = typeof fn === "function" ? fn : null; if (handler) while (queued.length) handler({ data: queued.shift() }); },
    postMessage(data) { ipcRenderer.send("bdr:site-message", String(data)); }
  };
  Object.defineProperty(api, "onmessage", {
    get() { return handler; },
    set(fn) {
      handler = typeof fn === "function" ? fn : null;
      if (handler) while (queued.length) handler({ data: queued.shift() });
    },
    enumerable: true
  });
  contextBridge.exposeInMainWorld("BDRNative", api);
  try {
    const { buildBundle } = require("./bundle");
    const version = require("../package.json").version;
    webFrame.executeJavaScript(buildBundle(version)).catch(() => {});
  } catch (_) { /* main.js fallback injection on dom-ready */ }
}
