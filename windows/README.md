# BD Rail Helper — Windows (v2.6.0)

The Android **v2.6.0** app (with extension 1.6.0 booking engine) rebuilt as a Windows desktop app.
Same interface, same booking flow, same safety rules — adapted for a PC.

![BD Rail Helper](assets/icon.png)

## What you get

- **Same UI as Android v2.6.0** in a side panel: Home search card with station suggestions
  (348 offline + live list from the site), date chips/strip, ticket-style train cards with
  time filters, Live booking boarding-pass view with activity log, Passengers, Preferences.
- **The real railway site beside it**, always visible and always attached — the helper is
  injected into every `eticket.railway.gov.bd` page, so there is no extension to switch on.
  A slim toolbar gives Back / Forward / Reload / Home / Print / Open in browser, plus a
  **‹ Helper** button to collapse the panel for a full-width railway page.
- **Auto-book + scheduled starts** with the precise railway clock (railway server `Date`
  header sampled ~10× and intersected, SNTP fallback — ported from `TimeSync.kt`).
  The app wakes itself 2 minutes early; closing the window minimises it to the **system
  tray** so a scheduled start still fires. Optional *File → Start with Windows*.
- **Automatic retry until seats appear** (v2.6.0): every booking refreshes the train list
  every N seconds (Preferences → Run, default 5 s, minimum 3) until seats appear or you
  press Stop. Failed refreshes reload automatically.
- **Partial booking, split/preferred coaches, window/specific seats, backup class,
  preferred trains, departure-time preference, click speed, practice (dry-run) mode.**
- **Saved passengers (up to 10) with auto-fill** — fills empty boxes only, never submits.
  Passenger profiles stay in the app; the railway page can only read your trip settings
  and write the last-run summary (same locked-down bridge as Android).
- **OTP entry in the app**, sign-in sheet (password never saved) with the Cloudflare human
  check done by you on the railway page, **Stop = Cancel purchase** for the whole session.
- Windows notifications + taskbar flash when the booking needs you, keep-awake while a
  schedule/run is active, downloads to your Downloads folder, Print / Save as PDF,
  bKash/Nagad deep links handed to Windows.

Safety rules are unchanged: Cloudflare's check is ticked by you, OTP comes only from what
you type, no payment actions, one confirmation before CONTINUE PURCHASE, max 4 seats,
keep-retrying refreshes ≥ 3 s apart. Use it for your own journeys and within
Bangladesh Railway's terms.

## Install

Download from the release / build output:

- **`BD-Rail-Helper-2.6.0-x64-nsis.exe`** — installer (desktop + Start Menu shortcuts,
  installs per-user, no admin needed).
- **`BD-Rail-Helper-2.6.0-portable.exe`** — portable, no install; settings still save
  under `%APPDATA%\BD Rail Helper`.

Windows SmartScreen may warn because the build is unsigned: **More info → Run anyway**.
To remove that warning for other users, sign the exe with a code-signing certificate
(electron-builder `win.certificateFile` / CSC secrets in CI).

First run: sign in with the person icon (or on the railway page), keep **Practice mode**
on for a first booking, and allow notifications if Windows asks.

## Build it yourself

```powershell
npm install
python -m pip install pillow && npm run icon   # generate assets/icon.* from ../extension
npm start          # run in development
npm test           # syntax + store/timesync/bundle smoke tests
npm run dist:win   # release\  ->  NSIS installer + portable exe (x64)
```

Or use the included GitHub Actions workflow (`.github/workflows/windows.yml`): it builds
on `windows-latest` and uploads the installer + portable exe as artifacts, and attaches
them to a release when you push a `windows-v*` tag.

## How it maps to the Android app

| Android v2.6.0 | Windows |
| --- | --- |
| `assets/ui/*` interface | reused as-is (side panel) + `windows.css` mouse/scrollbar polish |
| `assets/site/*` + `assets/shared/*` engine | reused as-is, injected into the railway view |
| `MainActivity.kt` two WebViews + bridge | `src/main.js` two `WebContentsView`s + same message protocol, origin-locked |
| `Store.kt` | `src/store.js` (`%APPDATA%\BD Rail Helper\store.json`) |
| `TimeSync.kt` | `src/timesync.js` (SNTP + railway Date-header intersection) |
| `WakeAlarm.kt` / exact alarms | tray-resident timer, wakes 2 min early; *Start with Windows* option |
| `Notifier.kt` | Windows notifications + taskbar flash + beep |
| Keep screen on | `powerSaveBlocker` while a schedule/run is active |
| Print / Downloads | Windows print dialog (Save as PDF) / Downloads folder |

## Limits

- Keep the app running (tray is fine) for a scheduled start; a sleeping/shut-down PC
  can't fire it. Windows wake timers can help — see Preferences → Windows.
- Like the Android build, this was verified against the app's own UI/bridge and a mock
  flow, not a live purchase. Do a practice run first; selectors live in
  `src/assets/shared/selectors.js` if the site changes.
