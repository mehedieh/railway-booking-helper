# Changelog

## 1.6.0 — 2026-12-14
- **Retrying is automatic.** The "Keep retrying until seats appear" tick is removed: every booking (Auto-book, Book on a train, scheduled start) now keeps refreshing the train list until seats appear or you press Stop. The interval is a setting ("Refresh while waiting for seats", min 3 s).
- The service-worker watchdog now guards every retry refresh (reloads one that failed to load).
- The popup status shows "Waiting for seats" while a run is retrying.

## 1.5.0 — 2026-12-14
- **Removed the retry limit** ("Attempts 1–50", "Wait between", "Refresh between attempts"). Auto-book now makes one pass over the train list; to keep trying, tick **Keep retrying until seats appear** (no limit, refresh every N s, min 3).
- **Scheduled starts keep retrying by themselves** until seats appear (or Stop), at the keep-retrying interval, so seats that show a few seconds after the release second aren't missed.

## 1.4.0 — 2026-12-11
Feature parity with the Android app (2.4.0); the booking engine is now one shared codebase.
- **Allow partial booking** (popup + app → Coaches & seats).
- **Keep retrying until seats appear** (app → Book, popup → Run): refreshes the train list every N s (min 3) and books when seats appear; a service-worker watchdog reloads a refresh that failed to load.
- **Saved passengers:** up to 10, on/off switch each, + Add; **Auto-fill passenger form** fills the railway's passenger form by itself (content script, empty passenger blocks only, never submits).
- **OTP in the app page:** type or paste the SMS code; it fills the site's OTP boxes and presses Verify; shows the site's error; Resend.
- **Sign-in with Cloudflare "Verify you are human":** you tick it on the railway tab; the extension presses LOGIN once it's accepted.
- **Stop → Cancel purchase:** works after the OTP hand-over too; unselects held seats, closes the OTP window or presses the site's Cancel (asks first).
- **Clock:** samples the railway server's Date header ~8 times and intersects the ranges (≈ ±RTT/2 instead of ±500 ms).
- Fixed: Stop was disabled after the OTP hand-over; resume tokens capped at 50 refreshes.


All notable changes to **BD Rail Booking Helper** are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [Unreleased]

---

## [1.3.0] — 2026-11-29

### Added
- **Sign in from the app.** The new **Sign in** button (in the sidebar and the "not signed in" banner) opens a dialog for your mobile number and password. The app fills in the railway site's **own login form** in your tab and presses its **Login** button.
  - It opens the login page for you if needed, and notices if you're already signed in.
  - It shows the site's own error message, for example *"Invalid mobile number or password."*
  - If the site asks for a CAPTCHA or a login code, your details stay filled in and you finish that step on the railway tab.
  - After signing in, it reopens your train search if you were on one.
  - Optional **Remember my mobile number**, plus a show/hide password button.
- `src/content/login.js` and `SITE.login` selectors (unverified, with fallbacks that find the fields by type and label).
- `dev/login_test.py` and `dev/mock_login.html`.

### Security
- The password is never stored, logged or sent anywhere except the site's login field. The app clears its copy as soon as it's sent, and the field is cleared again if the site rejects it.
- CAPTCHA and login codes are never filled in by the helper.

---

## [1.2.0] — 2026-11-29

### Added
- **BD Rail App**: a full-page interface (Popup → **Open app ↗**) that stays live-synced with your signed-in railway tab.
  - **Book:** search from the app. The official site runs the search, and the train list appears in the app with departure times, seats left and fares. **Book** on any class starts a booking straight away.
  - **Live booking:** mirrors the run as it happens (step, timer, activity log), with **Confirm & continue** and **Stop** in the app. An OTP card with **Go to OTP →** takes you straight to the code box.
  - **Passengers** and **Preferences**, shared with the popup, plus **Scheduled Auto-book**.
  - **Side-by-side:** places the railway site in its own window next to the app, so a hidden tab can't slow the booking down.
- `src/content/bridge.js`: a live port between the railway tab and the app. It only reads the page and clicks the same controls you would.
- `src/content/prompts.js`: a standalone watcher for the service-charge prompt.
- `dev/app_test.py`: end-to-end test of the app against the mock site.

### Fixed
- The service-charge prompt could still pause a run. It's now accepted (when enabled):
  - even when the site's **OKAY** isn't a standard button (it finds the control by its text);
  - while the run waits for your confirmation;
  - when you click seats yourself, with no run active.
- The booking summary now shows the train's name, not only its number.

### Changed
- The run panel streams its state, so the app and the on-page panel always show the same thing.

---

## [1.1.0] — 2026-11-26

### Added
- **Auto-accept service-charge prompt** (Preferences → Seats, **off by default**). When it's on, the helper clicks **OKAY** on the site's prompt and keeps going:
  > *Additional 20% Service Charge will be applicable for booking any seat in this coach. Seat(s) selected in other coaches would be released.*
- The accepted percentage is logged in the on-page panel and shown in **Run → Last run** and the **Booking summary**.

### Changed
- In split-across-coaches mode, seats are recounted when the site releases seats held in other coaches.

### Security
- Prompts that also mention payment, OTP, login, CAPTCHA, blocks or rate limits **always pause**. They are never auto-accepted.

---

## [1.0.0] — 2026-11-26

Full rebuild of `0.11.8`, with a new structure, a new interface and the fixes below.

### Added
- **Four-tab popup** (Trip · Preferences · Passengers · Run) with a fixed action bar: **Dry-run**, **Stop**, and **Start** (which becomes **Schedule** when a start time is set).
- Swap-stations button and quick date chips (Today, Tomorrow, +10 days).
- Status pill (Ready / Running / Scheduled / Reload tab), a schedule banner with Cancel, and a ⏰ toolbar badge while a schedule is pending.
- **Refresh between attempts**: the train list reloads between retries, and the run resumes itself through a single-use token.
- **Refresh at start** for scheduled runs, plus an option to bring the railway tab to the front.
- Live station list read from the railway page, with an offline fallback of 348 stations.
- Last-run record and an honest **Booking summary** page.
- First-install welcome page.
- `dev/e2e.py`: a Playwright end-to-end test against a mock railway page.

### Changed
- Popup resized to **400 × 590 px** to fit within Chrome's popup limit.
- Code reorganised into `src/{shared,background,content,popup,receipt}`, with one settings schema and **all site selectors in `src/shared/selectors.js`**.
- Preferred coaches are entered in one field (`CHA, UMO, KA`). Legacy `coach1–3` settings migrate automatically.
- Scheduling precision: the tab is woken 45 s early, then counts down with a 10 ms final approach. The start was about 4 ms late in testing.
- Time sync now uses worldtimeapi.org, falling back to the railway server's own `Date` header.
- Stop no longer hides the status panel.
- Dry-run is on by default for new installs.

### Fixed
- The extension **failed to load** because the icon files referenced in `manifest.json` were missing.
- Retries re-read the same stale train list instead of fresh availability.
- Scheduled starts used a sold-out page loaded earlier.
- The live station list never loaded, because content scripts can't access the page's `jQuery`.
- The OTP window and seat-map modals could freeze the run as an "unknown dialog".
- The **Continue** button stopped working after the confirm prompt.
- Passenger profiles 2–4 were **silently deleted** after reopening the popup.
- **Start** was blocked when the saved mode was "scheduled".
- **Stop** only reached the active tab. It now reaches every railway tab and cancels any schedule.
- Station input was wiped while typing words like "hotel" or "college".
- The booking summary always showed "not completed", because no booking data was saved.
- Train cards re-rendered by the site after a seat panel closed were stale references.
- Class names now match loosely (`S_CHAIR` = `S CHAIR`).

### Removed
- The legacy in-page scheduler, the compartment "peek" scanner and unused message types.

### Security
- No typing into login, CAPTCHA or OTP fields, and no payment actions.
- One explicit confirmation is required before **CONTINUE PURCHASE**.
- Page reloads happen only on the train-list page, and never while a seat map, OTP window, dialog, login or CAPTCHA is visible.
- Message handlers validate the sender and payload, and schedules run at most once.

---

## [0.11.8] and earlier

The earlier history is in the `0.11.8` package's changelog.

[Unreleased]: ../../compare/v1.3.0...HEAD
[1.3.0]: ../../compare/v1.2.0...v1.3.0
[1.2.0]: ../../compare/v1.1.0...v1.2.0
[1.1.0]: ../../compare/v1.0.0...v1.1.0
[1.0.0]: ../../compare/v0.11.8...v1.0.0
[0.11.8]: ../../releases/tag/v0.11.8
