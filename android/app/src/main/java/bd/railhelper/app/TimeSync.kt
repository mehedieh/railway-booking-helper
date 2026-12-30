package bd.railhelper.app

import android.os.SystemClock
import org.json.JSONArray
import org.json.JSONObject
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.URL

/**
 * Clock sync. All offsets are "true time minus System.currentTimeMillis()",
 * which is the same clock as Date.now() in the WebViews.
 *
 *  1. Internet time (SNTP, best of 4 samples): typically ±10–40 ms.
 *  2. The railway server's own clock. Its HTTP Date header only has whole
 *     seconds, so we sample it ~10 times at spread-out moments and intersect
 *     the possible ranges. That pins the server clock down to roughly
 *     ±(round-trip / 2), far better than the ±500 ms of a single reading.
 *     This is the clock that actually decides when tickets open.
 */
object TimeSync {
    private const val NTP_EPOCH_OFFSET_S = 2_208_988_800L
    private val NTP_HOSTS = listOf("time.google.com", "time.cloudflare.com", "pool.ntp.org")
    private const val RAILWAY_URL = MainActivity.SITE_ORIGIN + "/"

    fun run(): JSONObject {
        val errors = JSONArray()
        val out = JSONObject()
        out.put("ntp", try { ntp() } catch (e: Exception) { errors.put("Internet time: ${e.message ?: e.javaClass.simpleName}"); JSONObject.NULL })
        out.put("railway", try { railway() } catch (e: Exception) { errors.put("Railway clock: ${e.message ?: e.javaClass.simpleName}"); JSONObject.NULL })
        out.put("errors", errors)
        out.put("syncedAt", System.currentTimeMillis())
        return out
    }

    // ------------------------------------------------------------------ SNTP
    private fun ntp(): JSONObject {
        var lastError: Exception? = null
        for (host in NTP_HOSTS) {
            try {
                var best: LongArray? = null // offset, rtt
                repeat(4) {
                    val s = sntpOnce(host)
                    if (best == null || s[1] < best!![1]) best = s
                    Thread.sleep(60)
                }
                val b = best!!
                return JSONObject()
                    .put("offsetMs", b[0])
                    .put("rttMs", b[1])
                    .put("uncertaintyMs", maxOf(5L, b[1] / 2))
                    .put("host", host)
            } catch (e: Exception) {
                lastError = e
            }
        }
        throw lastError ?: IllegalStateException("no NTP server reachable")
    }

    private fun sntpOnce(host: String): LongArray {
        DatagramSocket().use { socket ->
            socket.soTimeout = 2500
            val addr = InetAddress.getByName(host)
            val buf = ByteArray(48)
            buf[0] = 0x1B // LI 0, version 3, client mode
            val t0 = System.currentTimeMillis()
            val e0 = SystemClock.elapsedRealtime()
            writeTimestamp(buf, 40, t0)
            socket.send(DatagramPacket(buf, buf.size, addr, 123))
            val resp = DatagramPacket(ByteArray(48), 48)
            socket.receive(resp)
            val t3 = t0 + (SystemClock.elapsedRealtime() - e0)
            val d = resp.data
            val mode = d[0].toInt() and 0x7
            if (mode != 4 && mode != 5) throw IllegalStateException("bad NTP reply")
            val t1 = readTimestamp(d, 32) // server receive
            val t2 = readTimestamp(d, 40) // server transmit
            if (t2 == 0L) throw IllegalStateException("empty NTP reply")
            val offset = ((t1 - t0) + (t2 - t3)) / 2
            val rtt = maxOf(0L, (t3 - t0) - (t2 - t1))
            return longArrayOf(offset, rtt)
        }
    }

    private fun readTimestamp(b: ByteArray, off: Int): Long {
        var sec = 0L
        var frac = 0L
        for (i in 0 until 4) sec = (sec shl 8) or (b[off + i].toLong() and 0xFF)
        for (i in 4 until 8) frac = (frac shl 8) or (b[off + i].toLong() and 0xFF)
        if (sec == 0L && frac == 0L) return 0L
        return (sec - NTP_EPOCH_OFFSET_S) * 1000L + (frac * 1000L ushr 32)
    }

    private fun writeTimestamp(b: ByteArray, off: Int, ms: Long) {
        val sec = ms / 1000L + NTP_EPOCH_OFFSET_S
        val frac = ((ms % 1000L) shl 32) / 1000L
        for (i in 0 until 4) b[off + i] = (sec ushr (8 * (3 - i))).toByte()
        for (i in 0 until 4) b[off + 4 + i] = (frac ushr (8 * (3 - i))).toByte()
    }

    // --------------------------------------------------------- railway clock
    private fun railway(): JSONObject {
        var lo = Long.MIN_VALUE
        var hi = Long.MAX_VALUE
        var samples = 0
        var minRtt = Long.MAX_VALUE
        var lastMid = 0L
        var lastDate = 0L
        for (i in 0 until 10) {
            val conn = URL(RAILWAY_URL).openConnection() as HttpURLConnection
            try {
                conn.requestMethod = "HEAD"
                conn.useCaches = false
                conn.connectTimeout = 4000
                conn.readTimeout = 4000
                conn.instanceFollowRedirects = false
                val a = System.currentTimeMillis()
                conn.responseCode // any status is fine; we only need the Date header
                val b = System.currentTimeMillis()
                val date = conn.getHeaderFieldDate("Date", 0L)
                if (date > 0L) {
                    // At some local instant in [a, b] the server clock read [date, date + 1000).
                    lo = maxOf(lo, date - b)
                    hi = minOf(hi, date + 1000L - a)
                    samples++
                    minRtt = minOf(minRtt, b - a)
                    lastMid = (a + b) / 2
                    lastDate = date
                }
            } finally {
                conn.disconnect()
            }
            Thread.sleep(117) // spread samples across the second
        }
        if (samples == 0) throw IllegalStateException("no Date header from the railway server")
        return if (lo <= hi) {
            JSONObject()
                .put("offsetMs", (lo + hi) / 2)
                .put("uncertaintyMs", maxOf(10L, (hi - lo) / 2))
                .put("samples", samples)
                .put("rttMs", minRtt)
        } else {
            // Inconsistent readings (server behind a balancer with drifting clocks): fall back.
            JSONObject()
                .put("offsetMs", lastDate + 500L - lastMid)
                .put("uncertaintyMs", 500L + minRtt / 2)
                .put("samples", samples)
                .put("rttMs", minRtt)
        }
    }
}
