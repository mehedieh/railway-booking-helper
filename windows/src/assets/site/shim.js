/*
 * Android stand-in for the chrome.* APIs the helper's page scripts use.
 *
 * The app injects this file followed by the page scripts into every page of
 * eticket.railway.gov.bd, so the helper is always on: there is nothing to
 * switch on. Messages go to the app through BDRNative, an object the app only
 * exposes to that one origin. The app only lets this page read the trip
 * settings and write the last-run summary; passenger profiles stay in the app
 * until you press "Fill passenger form".
 *
 * This file is the body of a function: it declares `chrome` for the scripts
 * that follow it and returns early when the app bridge is missing.
 */
var chrome = (function () {
  "use strict";
  var N = window.BDRNative;
  if (!N || typeof N.postMessage !== "function") return null;

  var ID = "bdrail-android";
  var VERSION = "__APP_VERSION__";
  var seq = 0;
  var pending = new Map();
  var onMessage = [], onConnect = [], onChanged = [];
  var port = null;

  function send(o) {
    try { N.postMessage(JSON.stringify(o)); } catch (e) { console.warn("[BD Rail] bridge send failed", e); }
  }

  function call(kind, data) {
    return new Promise(function (resolve, reject) {
      var id = ++seq;
      pending.set(id, { resolve: resolve, reject: reject });
      send({ kind: kind, id: id, data: data === undefined ? null : data });
      setTimeout(function () {
        if (pending.delete(id)) reject(new Error("The app did not answer."));
      }, 20000);
    });
  }

  function makePort() {
    var msgL = [], discL = [];
    var p = {
      name: "bdrail-app",
      sender: { id: ID },
      postMessage: function (m) { send({ kind: "portPost", data: m }); },
      disconnect: function () {},
      onMessage: { addListener: function (f) { msgL.push(f); } },
      onDisconnect: { addListener: function (f) { discL.push(f); } },
      _emit: function (m) { msgL.forEach(function (f) { try { f(m, p); } catch (e) { console.error(e); } }); },
      _drop: function () { discL.forEach(function (f) { try { f(p); } catch (e) {} }); }
    };
    return p;
  }

  var onMsg = function (ev) {
    var m;
    try { m = JSON.parse(ev.data); } catch (e) { return; }
    if (!m || typeof m !== "object") return;
    switch (m.kind) {
      case "reply": {
        var w = pending.get(m.id);
        if (w) { pending.delete(m.id); w.resolve(m.data); }
        break;
      }
      case "route": {
        // A command from the helper app (START_RUN, ARM, GET_STATIONS, ...).
        var answered = false, isAsync = false;
        var respond = function (r) {
          if (answered) return;
          answered = true;
          send({ kind: "routeReply", id: m.id, data: r === undefined ? null : r });
        };
        onMessage.forEach(function (f) {
          try { if (f(m.data, { id: ID }, respond) === true) isAsync = true; } catch (e) { console.error(e); }
        });
        if (!isAsync) respond(null);
        break;
      }
      case "connect":
        if (port) port._drop();
        port = makePort();
        onConnect.forEach(function (f) { try { f(port); } catch (e) { console.error(e); } });
        break;
      case "portMsg":
        if (port) port._emit(m.data);
        break;
      case "changed":
        onChanged.forEach(function (f) { try { f(m.data || {}, "local"); } catch (e) {} });
        break;
    }
  };
  if (typeof N.setOnMessage === "function") N.setOnMessage(onMsg); else N.onmessage = onMsg;

  // window.print() does nothing in an Android WebView; route it to the
  // system print dialog ("Save as PDF" works there).
  try { window.print = function () { send({ kind: "print", data: { title: document.title } }); }; } catch (e) {}

  var keyList = function (k) { return k == null ? null : Array.isArray(k) ? k : typeof k === "object" ? Object.keys(k) : [k]; };

  var api = {
    runtime: {
      id: ID,
      lastError: undefined,
      getManifest: function () { return { version: VERSION }; },
      getURL: function (p) { return String(p || ""); },
      sendMessage: function (msg) { return call("runtime", msg); },
      onMessage: { addListener: function (f) { onMessage.push(f); } },
      onConnect: { addListener: function (f) { onConnect.push(f); } }
    },
    storage: {
      local: {
        get: function (k) { return call("storageGet", keyList(k)).then(function (d) { return d || {}; }); },
        set: function (o) { return call("storageSet", o || {}); },
        remove: function (k) { return call("storageRemove", keyList(k)); }
      },
      onChanged: { addListener: function (f) { onChanged.push(f); } }
    }
  };

  send({ kind: "hello", data: { url: location.href } });
  return api;
})();
if (!chrome) return;
