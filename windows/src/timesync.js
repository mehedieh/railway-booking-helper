"use strict";
/* Port of Android TimeSync.kt: SNTP + railway server Date-header intersection. */
const dgram = require("dgram");
const https = require("https");

const NTP_EPOCH_OFFSET_S = 2208988800;
const NTP_HOSTS = ["time.google.com", "time.cloudflare.com", "pool.ntp.org"];
const RAILWAY_URL = "https://eticket.railway.gov.bd/";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readTimestamp(b, off) {
  const sec = b.readUInt32BE(off);
  const frac = b.readUInt32BE(off + 4);
  if (!sec && !frac) return 0;
  return (sec - NTP_EPOCH_OFFSET_S) * 1000 + Math.floor((frac * 1000) / 4294967296);
}
function writeTimestamp(b, off, ms) {
  b.writeUInt32BE(Math.floor(ms / 1000) + NTP_EPOCH_OFFSET_S, off);
  b.writeUInt32BE(Math.floor(((ms % 1000) / 1000) * 4294967296), off + 4);
}
function sntpOnce(host) {
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket("udp4");
    const buf = Buffer.alloc(48);
    buf[0] = 0x1b;
    const t0 = Date.now();
    writeTimestamp(buf, 40, t0);
    const timer = setTimeout(() => { try { socket.close(); } catch (_) {} reject(new Error("NTP timed out")); }, 2500);
    socket.on("error", (e) => { clearTimeout(timer); try { socket.close(); } catch (_) {} reject(e); });
    socket.on("message", (d) => {
      clearTimeout(timer);
      try { socket.close(); } catch (_) {}
      const t3 = Date.now();
      const mode = d[0] & 0x7;
      if (mode !== 4 && mode !== 5) return reject(new Error("bad NTP reply"));
      const t1 = readTimestamp(d, 32), t2 = readTimestamp(d, 40);
      if (!t2) return reject(new Error("empty NTP reply"));
      resolve({ offsetMs: Math.round(((t1 - t0) + (t2 - t3)) / 2), rttMs: Math.max(0, (t3 - t0) - (t2 - t1)) });
    });
    socket.send(buf, 123, host, (e) => { if (e) { clearTimeout(timer); reject(e); } });
  });
}
async function ntp() {
  let lastError = null;
  for (const host of NTP_HOSTS) {
    try {
      let best = null;
      for (let i = 0; i < 4; i++) {
        const s = await sntpOnce(host);
        if (!best || s.rttMs < best.rttMs) best = s;
        await sleep(60);
      }
      return { offsetMs: best.offsetMs, rttMs: best.rttMs, uncertaintyMs: Math.max(5, Math.round(best.rttMs / 2)), host };
    } catch (e) { lastError = e; }
  }
  throw lastError || new Error("no NTP server reachable");
}
function headOnce() {
  return new Promise((resolve) => {
    const a = Date.now();
    const req = https.request(RAILWAY_URL, { method: "HEAD", timeout: 4000, headers: { "Cache-Control": "no-cache" } }, (res) => {
      const b = Date.now();
      res.resume();
      const date = Date.parse(res.headers.date || "");
      resolve(Number.isFinite(date) && date > 0 ? { a, b, date } : null);
    });
    req.on("timeout", () => { req.destroy(); resolve(null); });
    req.on("error", () => resolve(null));
    req.end();
  });
}
async function railway() {
  let lo = -Infinity, hi = Infinity, samples = 0, minRtt = Infinity, lastMid = 0, lastDate = 0;
  for (let i = 0; i < 10; i++) {
    const s = await headOnce();
    if (s) {
      lo = Math.max(lo, s.date - s.b);
      hi = Math.min(hi, s.date + 1000 - s.a);
      samples++;
      minRtt = Math.min(minRtt, s.b - s.a);
      lastMid = (s.a + s.b) / 2;
      lastDate = s.date;
    }
    await sleep(117);
  }
  if (!samples) throw new Error("no Date header from the railway server");
  if (lo <= hi) return { offsetMs: Math.round((lo + hi) / 2), uncertaintyMs: Math.max(10, Math.round((hi - lo) / 2)), samples, rttMs: minRtt };
  return { offsetMs: Math.round(lastDate + 500 - lastMid), uncertaintyMs: 500 + Math.round(minRtt / 2), samples, rttMs: minRtt };
}
async function run() {
  const errors = [];
  const out = { errors, syncedAt: Date.now() };
  try { out.ntp = await ntp(); } catch (e) { out.ntp = null; errors.push(`Internet time: ${e.message || e}`); }
  try { out.railway = await railway(); } catch (e) { out.railway = null; errors.push(`Railway clock: ${e.message || e}`); }
  return out;
}
module.exports = { run };
