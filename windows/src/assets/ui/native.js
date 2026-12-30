/*
 * Thin promise wrapper around BDRNative (the app's message channel).
 *   Native.call(kind, data) -> Promise<reply>
 *   Native.on(event, fn)
 */
(function () {
  "use strict";
  const N = window.BDRNative;
  const pending = new Map();
  const listeners = new Map();
  let seq = 0;

  if (N) {
    const onMsg = (ev) => {
      let m;
      try { m = JSON.parse(ev.data); } catch (_) { return; }
      if (m.kind === "reply") {
        const w = pending.get(m.id);
        if (w) { pending.delete(m.id); w(m.data); }
      } else if (m.kind === "event") {
        (listeners.get(m.name) || []).forEach((fn) => { try { fn(m.data); } catch (e) { console.error(e); } });
      }
    };
    if (typeof N.setOnMessage === "function") N.setOnMessage(onMsg); else N.onmessage = onMsg;
  }

  function call(kind, data = null, timeoutMs = 20000) {
    return new Promise((resolve) => {
      if (!N) return resolve(null);
      const id = ++seq;
      pending.set(id, resolve);
      try { N.postMessage(JSON.stringify({ kind, id, data })); }
      catch (_) { pending.delete(id); return resolve(null); }
      setTimeout(() => { if (pending.delete(id)) resolve(null); }, timeoutMs);
    });
  }

  function on(name, fn) {
    if (!listeners.has(name)) listeners.set(name, []);
    listeners.get(name).push(fn);
  }

  const storage = {
    get: async (keys) => (await call("storageGet", keys == null ? null : [].concat(keys))) || {},
    set: (obj) => call("storageSet", obj),
    remove: (keys) => call("storageRemove", [].concat(keys))
  };

  window.Native = Object.freeze({ available: !!N, call, on, storage });
})();
