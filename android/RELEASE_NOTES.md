BD Rail Helper — Android app 2.4.0 and Chrome extension 1.4.0. Both now have the same features.

**New in this release (app + extension)**
- **Allow partial booking:** if fewer seats than you asked for can be held, keep them and continue with fewer. Off: release them and try the next coach. Options with all your seats are still tried first.
- **Keep retrying until seats appear:** tick it and the railway page refreshes every N seconds (minimum 3). Booking starts by itself as soon as seats appear. Untick or press Stop to end. If a refresh fails to load, it's retried.
- **Saved passengers with auto-fill:** save up to 10 passengers and switch each on or off. With **Auto-fill passenger form** on, the railway's passenger form fills itself as soon as it appears. Only empty passenger boxes are filled (the account holder the site pre-fills is left alone), and nothing is submitted.

**Extension 1.4.0 also gets everything the app gained since 1.3.0**
- OTP entry in the app page (Verify pressed for you, wrong-code error shown, Resend).
- Sign-in through Cloudflare's "Verify you are human": you tick it, the extension presses LOGIN.
- Stop works for the whole session and becomes **Cancel purchase** when seats are held.
- A more precise railway server clock for scheduled starts.

**Install**
- **Android:** download the APK below and open it. It installs as an update over 2.x.
- **Chrome:** download the extension zip and unzip it. In `chrome://extensions`, turn on Developer mode. If 1.3 is installed, remove it first, then click **Load unpacked** and choose the unzipped folder. Your saved settings stay if you instead replace the files in the old folder and press Reload.
