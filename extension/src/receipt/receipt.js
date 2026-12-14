/* Booking summary page: shows only what the helper actually recorded. */
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const STAGES = {
    "seats-selected": "SEATS SELECTED — NOT PURCHASED",
    otp: "AT OTP STEP — PAYMENT PENDING",
    "handed-over": "HANDED OVER FOR PAYMENT — VERIFY ON THE SITE"
  };

  function line(parent, k, v) {
    if (v === undefined || v === null || String(v).trim() === "") return;
    const row = document.createElement("div"); row.className = "line";
    const a = document.createElement("span"); a.className = "k"; a.textContent = k;
    const b = document.createElement("span"); b.className = "v"; b.textContent = v;
    row.append(a, b); parent.append(row);
  }
  function section(parent, title) {
    const p = document.createElement("p"); p.className = "section"; p.textContent = title; parent.append(p);
  }

  async function init() {
    const { lastRun: r } = await chrome.storage.local.get("lastRun");
    const host = $("details");
    if (!r) { host.textContent = "Run the helper first; details appear here once seats are selected."; return; }
    $("status").textContent = STAGES[r.stage] || String(r.stage).toUpperCase();
    const when = new Date(r.at);
    section(host, "JOURNEY");
    line(host, "From", r.from); line(host, "To", r.to); line(host, "Date", r.date);
    line(host, "Train", r.train); line(host, "Class", r.cls);
    section(host, "SEATS");
    line(host, "Coach", r.coach);
    line(host, "Service charge", r.surcharge ? `${r.surcharge} (accepted on the site)` : "");
    line(host, "Seat numbers", Array.isArray(r.seats) ? r.seats.join(", ") : "");
    line(host, "Total seats", Array.isArray(r.seats) ? r.seats.length : "");
    (Array.isArray(r.details) ? r.details : []).forEach((d, i) => line(host, `Site row ${i + 1}`, d));
    section(host, "RECORDED");
    line(host, "Time (Dhaka)", when.toLocaleString("en-GB", { timeZone: "Asia/Dhaka" }));
  }

  $("printBtn").addEventListener("click", () => window.print());
  $("closeBtn").addEventListener("click", () => window.close());
  init();
})();
