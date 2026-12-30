"use strict";
const fs = require("fs");
const path = require("path");

/** JSON key/value store with chrome.storage.local semantics (mirrors Android Store.kt). */
class Store {
  constructor(file) {
    this.file = file;
    this.data = {};
    try { this.data = JSON.parse(fs.readFileSync(file, "utf8")) || {}; } catch (_) { this.data = {}; }
    if (!this.data || typeof this.data !== "object" || Array.isArray(this.data)) this.data = {};
  }
  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }
  get(keys) {
    const out = {};
    const names = keys == null ? Object.keys(this.data).filter((k) => !k.startsWith("__")) : keys;
    for (const k of names) if (Object.prototype.hasOwnProperty.call(this.data, k)) out[k] = this.data[k];
    return out;
  }
  set(values) {
    const changes = {};
    for (const [k, v] of Object.entries(values || {})) {
      this.data[k] = v === undefined ? null : v;
      changes[k] = { newValue: this.data[k] };
    }
    if (Object.keys(changes).length) this.save();
    return changes;
  }
  remove(keys) {
    const changes = {};
    for (const k of keys || []) { delete this.data[k]; changes[k] = {}; }
    if (Object.keys(changes).length) this.save();
    return changes;
  }
  getRaw(key) { const v = this.data["__" + key]; return typeof v === "string" ? v : null; }
  putRaw(key, value) { this.data["__" + key] = String(value); this.save(); }
  getFlag(key) { return !!this.data["__" + key]; }
  setFlag(key) { this.data["__" + key] = true; this.save(); }
  static keysOf(data) {
    if (Array.isArray(data)) return data.filter((s) => typeof s === "string" && s);
    if (typeof data === "string") return [data];
    return null;
  }
}
module.exports = { Store };
