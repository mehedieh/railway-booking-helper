/*
 * BD Rail Booking Helper — background service worker (MV3).
 *
 * Responsibilities
 *   1. Scheduled starts: a chrome.alarm fires shortly BEFORE the target time
 *      and "arms" the railway tab, which then counts down precisely and starts.
 *   2. Resume tokens: lets a run survive its own results-page reload
 *      (single-use, per tab, short-lived).
 *   3. Desktop notifications and the toolbar badge.
 */
importScripts("../shared/selectors.js", "../shared/utils.js");

const { SITE, U } = self.BDR;
const ALARM = "bdrail-schedule";
const SCHEDULE_KEY = "schedule";
const ARM_LEAD_MS = 45_000;          // wake the tab this long before the start
const LATE_TOLERANCE_MS = 30_000;    // never start more than this late
const RESUME_TTL_MS = 120_000;
const ICON = chrome.runtime.getURL("icons/icon128.png");

const isRailwayUrl = (url) => typeof url === "string" && url.startsWith(SITE.origin + "/");
const fromExtension = (sender) => sender.id === chrome.runtime.id;
const fromExtensionPage = (sender) => fromExtension(sender) && typeof sender.url === "string" && sender.url.startsWith(chrome.runtime.getURL(""));
const fromRailwayTab = (sender) => fromExtension(sender) && sender.tab && isRailwayUrl(sender.url);

// ---------------------------------------------------------------- helpers
function notify(title, message, tabId) {
  const id = `bdrail-${Number.isInteger(tabId) ? tabId : "x"}-${Date.now()}`;
  chrome.notifications.create(id, {
    type: "basic", iconUrl: ICON, priority: 2, requireInteraction: true,
    title: String(title || "BD Rail Booking Helper").slice(0, 120),
    message: String(message || "").slice(0, 400)
  }, () => void chrome.runtime.lastError);
}

async function getSchedule() {
  const data = await chrome.storage.local.get(SCHEDULE_KEY);
  return data[SCHEDULE_KEY] || null;
}

async function setSchedule(schedule) {
  if (schedule) await chrome.storage.local.set({ [SCHEDULE_KEY]: schedule });
  else await chrome.storage.local.remove(SCHEDULE_KEY);
  await refreshBadge(schedule);
}

async function refreshBadge(schedule) {
  const pending = schedule && (schedule.state === "pending" || schedule.state === "armed");
  await chrome.action.setBadgeBackgroundColor({ color: "#F5A623" });
  await chrome.action.setBadgeText({ text: pending ? "⏰" : "" });
  await chrome.action.setTitle({
    title: pending ? `BD Rail Helper — starts ${U.fmtClockDhaka12(schedule.targetDhakaMs, false)} (Dhaka)` : "BD Rail Booking Helper"
  });
}

/** The scheduled tab, or any open railway tab if it was closed/reopened. */
async function resolveTab(preferredId) {
  if (Number.isInteger(preferredId)) {
    try {
      const tab = await chrome.tabs.get(preferredId);
      if (isRailwayUrl(tab.url)) return tab;
    } catch (_) { /* tab is gone */ }
  }
  const tabs = await chrome.tabs.query({ url: `${SITE.origin}/*` });
  return tabs.find((t) => new URL(t.url).pathname.startsWith(SITE.searchPath)) || tabs[0] || null;
}

// ------------------------------------------------------------- scheduling
async function registerSchedule({ booking, tabId, startAt, targetDhakaMs, offsetMs }) {
  if (!Number.isInteger(tabId) || !Number.isFinite(startAt) || startAt <= Date.now() + 2000) {
    return { ok: false, note: "Choose a start time at least a few seconds in the future." };
  }
  const tab = await resolveTab(tabId);
  if (!tab) return { ok: false, note: "Open the railway train-list page first." };
  const schedule = {
    id: crypto.randomUUID(), state: "pending", createdAt: Date.now(),
    booking: U.sanitizeBooking(booking), tabId: tab.id,
    startAt, targetDhakaMs: Number.isFinite(targetDhakaMs) ? targetDhakaMs : startAt,
    offsetMs: Number.isFinite(offsetMs) ? offsetMs : 0
  };
  await chrome.alarms.clear(ALARM);
  await setSchedule(schedule);
  const armAt = Math.max(Date.now() + 500, startAt - ARM_LEAD_MS);
  await chrome.alarms.create(ALARM, { when: armAt });
  if (armAt - Date.now() < 1000) await armSchedule(); // start is very close: arm right away
  return { ok: true, schedule };
}

async function cancelSchedule(reason = "cancelled") {
  await chrome.alarms.clear(ALARM);
  const schedule = await getSchedule();
  if (schedule && schedule.state === "armed") {
    try { await chrome.tabs.sendMessage(schedule.tabId, { type: "DISARM", scheduleId: schedule.id }); } catch (_) {}
  }
  await setSchedule(null);
  return { ok: true, reason };
}

async function interrupt(schedule, why) {
  await setSchedule({ ...schedule, state: "interrupted", error: why, endedAt: Date.now() });
  notify("BD Rail schedule interrupted", `${why} Nothing was started. Open the railway page and schedule again.`);
}

async function armSchedule() {
  const schedule = await getSchedule();
  if (!schedule || schedule.state !== "pending") return;
  if (Date.now() > schedule.startAt + LATE_TOLERANCE_MS) {
    return interrupt(schedule, "The scheduled time passed while Chrome was closed or asleep.");
  }
  // Mark first so a duplicate alarm can never arm twice.
  await setSchedule({ ...schedule, state: "armed", armedAt: Date.now() });
  const tab = await resolveTab(schedule.tabId);
  if (!tab) return interrupt(schedule, "No Bangladesh Railway tab was open.");
  try {
    if (schedule.booking.focusTab) {
      // Background tabs have throttled timers; bringing the tab forward keeps
      // the countdown precise.
      await chrome.tabs.update(tab.id, { active: true });
      if (tab.windowId) await chrome.windows.update(tab.windowId, { focused: true });
    }
    const reply = await chrome.tabs.sendMessage(tab.id, {
      type: "ARM", scheduleId: schedule.id, booking: schedule.booking,
      startAt: schedule.startAt, offsetMs: schedule.offsetMs
    });
    if (!reply || !reply.ok) throw new Error(reply?.note || "The page refused the schedule.");
    await setSchedule({ ...schedule, state: "armed", tabId: tab.id, armedAt: Date.now() });
  } catch (e) {
    await interrupt(schedule, `The railway tab did not respond (${e.message || e}). Refresh it once after installing/updating the extension.`);
  }
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM) armSchedule().catch((e) => console.error("[BD Rail] arm failed", e));
  else if (alarm.name.startsWith(WATCHDOG)) watchdog(Number(alarm.name.slice(WATCHDOG.length))).catch(() => {});
});

chrome.runtime.onStartup.addListener(async () => {
  const schedule = await getSchedule();
  if (!schedule) return refreshBadge(null);
  if (schedule.state === "armed") {
    // The page that held the countdown is gone after a restart.
    return interrupt(schedule, "Chrome restarted before the scheduled start.");
  }
  if (schedule.state === "pending") {
    if (Date.now() > schedule.startAt) return interrupt(schedule, "The scheduled time passed while Chrome was closed.");
    await chrome.alarms.create(ALARM, { when: Math.max(Date.now() + 500, schedule.startAt - ARM_LEAD_MS) });
  }
  return refreshBadge(schedule);
});

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  // Drop the legacy (<=0.11.x) schedule record; its format is not compatible.
  await chrome.storage.local.remove("pendingBookingSchedule");
  await refreshBadge(await getSchedule());
  if (reason === "install") chrome.tabs.create({ url: chrome.runtime.getURL("src/popup/welcome.html") });
});

// ----------------------------------------------------------- resume tokens
const resumeKey = (tabId) => `resume:${tabId}`;

async function saveResume(tabId, payload) {
  await chrome.storage.session.set({ [resumeKey(tabId)]: { ...payload, savedAt: Date.now() } });
}

async function takeResume(tabId) {
  const key = resumeKey(tabId);
  const data = await chrome.storage.session.get(key);
  await chrome.storage.session.remove(key); // single use
  const token = data[key];
  if (!token || Date.now() - token.savedAt > RESUME_TTL_MS) return null;
  return token;
}

chrome.tabs.onRemoved.addListener((tabId) => { chrome.storage.session.remove(resumeKey(tabId)); });

// ------------------------------------------------- keep-retrying watchdog
const WATCHDOG = "bdrail-watchdog:";
async function watchdog(tabId) {
  const key = resumeKey(tabId);
  const data = await chrome.storage.session.get(key);
  const token = data[key];
  if (!token || !token.booking || !token.booking.watch) return; // the page picked it up: all good
  if (Date.now() - token.savedAt < 25_000) return;
  try {
    await chrome.tabs.reload(tabId);
    await chrome.storage.session.set({ [key]: { ...token, savedAt: Date.now() } });
    chrome.alarms.create(`${WATCHDOG}${tabId}`, { when: Date.now() + 30_000 });
  } catch (_) { await chrome.storage.session.remove(key); } // tab closed
}

// ----------------------------------------------------------------- messages
const handlers = {
  async REGISTER_SCHEDULE(msg, sender) {
    if (!fromExtensionPage(sender)) return { ok: false, note: "Not allowed from a web page." };
    return registerSchedule(msg);
  },
  async CANCEL_SCHEDULE() { return cancelSchedule(); },
  async GET_SCHEDULE() { return { ok: true, schedule: await getSchedule() }; },
  async CLEAR_SCHEDULE_NOTICE() {
    const s = await getSchedule();
    if (s && (s.state === "interrupted" || s.state === "started")) await setSchedule(null);
    return { ok: true };
  },
  async SCHEDULE_STARTED(msg, sender) {
    if (!fromRailwayTab(sender)) return { ok: false };
    const s = await getSchedule();
    if (s && s.id === msg.scheduleId) await setSchedule({ ...s, state: "started", startedAt: Date.now() });
    return { ok: true };
  },
  async SAVE_RESUME(msg, sender) {
    if (!fromRailwayTab(sender)) return { ok: false };
    await saveResume(sender.tab.id, {
      booking: U.sanitizeBooking(msg.booking),
      attempt: U.clamp(parseInt(msg.attempt, 10) || 1, 1, 1_000_000), // watch mode counts past 50

      scheduleId: typeof msg.scheduleId === "string" ? msg.scheduleId : null
    });
    // Keep retrying: if this refresh never comes back (network error page),
    // the watchdog reloads the tab and keeps the token alive.
    if (msg.booking && msg.booking.watch) chrome.alarms.create(`${WATCHDOG}${sender.tab.id}`, { when: Date.now() + 30_000 });
    return { ok: true };
  },
  async TAKE_RESUME(msg, sender) {
    if (!fromRailwayTab(sender)) return { ok: false };
    return { ok: true, token: await takeResume(sender.tab.id) };
  },
  async NOTIFY(msg, sender) {
    if (!fromRailwayTab(sender)) return { ok: false };
    notify(msg.title, msg.message, sender.tab.id);
    return { ok: true };
  }
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !fromExtension(sender) || !Object.hasOwn(handlers, msg.type)) return false;
  handlers[msg.type](msg, sender)
    .then(sendResponse)
    .catch((e) => sendResponse({ ok: false, note: String(e?.message || e) }));
  return true; // async response
});

chrome.notifications.onClicked.addListener(async (id) => {
  const m = /^bdrail-(\d+)-/.exec(id);
  if (m) {
    try {
      const tab = await chrome.tabs.update(Number(m[1]), { active: true });
      if (tab?.windowId) await chrome.windows.update(tab.windowId, { focused: true });
    } catch (_) { /* tab closed */ }
  }
  chrome.notifications.clear(id);
});
