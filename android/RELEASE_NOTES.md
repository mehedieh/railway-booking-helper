BD Rail Helper: Android app 2.6.0 and Chrome extension 1.6.0.

**Changed in this release (app + extension)**
- **Retrying is automatic now.** The "Keep retrying until seats appear" tick is gone. Every booking keeps trying until seats appear or you press Stop: Auto-book, Book on a specific train, and scheduled starts. While no seats are free, the train list refreshes every N seconds.
- The interval is under Settings → Run: **Refresh while waiting for seats** (default 5 s, minimum 3).
- If a refresh fails to load, it's reloaded automatically and the booking carries on.
- Stop (or Cancel purchase when seats are held) ends it at any time.

**Still included**
Partial booking · saved passengers with automatic form fill · OTP entry in the app · sign-in through Cloudflare's human check · Stop = Cancel purchase · precise railway clock · scheduled starts.

**Install**
- **Android:** open the APK below. It installs as an update over 2.x.
- **Chrome:** unzip the extension zip. In `chrome://extensions` (Developer mode on), copy the new files over your old extension folder and press **Reload** to keep your settings, or **Load unpacked** the new folder.
