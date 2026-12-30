package bd.railhelper.app

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import org.json.JSONObject

/**
 * Wakes the phone and brings the app to the front shortly before a
 * scheduled start, even if the screen was off or the app was in the
 * background. The precise countdown itself runs in the railway page.
 */
object WakeAlarm {
    private const val RC = 4201

    private fun operation(ctx: Context): PendingIntent =
        PendingIntent.getBroadcast(ctx, RC, Intent(ctx, WakeReceiver::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)

    fun canExact(ctx: Context): Boolean {
        val am = ctx.getSystemService(AlarmManager::class.java)
        return Build.VERSION.SDK_INT < 31 || am.canScheduleExactAlarms()
    }

    fun set(ctx: Context, atMs: Long): JSONObject {
        val am = ctx.getSystemService(AlarmManager::class.java)
        val trigger = maxOf(atMs, System.currentTimeMillis() + 1000L)
        val exact = canExact(ctx)
        if (exact) {
            val show = PendingIntent.getActivity(ctx, RC + 1, Intent(ctx, MainActivity::class.java),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
            am.setAlarmClock(AlarmManager.AlarmClockInfo(trigger, show), operation(ctx))
        } else {
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, trigger, operation(ctx))
        }
        return JSONObject().put("exact", exact).put("at", trigger)
    }

    fun cancel(ctx: Context) {
        ctx.getSystemService(AlarmManager::class.java).cancel(operation(ctx))
        Notifier.cancelWake(ctx)
    }
}

class WakeReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        Notifier.wake(ctx)
        val open = Intent(ctx, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_REORDER_TO_FRONT)
            .putExtra(MainActivity.EXTRA_WAKE, true)
        try { ctx.startActivity(open) } catch (_: Exception) { /* the full-screen notification opens it instead */ }
    }
}
