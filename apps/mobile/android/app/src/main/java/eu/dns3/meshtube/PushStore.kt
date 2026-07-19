package eu.dns3.meshtube

import android.content.Context

/**
 * Persistiert den UnifiedPush-Endpoint sowie Session-Token + Instanz-URL,
 * damit sie auch nach App-Neustart (und ohne laufende WebView) verfügbar
 * sind — die Notification-Aktions-Buttons (Gelesen/Liken) machen damit
 * API-Calls direkt aus dem BroadcastReceiver.
 */
object PushStore {
    private const val PREFS = "meshtube_push"
    private const val KEY_ENDPOINT = "endpoint"
    private const val KEY_KIND = "endpoint_kind"
    private const val KEY_TOKEN = "session_token"
    private const val KEY_BASE_URL = "base_url"

    /** kind = "unifiedpush" | "fcm"; bei endpoint == null wird beides entfernt. */
    fun saveEndpoint(context: Context, endpoint: String?, kind: String = "unifiedpush") {
        val editor = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
        if (endpoint == null) {
            editor.remove(KEY_ENDPOINT)
            editor.remove(KEY_KIND)
        } else {
            editor.putString(KEY_ENDPOINT, endpoint)
            editor.putString(KEY_KIND, kind)
        }
        editor.apply()
    }

    fun getEndpoint(context: Context): String? =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_ENDPOINT, null)

    fun getKind(context: Context): String? =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_KIND, null)

    /** Session-Token + Instanz-URL spiegeln (von der WebView via Bridge.setAuth). */
    fun saveAuth(context: Context, token: String?, baseUrl: String?) {
        val editor = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
        if (token.isNullOrEmpty()) editor.remove(KEY_TOKEN) else editor.putString(KEY_TOKEN, token)
        if (baseUrl.isNullOrEmpty()) editor.remove(KEY_BASE_URL) else editor.putString(KEY_BASE_URL, baseUrl)
        editor.apply()
    }

    fun getToken(context: Context): String? =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_TOKEN, null)

    fun getBaseUrl(context: Context): String? =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_BASE_URL, null)
}
