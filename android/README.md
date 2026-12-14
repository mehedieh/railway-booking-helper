# BD Rail Helper — Android (v2.6.0)

The BD Rail Booking Helper Chrome extension, rebuilt as an Android app. The helper is **always attached**: the app holds the real
eticket.railway.gov.bd site in a built-in browser and injects the helper into every page, so there is no extension to switch on.

## How it works
- **Two layers in one screen.** The railway site (signed in as you) runs underneath; the helper's interface sits on top.
  The site stays laid out underneath, so its timers keep full speed while you use the helper.
- **Same booking engine as v1.3.0.** `assets/site/*.js` are the extension's content scripts, almost unchanged.
  `assets/site/shim.js` stands in for `chrome.*`. Site selectors still live only in `assets/shared/selectors.js`.
- **Locked-down bridge.** Only the railway origin can talk to the app. It can read the trip settings and write the last-run summary;
  passenger profiles stay in the app until you press *Fill passenger form*.

## What's new compared with the extension
- Mobile interface: Home search card, date strip, ticket-style train cards, live booking view, boarding-pass summary.
- **Precise railway clock.** Samples the railway server's `Date` header ~10 times and intersects the ranges (about ±RTT/2 instead of ±500 ms). Internet time (SNTP) is the fallback.
- **Scheduled start that survives a sleeping phone.** An alarm wakes the phone and opens the app 2 minutes early.
  The screen stays on while a schedule or run is active, and the page is re-armed if it reloads.
- **OTP inside the app.** When the OTP window opens, type (or paste from the keyboard's SMS suggestion) the code in the helper.
  It fills the site's OTP boxes and presses Verify, shows the site's error if the code is wrong, then hands you the railway page for payment.
  The code is used once and never saved.
- The live station list is read from the site, with the offline list of 348 stations as a fallback.
- Print / Save as PDF works (WebView's `window.print()` is routed to Android printing). Downloads go to *Downloads*.
- **Allow partial booking** (Settings → Seats): keep fewer seats than asked instead of moving on; options with all your seats are still tried first.
- **Retries by itself until seats appear:** every booking (Auto-book, Book on a train, scheduled start) refreshes the train list every N seconds (Settings → Run, min 3) until seats appear or you press Stop.
- **Saved passengers with auto-fill:** keep up to 10 passengers, switch each on/off, and turn on Auto-fill: the railway's passenger form fills itself (empty boxes only, never submits).
- **Cancel purchase:** Stop works for the whole session, even after the OTP: it asks, then unselects held seats, closes the OTP window, or presses the site's Cancel.
- bKash/Nagad links open their apps. Rotating the phone never reloads a running booking.

Safety rules: Cloudflare's check is ticked by you, OTP comes only from what you type, no payment actions, one confirmation before CONTINUE PURCHASE,
max 4 seats, keep-retrying refreshes ≥3 s apart.

## Build (GitHub Actions)
Push to `android-app`. When `versionName` in `app/build.gradle.kts` is new, a signed build also publishes a GitHub release (`android-v<version>`) with the APK and `RELEASE_NOTES.md`. The workflow `.github/workflows/android.yml` (repo root) builds `assembleRelease` and uploads the APK as an artifact.

**Stable signing (needed to install updates over an older copy):** add these repo secrets:
`SIGNING_KEYSTORE_BASE64`, `SIGNING_STORE_PASSWORD`, `SIGNING_KEY_ALIAS`, `SIGNING_KEY_PASSWORD`.
```
keytool -genkeypair -v -keystore release.jks -alias bdrail -keyalg RSA -keysize 2048 -validity 10000
base64 -w0 release.jks   # paste into SIGNING_KEYSTORE_BASE64
```
Without them the APK is signed with the runner's throwaway debug key, so each new build must be installed fresh (uninstall first).

Local build: Android Studio (Ladybug or newer) → open the folder, or `gradle :app:assembleRelease` with Gradle 8.9 + JDK 17.

## First run on the phone
1. Allow notifications. In *Settings → Phone*, allow **exact alarms** and set battery to **Unrestricted**.
2. Tap the person icon to sign in (or sign in on the railway page itself).
3. Keep **Practice mode** on for a first run.

## Test bench
`python3 dev/harness.py` runs the interface and injected scripts in desktop Chromium against the mock railway page. Python plays the Android side.
It covers 8 checks: attach, search, practice booking, live booking + OTP hand-over, scheduled start with reload, passengers, bridge permissions, and script errors.

## Limits
- Tested against a **mock** of the railway pages, not the live site; selectors marked UNVERIFIED may need a tweak. Do a practice run first.
- Downloads created by the site as `blob:` links can't be saved directly — use *Print / save page*.
- Use it for your own journeys and within Bangladesh Railway's terms.
