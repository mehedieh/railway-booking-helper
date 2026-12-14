package bd.railhelper.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.DownloadManager
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Typeface
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.print.PrintManager
import android.provider.Settings
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.URLUtil
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewAssetLoader
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import java.util.concurrent.Executors

/**
 * Two WebViews in one screen:
 *   - siteView: the real eticket.railway.gov.bd, signed in as you, with the
 *     helper's page scripts injected into every page (always on).
 *   - appView:  the helper's own interface (assets/ui), drawn on top.
 * The railway page stays laid out underneath the helper so its timers and
 * animation frames keep running at full speed while you use the helper.
 */
class MainActivity : Activity() {

    companion object {
        const val SITE_ORIGIN = "https://eticket.railway.gov.bd"
        const val APP_ORIGIN = "https://appassets.androidplatform.net"
        const val APP_URL = "$APP_ORIGIN/assets/ui/index.html"
        const val EXTRA_WAKE = "bdrail.wake"
        private const val RESUME_TTL_MS = 120_000L
        private const val ROUTE_TIMEOUT_MS = 25_000L
        private val SITE_READ_KEYS = setOf("booking")
        private val SITE_WRITE_KEYS = setOf("lastRun")
        private val SITE_SCRIPTS = listOf(
            "shared/selectors.js", "shared/utils.js",
            "site/overlay.js", "site/prompts.js", "site/search-form.js", "site/passengers.js",
            "site/flow.js", "site/login.js", "site/otp.js", "site/bridge.js", "site/main.js"
        )
    }

    private lateinit var store: Store
    private lateinit var siteView: WebView
    private lateinit var appView: WebView
    private lateinit var siteBox: LinearLayout
    private lateinit var siteStatus: TextView
    private lateinit var bundle: String

    private var siteProxy: JavaScriptReplyProxy? = null
    private var appProxy: JavaScriptReplyProxy? = null
    private val routeWaiters = HashMap<Int, Int>()
    private var routeSeq = 0
    private var resumeToken: JSONObject? = null
    private var resumeSavedAt = 0L
    private var showingSite = false
    private var isResumed = false
    private var docStartScripts = false
    private var wokeByAlarm = false

    private val ui = Handler(Looper.getMainLooper())
    private val io = Executors.newSingleThreadExecutor()

    // ================================================================ setup
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        store = Store(this)
        Notifier.ensureChannels(this)
        if (BuildConfig.DEBUG) WebView.setWebContentsDebuggingEnabled(true)

        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            setContentView(TextView(this).apply {
                text = "Please update \"Android System WebView\" (or Chrome) from the Play Store, then reopen BD Rail Helper."
                setPadding(dp(24), dp(48), dp(24), dp(24))
                textSize = 17f
            })
            return
        }

        bundle = buildBundle()
        buildLayout()
        setupSite()
        setupApp()

        val last = store.getRaw("lastSiteUrl")
        siteView.loadUrl(if (last != null && last.startsWith("$SITE_ORIGIN/")) last else "$SITE_ORIGIN/")
        appView.loadUrl(APP_URL)
        handleWakeIntent(intent)
        askNotificationsOnce()
    }

    private fun dp(v: Int): Int =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), resources.displayMetrics).toInt()

    private fun buildLayout() {
        window.statusBarColor = Color.parseColor("#EDEDED")
        @Suppress("DEPRECATION")
        window.decorView.systemUiVisibility = window.decorView.systemUiVisibility or View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
        val root = FrameLayout(this)
        root.setBackgroundColor(Color.parseColor("#EDEDED"))

        siteView = WebView(this)
        appView = WebView(this)

        siteBox = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        siteBox.addView(siteView, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))

        // Slim bar shown under the railway page: back to the helper + live step.
        val bar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(Color.parseColor("#141414"))
            setPadding(dp(10), dp(8), dp(14), dp(8))
        }
        val back = TextView(this).apply {
            text = "‹  Helper"
            setTextColor(Color.WHITE)
            textSize = 15f
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            setPadding(dp(16), dp(10), dp(18), dp(10))
            background = android.graphics.drawable.GradientDrawable().apply {
                setColor(Color.parseColor("#F4581C"))
                cornerRadius = dp(22).toFloat()
            }
            setOnClickListener { showSite(false) }
        }
        siteStatus = TextView(this).apply {
            setTextColor(Color.parseColor("#D6D6D6"))
            textSize = 13f
            maxLines = 2
            setPadding(dp(12), 0, 0, 0)
            text = "Railway site · helper attached"
        }
        bar.addView(back, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        bar.addView(siteStatus, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        siteBox.addView(bar, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))

        // Some phones (ColorOS, MIUI…) force a dark filter onto every app. Opt out.
        if (Build.VERSION.SDK_INT >= 29) {
            root.isForceDarkAllowed = false
            siteView.isForceDarkAllowed = false
            appView.isForceDarkAllowed = false
        }
        root.addView(siteBox, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        root.addView(appView, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        setContentView(root)
    }

    private fun buildBundle(): String {
        fun asset(path: String) = assets.open(path).bufferedReader().use { it.readText() }
        val sb = StringBuilder()
        sb.append("(function(){\n'use strict';\nif (window.top !== window || window.__bdrBundle) return;\nwindow.__bdrBundle = true;\n")
        sb.append("var boot = function(){\n")
        sb.append(asset("site/shim.js").replace("__APP_VERSION__", BuildConfig.VERSION_NAME))
        for (f in SITE_SCRIPTS) sb.append("\n;\n").append(asset(f))
        sb.append("\n};\nif (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true }); else boot();\n})();")
        return sb.toString()
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun baseSettings(w: WebView) {
        val s = w.settings
        s.javaScriptEnabled = true
        s.domStorageEnabled = true
        s.mediaPlaybackRequiresUserGesture = false
        s.allowFileAccess = false
        s.allowContentAccess = false
        s.setSupportMultipleWindows(false)
        // Some phones force a dark filter onto apps; keep the pages as designed.
        if (WebViewFeature.isFeatureSupported(WebViewFeature.ALGORITHMIC_DARKENING)) {
            WebSettingsCompat.setAlgorithmicDarkeningAllowed(s, false)
        }
        @Suppress("DEPRECATION")
        if (WebViewFeature.isFeatureSupported(WebViewFeature.FORCE_DARK)) {
            WebSettingsCompat.setForceDark(s, WebSettingsCompat.FORCE_DARK_OFF)
        }
    }

    private fun setupSite() {
        baseSettings(siteView)
        siteView.settings.apply {
            setSupportZoom(true)
            builtInZoomControls = true
            displayZoomControls = false
            useWideViewPort = true
            loadWithOverviewMode = true
        }
        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(siteView, true)

        // Only the railway origin can see BDRNative in this WebView.
        WebViewCompat.addWebMessageListener(siteView, "BDRNative", setOf(SITE_ORIGIN),
            object : WebViewCompat.WebMessageListener {
                override fun onPostMessage(view: WebView, message: WebMessageCompat, sourceOrigin: Uri,
                                           isMainFrame: Boolean, replyProxy: JavaScriptReplyProxy) {
                    val data = message.data ?: return
                    if (isMainFrame) onSiteMessage(data, replyProxy)
                }
            })
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            WebViewCompat.addDocumentStartJavaScript(siteView, bundle, setOf(SITE_ORIGIN))
            docStartScripts = true
        }

        siteView.webChromeClient = WebChromeClient()
        siteView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val scheme = request.url.scheme ?: return false
                if (scheme == "http" || scheme == "https") return false
                openExternal(request.url) // bKash / Nagad / intent:// links from payment pages
                return true
            }

            override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
                siteProxy = null
                emit("siteNav", JSONObject().put("url", url ?: ""))
            }

            override fun onPageFinished(view: WebView, url: String?) {
                if (!docStartScripts && url != null && url.startsWith("$SITE_ORIGIN/")) view.evaluateJavascript(bundle, null)
                CookieManager.getInstance().flush()
            }
        }
        siteView.setDownloadListener { url, userAgent, contentDisposition, mimeType, _ ->
            download(url, userAgent, contentDisposition, mimeType)
        }
    }

    private fun setupApp() {
        baseSettings(appView)
        appView.settings.setSupportZoom(false)
        appView.setBackgroundColor(Color.parseColor("#EDEDED"))
        val loader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()
        WebViewCompat.addWebMessageListener(appView, "BDRNative", setOf(APP_ORIGIN),
            object : WebViewCompat.WebMessageListener {
                override fun onPostMessage(view: WebView, message: WebMessageCompat, sourceOrigin: Uri,
                                           isMainFrame: Boolean, replyProxy: JavaScriptReplyProxy) {
                    val data = message.data ?: return
                    if (isMainFrame) onAppMessage(data, replyProxy)
                }
            })
        appView.webChromeClient = WebChromeClient()
        appView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                loader.shouldInterceptRequest(request.url)

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (request.url.toString().startsWith("$APP_ORIGIN/")) return false
                openExternal(request.url)
                return true
            }
        }
    }

    // ============================================================ messaging
    private fun parse(raw: String): JSONObject? = try { JSONObject(raw) } catch (e: Exception) { null }

    private fun replyTo(proxy: JavaScriptReplyProxy?, id: Int, data: Any?) {
        if (id == 0 || proxy == null) return
        try {
            proxy.postMessage(JSONObject().put("kind", "reply").put("id", id).put("data", data ?: JSONObject.NULL).toString())
        } catch (_: Exception) { }
    }

    private fun emit(name: String, data: Any?) {
        try {
            appProxy?.postMessage(JSONObject().put("kind", "event").put("name", name).put("data", data ?: JSONObject.NULL).toString())
        } catch (_: Exception) { }
    }

    private fun toSite(msg: JSONObject) {
        try { siteProxy?.postMessage(msg.toString()) } catch (_: Exception) { }
    }

    private fun broadcastChanged(changes: JSONObject) {
        if (changes.length() == 0) return
        emit("changed", changes)
        val forSite = JSONObject()
        for (k in SITE_READ_KEYS) if (changes.has(k)) forSite.put(k, changes.get(k))
        if (forSite.length() > 0) toSite(JSONObject().put("kind", "changed").put("data", forSite))
    }

    private fun ok(note: String? = null): JSONObject = JSONObject().put("ok", true).apply { if (note != null) put("note", note) }
    private fun fail(note: String): JSONObject = JSONObject().put("ok", false).put("note", note)

    /** Messages from the helper interface (trusted: our own assets). */
    private fun onAppMessage(raw: String, proxy: JavaScriptReplyProxy) {
        appProxy = proxy
        val m = parse(raw) ?: return
        val id = m.optInt("id", 0)
        val data = m.opt("data")
        val obj = data as? JSONObject ?: JSONObject()
        fun reply(d: Any?) = replyTo(proxy, id, d)

        when (m.optString("kind")) {
            "hello" -> {
                reply(JSONObject()
                    .put("version", BuildConfig.VERSION_NAME)
                    .put("siteReady", siteProxy != null)
                    .put("woke", wokeByAlarm)
                    .put("status", phoneStatus()))
                // The railway page may have loaded first: reconnect so it greets this screen.
                toSite(JSONObject().put("kind", "connect"))
            }
            "storageGet" -> reply(store.get(Store.keysOf(data)))
            "storageSet" -> { broadcastChanged(store.set(obj)); reply(true) }
            "storageRemove" -> { broadcastChanged(store.remove(Store.keysOf(data) ?: emptyList())); reply(true) }
            "toSite" -> {
                if (siteProxy == null) { reply(fail("The railway page is still loading.")); return }
                val rid = ++routeSeq
                routeWaiters[rid] = id
                toSite(JSONObject().put("kind", "route").put("id", rid).put("data", data ?: JSONObject.NULL))
                ui.postDelayed({
                    routeWaiters.remove(rid)?.let { replyTo(appProxy, it, fail("The railway page did not answer.").put("timeout", true)) }
                }, ROUTE_TIMEOUT_MS)
            }
            "portPost" -> {
                toSite(JSONObject().put("kind", "portMsg").put("data", data ?: JSONObject.NULL))
                reply(siteProxy != null)
            }
            "navigate" -> {
                val url = obj.optString("url")
                if (url.startsWith("$SITE_ORIGIN/")) { siteProxy = null; siteView.loadUrl(url); reply(true) } else reply(false)
            }
            "reloadSite" -> { siteProxy = null; siteView.reload(); reply(true) }
            "showSite" -> { showSite(true); reply(true) }
            "showApp" -> { showSite(false); reply(true) }
            "siteStatus" -> { siteStatus.text = obj.optString("text", "Railway site · helper attached"); reply(true) }
            "timeSync" -> io.execute {
                val r = try { TimeSync.run() } catch (e: Exception) { JSONObject().put("error", e.message ?: "sync failed") }
                ui.post { replyTo(proxy, id, r) }
            }
            "setAlarm" -> reply(WakeAlarm.set(this, obj.optLong("at")))
            "cancelAlarm" -> { WakeAlarm.cancel(this); reply(true) }
            "keepAwake" -> {
                if (obj.optBoolean("on")) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                reply(true)
            }
            "notify" -> { attention(obj.optString("title", "BD Rail Helper"), obj.optString("message")); reply(true) }
            "status" -> reply(phoneStatus())
            "requestNotifications" -> {
                if (Build.VERSION.SDK_INT >= 33 && !Notifier.canPost(this)) {
                    requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 11)
                    if (store.getFlag("notifAsked")) openAppNotificationSettings()
                }
                store.setFlag("notifAsked")
                reply(true)
            }
            "openAlarmSettings" -> {
                if (Build.VERSION.SDK_INT >= 31) {
                    try {
                        startActivity(Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, Uri.parse("package:$packageName")))
                    } catch (_: Exception) { openAppSettings() }
                }
                reply(true)
            }
            "openBatterySettings" -> {
                try { startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)) } catch (_: Exception) { openAppSettings() }
                reply(true)
            }
            "printSite" -> { printSite(); reply(true) }
            "signOutSite" -> {
                CookieManager.getInstance().removeAllCookies { siteView.clearCache(false); siteView.loadUrl("$SITE_ORIGIN/") }
                android.webkit.WebStorage.getInstance().deleteOrigin(SITE_ORIGIN)
                reply(true)
            }
            "toast" -> { Toast.makeText(this, obj.optString("text"), Toast.LENGTH_SHORT).show(); reply(true) }
            else -> reply(null)
        }
    }

    /** Messages from the railway page. Untrusted: only a few things are allowed. */
    private fun onSiteMessage(raw: String, proxy: JavaScriptReplyProxy) {
        siteProxy = proxy
        val m = parse(raw) ?: return
        val id = m.optInt("id", 0)
        val data = m.opt("data")
        val obj = data as? JSONObject ?: JSONObject()
        fun reply(d: Any?) = replyTo(proxy, id, d)

        when (m.optString("kind")) {
            "hello" -> {
                val url = obj.optString("url")
                if (url.startsWith("$SITE_ORIGIN/booking/train/search")) store.putRaw("lastSiteUrl", url)
                toSite(JSONObject().put("kind", "connect"))
                emit("siteHello", JSONObject().put("url", url))
            }
            "runtime" -> reply(handleRuntime(obj))
            "storageGet" -> {
                val keys = (Store.keysOf(data) ?: SITE_READ_KEYS.toList()).filter { it in SITE_READ_KEYS }
                reply(store.get(keys))
            }
            "storageSet" -> {
                val allowed = JSONObject()
                for (k in SITE_WRITE_KEYS) if (obj.has(k)) allowed.put(k, obj.get(k))
                broadcastChanged(store.set(allowed))
                reply(true)
            }
            "storageRemove" -> reply(false)
            "routeReply" -> routeWaiters.remove(id)?.let { replyTo(appProxy, it, data) }
            "portPost" -> emit("port", data)
            "print" -> printSite()
        }
    }

    private fun handleRuntime(msg: JSONObject): JSONObject {
        val now = System.currentTimeMillis()
        return when (msg.optString("type")) {
            "SAVE_RESUME" -> {
                resumeToken = JSONObject()
                    .put("booking", msg.opt("booking") ?: JSONObject())
                    .put("attempt", msg.optInt("attempt", 1).coerceIn(1, 1_000_000))
                    .put("scheduleId", if (msg.opt("scheduleId") is String) msg.getString("scheduleId") else JSONObject.NULL)
                resumeSavedAt = now
                ok()
            }
            "TAKE_RESUME" -> {
                val t = resumeToken
                resumeToken = null
                JSONObject().put("ok", true).put("token", if (t != null && now - resumeSavedAt < RESUME_TTL_MS) t else JSONObject.NULL)
            }
            "NOTIFY" -> {
                val title = msg.optString("title", "BD Rail Helper")
                val text = msg.optString("message")
                attention(title, text)
                emit("attention", JSONObject().put("title", title).put("message", text).put("at", now))
                ok()
            }
            "SCHEDULE_STARTED" -> { emit("scheduleStarted", msg); ok() }
            "CANCEL_SCHEDULE" -> { emit("cancelSchedule", msg); ok() }
            else -> fail("Unknown request.")
        }
    }

    // ============================================================== helpers
    private fun showSite(on: Boolean) {
        showingSite = on
        appView.visibility = if (on) View.GONE else View.VISIBLE
        window.statusBarColor = Color.parseColor("#EDEDED")
        emit("view", JSONObject().put("site", on))
    }

    private fun attention(title: String, text: String) {
        Notifier.buzz(this)
        if (!isResumed) Notifier.alert(this, title, text)
    }

    private fun phoneStatus(): JSONObject = JSONObject()
        .put("notifications", Notifier.canPost(this))
        .put("exactAlarms", WakeAlarm.canExact(this))
        .put("sdk", Build.VERSION.SDK_INT)

    private fun askNotificationsOnce() {
        if (Build.VERSION.SDK_INT >= 33 && !Notifier.canPost(this) && !store.getFlag("notifAsked")) {
            store.setFlag("notifAsked")
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 11)
        }
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        emit("status", phoneStatus())
    }

    private fun openAppSettings() {
        try {
            startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")))
        } catch (_: Exception) { }
    }

    private fun openAppNotificationSettings() {
        try {
            startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, packageName))
        } catch (_: Exception) { openAppSettings() }
    }

    private fun openExternal(uri: Uri) {
        try {
            val intent = if (uri.scheme == "intent") Intent.parseUri(uri.toString(), Intent.URI_INTENT_SCHEME)
            else Intent(Intent.ACTION_VIEW, uri)
            intent.addCategory(Intent.CATEGORY_BROWSABLE)
            intent.component = null
            intent.selector = null
            startActivity(intent)
        } catch (e: ActivityNotFoundException) {
            Toast.makeText(this, "No app can open this link.", Toast.LENGTH_SHORT).show()
        } catch (e: Exception) {
            Toast.makeText(this, "Couldn't open that link.", Toast.LENGTH_SHORT).show()
        }
    }

    private fun printSite() {
        try {
            val pm = getSystemService(PrintManager::class.java)
            val name = "BD Rail - ${siteView.title ?: "ticket"}"
            pm.print(name, siteView.createPrintDocumentAdapter(name), null)
        } catch (e: Exception) {
            Toast.makeText(this, "Printing isn't available here.", Toast.LENGTH_SHORT).show()
        }
    }

    private fun download(url: String, userAgent: String?, contentDisposition: String?, mimeType: String?) {
        if (url.startsWith("blob:") || url.startsWith("data:")) {
            Toast.makeText(this, "Use Print → Save as PDF to keep a copy of this page.", Toast.LENGTH_LONG).show()
            return
        }
        try {
            val name = URLUtil.guessFileName(url, contentDisposition, mimeType)
            val req = DownloadManager.Request(Uri.parse(url))
                .setTitle(name)
                .setMimeType(mimeType)
                .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name)
            CookieManager.getInstance().getCookie(url)?.let { req.addRequestHeader("Cookie", it) }
            if (!userAgent.isNullOrEmpty()) req.addRequestHeader("User-Agent", userAgent)
            getSystemService(DownloadManager::class.java).enqueue(req)
            Toast.makeText(this, "Downloading $name", Toast.LENGTH_SHORT).show()
        } catch (e: Exception) {
            openExternal(Uri.parse(url))
        }
    }

    private fun handleWakeIntent(intent: Intent?) {
        if (intent?.getBooleanExtra(EXTRA_WAKE, false) != true) return
        wokeByAlarm = true
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
        } else {
            @Suppress("DEPRECATION")
            window.addFlags(WindowManager.LayoutParams.FLAG_SHOW_WHEN_LOCKED or WindowManager.LayoutParams.FLAG_TURN_SCREEN_ON)
        }
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        Notifier.cancelWake(this)
        emit("wake", JSONObject().put("at", System.currentTimeMillis()))
    }

    // ============================================================ lifecycle
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleWakeIntent(intent)
    }

    override fun onResume() {
        super.onResume()
        isResumed = true
        if (::appView.isInitialized) emit("resume", JSONObject().put("status", phoneStatus()))
    }

    override fun onPause() {
        super.onPause()
        isResumed = false
        CookieManager.getInstance().flush()
        // Deliberately NOT pausing the WebViews: a scheduled run must keep counting.
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        if (!::appView.isInitialized) { super.onBackPressed(); return }
        if (showingSite) {
            if (siteView.canGoBack()) siteView.goBack() else showSite(false)
            return
        }
        appView.evaluateJavascript("(window.__onBack && window.__onBack()) ? 'yes' : 'no'") { r ->
            if (r?.contains("yes") != true) moveTaskToBack(true) // keep the helper alive in the background
        }
    }

    override fun onDestroy() {
        io.shutdownNow()
        if (::siteView.isInitialized) siteView.destroy()
        if (::appView.isInitialized) appView.destroy()
        super.onDestroy()
    }
}
