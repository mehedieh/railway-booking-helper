package bd.railhelper.app

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/**
 * Small key/value store with chrome.storage.local semantics: every value is
 * any JSON value. Values are kept on this phone only (allowBackup is off).
 */
class Store(context: Context) {
    private val prefs = context.getSharedPreferences("bdrail_store", Context.MODE_PRIVATE)

    private fun wrap(value: Any?): String = JSONArray().put(value ?: JSONObject.NULL).toString()

    private fun unwrap(raw: String): Any? = try {
        JSONArray(raw).opt(0)
    } catch (e: Exception) {
        null
    }

    /** keys == null returns everything. */
    fun get(keys: Collection<String>?): JSONObject {
        val out = JSONObject()
        val names = keys ?: prefs.all.keys.filter { it.startsWith(PREFIX) }.map { it.removePrefix(PREFIX) }
        for (k in names) {
            val raw = prefs.getString(PREFIX + k, null) ?: continue
            out.put(k, unwrap(raw) ?: JSONObject.NULL)
        }
        return out
    }

    /** Saves every key of [values]; returns chrome-style changes {key: {newValue}}. */
    fun set(values: JSONObject): JSONObject {
        val changes = JSONObject()
        val editor = prefs.edit()
        val it = values.keys()
        while (it.hasNext()) {
            val k = it.next()
            val v = values.opt(k)
            editor.putString(PREFIX + k, wrap(v))
            changes.put(k, JSONObject().put("newValue", v ?: JSONObject.NULL))
        }
        editor.apply()
        return changes
    }

    fun remove(keys: Collection<String>): JSONObject {
        val changes = JSONObject()
        val editor = prefs.edit()
        for (k in keys) {
            editor.remove(PREFIX + k)
            changes.put(k, JSONObject())
        }
        editor.apply()
        return changes
    }

    fun getRaw(key: String): String? = prefs.getString(NATIVE + key, null)
    fun putRaw(key: String, value: String) { prefs.edit().putString(NATIVE + key, value).apply() }
    fun getFlag(key: String): Boolean = prefs.getBoolean(NATIVE + key, false)
    fun setFlag(key: String) { prefs.edit().putBoolean(NATIVE + key, true).apply() }

    companion object {
        private const val PREFIX = "k:"
        private const val NATIVE = "n:"

        fun keysOf(data: Any?): List<String>? = when (data) {
            is JSONArray -> (0 until data.length()).mapNotNull { data.optString(it).takeIf { s -> s.isNotEmpty() } }
            is String -> listOf(data)
            else -> null
        }
    }
}
