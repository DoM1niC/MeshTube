package eu.threedns.meshtube.data.session

import android.content.Context
import android.util.Log
import eu.threedns.meshtube.util.bestEffort
import java.io.File

/**
 * Umstieg von der alten Capacitor-App (gleiche Paket-ID, gleicher Schlüssel — Android installiert diese App als Update
 * darüber, die App-Daten bleiben). Die alte App spiegelte Session-Token und Instanz-URL für die Knöpfe ihrer
 * Push-Benachrichtigungen in die SharedPreferences `meshtube_push` (PushStore.saveAuth): Daraus übernimmt die native
 * App die Anmeldung, man ist nach dem Update also weiter angemeldet.
 *
 * Danach räumt sie die Reste der WebView weg (Web-Speicher, Cache, Service Worker — gern 50–200 MB), die nichts mehr
 * liest. Einmalig: Ein Merker in denselben Preferences verhindert, dass ein späteres Abmelden durch einen erneuten
 * Import rückgängig gemacht wird.
 */
internal object LegacyMigration {
    private const val TAG = "MeshTube"
    private const val PREFS = "meshtube_push"
    private const val KEY_TOKEN = "session_token"
    private const val KEY_BASE_URL = "base_url"
    private const val KEY_DONE = "native_migrated"

    suspend fun run(context: Context, store: SessionStore) {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        if (prefs.getBoolean(KEY_DONE, false)) return
        val baseUrl = prefs.getString(KEY_BASE_URL, null)?.trim()?.trimEnd('/')
        val token = prefs.getString(KEY_TOKEN, null)?.trim()
        if (!baseUrl.isNullOrEmpty() && (baseUrl.startsWith("https://") || baseUrl.startsWith("http://")) && store.isEmpty()) {
            store.importLegacy(baseUrl, token)
            Log.i(TAG, "Anmeldung der alten App übernommen (${if (token.isNullOrEmpty()) "nur Instanz" else "mit Sitzung"})")
        }
        // Token nicht doppelt liegen lassen; der Merker bleibt.
        prefs.edit().clear().putBoolean(KEY_DONE, true).apply()
        // Die WebView-Reste (gern 50–200 MB) im Hintergrund löschen: Der Aufruf läuft beim Start synchron im
        // Application.onCreate – rekursives Löschen dort hielt den Splash sekundenlang an (ANR-Gefahr).
        Thread({ cleanWebViewData(context) }, "MeshTube-Migration").apply { priority = Thread.MIN_PRIORITY }.start()
    }

    /** Daten der WebView der alten App (app_webview, Cache) – die native App braucht sie nicht. */
    private fun cleanWebViewData(context: Context) {
        val dataDir = context.dataDir
        listOf(
            File(dataDir, "app_webview"),
            File(context.cacheDir, "WebView"),
            File(dataDir, "app_textures"),
            File(dataDir, "app_capacitor"),
        ).forEach { dir ->
            if (dir.exists()) runCatching { dir.deleteRecursively() }.onFailure { Log.w(TAG, "Alte WebView-Daten nicht löschbar: ${dir.name}") }
        }
        // Gespeicherte Einstellungen der Capacitor-Plugins.
        listOf("CapacitorStorage", "WebViewChromiumPrefs").forEach { name ->
            bestEffort { context.deleteSharedPreferences(name) }
        }
    }
}
