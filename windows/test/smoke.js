"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { Store } = require("../src/store");
const { buildBundle, SITE_SCRIPTS } = require("../src/bundle");

// Store: chrome.storage.local semantics
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bdr-store-"));
const file = path.join(dir, "store.json");
const s = new Store(file);
assert.deepStrictEqual(s.get(null), {});
let changes = s.set({ booking: { from: "Dhaka", seats: 2 }, lastRun: null });
assert.deepStrictEqual(changes.booking.newValue, { from: "Dhaka", seats: 2 });
assert.deepStrictEqual(s.get(["booking"]), { booking: { from: "Dhaka", seats: 2 } });
assert.deepStrictEqual(s.get(["missing"]), {});
s.putRaw("lastSiteUrl", "https://eticket.railway.gov.bd/booking/train/search?x=1");
assert.strictEqual(new Store(file).getRaw("lastSiteUrl"), "https://eticket.railway.gov.bd/booking/train/search?x=1");
assert.deepStrictEqual(Object.keys(new Store(file).get(null)).sort(), ["booking", "lastRun"]); // native keys hidden
changes = s.remove(["booking"]);
assert.deepStrictEqual(changes, { booking: {} });
assert.deepStrictEqual(Store.keysOf("booking"), ["booking"]);
assert.deepStrictEqual(Store.keysOf(["a", "", 3]), ["a"]);
assert.strictEqual(Store.keysOf(null), null);

// Bundle: same script order as Android, version stamped, valid JS
const bundle = buildBundle("2.6.0");
assert.ok(bundle.includes("__bdrBundle"));
assert.ok(bundle.includes('VERSION = "2.6.0"'));
assert.ok(!bundle.includes("__APP_VERSION__"));
let last = -1;
for (const marker of ["global.BDR = global.BDR || {}", "BDR.Overlay", "BDR.Flow", "TAKE_RESUME"]) {
  const i = bundle.indexOf(marker);
  assert.ok(i > last, `bundle order: ${marker}`);
  if (i > last) last = i;
}
new Function(bundle); // syntax check only, not executed
assert.strictEqual(SITE_SCRIPTS.length, 11);

// UI assets present with Windows wording
const ui = fs.readFileSync(path.join(__dirname, "..", "src", "assets", "ui", "index.html"), "utf8");
for (const text of ["Go Somewhere?", "Auto-book", "Enter the code from the SMS", "Passengers", "Preferences", "windows.css"]) {
  assert.ok(ui.includes(text), `UI missing: ${text}`);
}
assert.ok(!ui.includes("this phone"));
const stations = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "src", "assets", "data", "stations.json"), "utf8"));
assert.ok(JSON.stringify(stations).length > 1000, "offline stations present");

console.log("smoke tests passed");
