"use strict";
const fs = require("fs");
const path = require("path");

const SITE_SCRIPTS = [
  "shared/selectors.js", "shared/utils.js",
  "site/overlay.js", "site/prompts.js", "site/search-form.js", "site/passengers.js",
  "site/flow.js", "site/login.js", "site/otp.js", "site/bridge.js", "site/main.js"
];

/** Same injected bundle Android builds in MainActivity.buildBundle(). */
function buildBundle(version) {
  const assets = path.join(__dirname, "assets");
  const read = (p) => fs.readFileSync(path.join(assets, p), "utf8");
  let out = "(function(){\n'use strict';\nif (window.top !== window || window.__bdrBundle) return;\nwindow.__bdrBundle = true;\nvar boot = function(){\n";
  out += read("site/shim.js").replace("__APP_VERSION__", version);
  for (const f of SITE_SCRIPTS) out += "\n;\n" + read(f);
  out += "\n};\nif (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true }); else boot();\n})();";
  return out;
}
module.exports = { buildBundle, SITE_SCRIPTS };
