"use strict";
const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("Toolbar", {
  send(action) { ipcRenderer.send("bdr:toolbar", String(action)); },
  onState(fn) { ipcRenderer.on("bdr:toolbar-state", (_e, state) => fn(state)); }
});
