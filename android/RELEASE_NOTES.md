BD Rail Helper: Android app 2.5.0 and Chrome extension 1.5.0.

**Changed in this release (app + extension)**
- **The retry limit is gone.** The "Attempts (1–50)", "Seconds/Wait between" and "Refresh between attempts" settings are removed. Auto-book now makes one pass over the train list. To keep trying, tick **Keep retrying until seats appear**: it has no limit, refreshes every N seconds (minimum 3) and stops when seats are booked or when you untick it or press Stop.
- **Scheduled starts keep retrying by themselves** until seats appear (or you press Stop), at the keep-retrying interval. Seats that show up a few seconds after the release second aren't missed.

**Still included**
Partial booking · keep retrying until seats appear · saved passengers with automatic form fill · OTP entry in the app · sign-in through Cloudflare's human check · Stop = Cancel purchase · precise railway clock.

**Install**
- **Android:** open the APK below. It installs as an update over 2.x.
- **Chrome:** unzip the extension zip. In `chrome://extensions` (Developer mode on), copy the new files over your old extension folder and press **Reload** to keep your settings, or **Load unpacked** the new folder.
