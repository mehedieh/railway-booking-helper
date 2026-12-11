# BD Rail Booking Helper — v1.4.0

**New in 1.4.0:** allow partial booking · keep retrying until seats appear · saved passengers with automatic form fill · OTP entry in the app page · sign-in through Cloudflare's human check · Stop = Cancel purchase · precise railway clock. Same booking engine as the Android app (repo `android/`). See CHANGELOG.md.


A personal Chrome (Manifest V3) helper for **eticket.railway.gov.bd**. It remembers your trip, finds a train and class with free seats, picks seats by your preferences, and hands over to you at the OTP step. It can start at a set Dhaka time (for example, when tickets are released) and retry with fresh train lists.

**You stay in control.** The helper types your password only when you press **Sign in** in the app (and never saves it), never types CAPTCHA or OTP codes, only accepts the site’s service-charge / "seats in other coaches will be released" prompt if you switch on *Auto-accept service-charge prompt*, never touches payment, and always asks once before pressing CONTINUE PURCHASE.

## Install

1. Unzip the archive.
2. Open `chrome://extensions` and switch on **Developer mode**.
3. Click **Load unpacked** and pick the unzipped `bdrail-helper` folder (the one containing `manifest.json`).
4. Pin the extension (puzzle icon → pin).
5. **Reload any railway tab that was already open** so the helper can attach to it.

Upgrading from v0.11.x: remove the old version first. Your saved trip settings and passenger profiles are migrated automatically. An old pending schedule is not carried over.

## The app (new in 1.2)

Click **Open app ↗** in the popup for a full-page interface that stays synced with your signed-in railway tab:

- **Book:** search from the app. The train list (times, seats left, fares) appears live, and **Book** starts that train and class straight away.
- **Live booking:** watch every step, press **Confirm & continue**, then **Go to OTP →**.
- **Side-by-side:** puts the railway site in its own window next to the app. A tab hidden behind the app runs slowly, so this keeps booking at full speed.

- **Sign in:** enter your mobile number and password in the app. The app fills in the railway site's own login form in your tab and presses Login. Your password is never saved, logged or sent anywhere else, and Chrome's password manager can fill it for you. If the site asks for a CAPTCHA or a login code, you finish that step on the railway tab.

The app never calls the railway's servers itself. Everything happens in your own tab, exactly as if you clicked it.

## Using it

| Tab | What it’s for |
|---|---|
| **Trip** | From / To (with swap and offline + live station suggestions), date (Today / Tomorrow / +10 days chips), class, number of seats, split-across-coaches. *Open search page* and *Fill page form* never press Search. |
| **Preferences** | Up to three trains in order, a backup class, departure-time window, preferred coaches (and "only these"), Any / Window / Specific seats with a fallback rule. |
| **Passengers** | Up to four profiles saved on this computer; *Fill passenger form* fills the railway’s passenger page and never submits it. |
| **Run** | Start now or at a set Dhaka time, clock sync, attempts, wait between attempts, refresh-between-attempts, click speed, last-run summary, reset. |

The bottom bar is always visible: **Dry-run** switch, **Stop**, and **Start** (it changes to **Schedule · 08:00:00 PM** when a start time is set).

**Recommended first run:** keep Dry-run on, open the train list, press *Start dry-run*. The helper selects seats and stops before CONTINUE PURCHASE so you can see exactly what it would do.

**Live run:** turn Dry-run off. After seats are selected the on-page panel shows **Confirm & continue**. (You can also press CONTINUE PURCHASE on the page yourself.) The helper then waits for the OTP window and leaves the rest to you.

**Scheduled start:** Run → *At a set time* → enter the Dhaka time → *Sync clock* → press *Schedule*. Keep Chrome open and the railway tab signed in on the train-list page. 45 s before the start the helper wakes that tab (optionally bringing it to the front so timers aren’t throttled), counts down, reloads the train list at the exact second and begins.

## How it’s built

```
manifest.json
src/
  shared/      selectors.js (every site-specific selector) · utils.js (pure helpers, settings schema)
  background/  service-worker.js (schedules, resume tokens, notifications, badge)
  content/     overlay.js · prompts.js · search-form.js · passengers.js · flow.js (booking run) · login.js · bridge.js (app sync) · main.js
  app/         app.html/css/js — full-page app synced with the railway tab
  popup/       popup.html/css/js · stations.js (autocomplete) · passengers-ui.js · welcome.html
  receipt/     booking summary page
data/stations.json   offline station list (348)
icons/
dev/          e2e.py · app_test.py · login_test.py · mock_site.html · mock_login.html (Playwright tests against a mock railway page)
```

If the railway website changes its markup, edit **`src/shared/selectors.js`** only. Entries marked *UNVERIFIED* there are best guesses; they fail safe (the helper pauses or skips rather than guessing).

## Privacy and permissions

- `storage` — your settings, passenger profiles and the last run, on this computer only.
- `alarms`, `notifications` — scheduled start and alerts.
- `scripting` — reads the railway page’s own station list for suggestions.
- Host access: `eticket.railway.gov.bd` (the helper itself, plus its server clock for time sync) and `worldtimeapi.org` (time only; no booking data is sent).

## Limits — please read

- Built and tested against a **mock** of the railway pages that follows the recorded selectors; it has not been run against the live site in this release. Try a Dry-run before relying on it.
- Seat-map "window seat" detection assumes the outer seat of each side is the window.
- Departure-time filtering reads the time from the train card text; if it can’t be read, that train is skipped rather than guessed.
- Clock sync is an estimate (±0.5 s when only the railway server clock is reachable).
- Use it for your own journeys and within the railway’s terms; the helper keeps sensible limits (max 4 seats, max 50 attempts, ≥ 3 s between attempts).
