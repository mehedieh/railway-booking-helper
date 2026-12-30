"use strict";
const $ = (id) => document.getElementById(id);
for (const id of ["toggle", "back", "forward", "reload", "home", "print", "external"]) {
  $(id).addEventListener("click", () => window.Toolbar.send(id));
}
window.Toolbar.onState((s) => {
  $("url").textContent = s.url || "eticket.railway.gov.bd";
  $("url").title = s.url || "";
  $("status").textContent = s.status || "Helper attached";
  $("status").title = s.status || "";
  $("back").disabled = !s.canGoBack;
  $("forward").disabled = !s.canGoForward;
  $("toggle").textContent = s.panelVisible ? "‹ Helper" : "Helper ›";
});
