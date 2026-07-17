package eu.dns3.meshtube

import android.content.Context

/**
 * Persistiert den UnifiedPush-Endpoint, damit er auch nach App-Neustart
 * (und ohne laufende WebView) verfügbar ist.
 */
object PushStore {
    private const val PREFS = "meshtube_push"
    private const val KEY_ENDPOINT = "endpoint"

    fun saveEndpoint(context: Context, endpoint: String?) {
        val editor = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
        if (endpoint == null) editor.remove(KEY_ENDPOINT) else editor.putString(KEY_ENDPOINT, endpoint)
        editor.apply()
    }

    fun getEndpoint(context: Context): String? =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_ENDPOINT, null)
}
