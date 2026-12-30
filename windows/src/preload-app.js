"use strict";
const { contextBridge, ipcRenderer } = require("electron");
let handler = null;
ipcRenderer.on("bdr:app-reply", (_e, data) => { if (handler) handler({ data }); });
const api = {
  setOnMessage(fn) { handler = typeof fn === "function" ? fn : null; },
  postMessage(data) { ipcRenderer.send("bdr:app-message", String(data)); }
};
Object.defineProperty(api, "onmessage", {
  get() { return handler; },
  set(fn) { handler = typeof fn === "function" ? fn : null; },
  enumerable: true
});
contextBridge.exposeInMainWorld("BDRNative", api);
