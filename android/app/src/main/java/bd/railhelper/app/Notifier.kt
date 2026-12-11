package bd.railhelper.app

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.VibrationEffect
import android.os.Vibrator

object Notifier {
    private const val CH_ALERT = "booking_alerts"
    private const val CH_WAKE = "scheduled_start"
    private const val WAKE_ID = 7001
    private var nextId = 7100

    fun ensureChannels(ctx: Context) {
        val nm = ctx.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CH_ALERT, "Booking alerts", NotificationManager.IMPORTANCE_HIGH).apply {
            description = "When the booking needs you: seats selected, OTP, CAPTCHA or a decision."
            enableVibration(true)
            vibrationPattern = longArrayOf(0, 250, 150, 250, 150, 400)
        })
        nm.createNotificationChannel(NotificationChannel(CH_WAKE, "Scheduled start", NotificationManager.IMPORTANCE_HIGH).apply {
            description = "Opens the app shortly before a scheduled auto-book."
            enableVibration(true)
        })
    }

    fun canPost(ctx: Context): Boolean =
        Build.VERSION.SDK_INT < 33 ||
            ctx.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED

    private fun openIntent(ctx: Context, wake: Boolean): PendingIntent {
        val i = Intent(ctx, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .putExtra(MainActivity.EXTRA_WAKE, wake)
        return PendingIntent.getActivity(ctx, if (wake) 1 else 0, i,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }

    fun alert(ctx: Context, title: String, text: String) {
        if (!canPost(ctx)) return
        val n = Notification.Builder(ctx, CH_ALERT)
            .setSmallIcon(R.drawable.ic_stat_train)
            .setContentTitle(title.take(120))
            .setContentText(text.take(400))
            .setStyle(Notification.BigTextStyle().bigText(text.take(400)))
            .setCategory(Notification.CATEGORY_REMINDER)
            .setAutoCancel(true)
            .setContentIntent(openIntent(ctx, false))
            .build()
        ctx.getSystemService(NotificationManager::class.java).notify(nextId++, n)
    }

    /** Full-screen intent: wakes and opens the app (like an alarm clock). */
    fun wake(ctx: Context) {
        if (!canPost(ctx)) return
        val pi = openIntent(ctx, true)
        val n = Notification.Builder(ctx, CH_WAKE)
            .setSmallIcon(R.drawable.ic_stat_train)
            .setContentTitle("Auto-book starts soon")
            .setContentText("Opening BD Rail Helper so the booking starts on time.")
            .setCategory(Notification.CATEGORY_ALARM)
            .setFullScreenIntent(pi, true)
            .setContentIntent(pi)
            .setAutoCancel(true)
            .setTimeoutAfter(5 * 60_000L)
            .build()
        ctx.getSystemService(NotificationManager::class.java).notify(WAKE_ID, n)
    }

    fun cancelWake(ctx: Context) {
        ctx.getSystemService(NotificationManager::class.java).cancel(WAKE_ID)
    }

    @Suppress("DEPRECATION")
    fun buzz(ctx: Context) {
        try {
            val v = ctx.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator ?: return
            v.vibrate(VibrationEffect.createWaveform(longArrayOf(0, 250, 150, 250, 150, 400), -1))
        } catch (_: Exception) { }
    }
}
