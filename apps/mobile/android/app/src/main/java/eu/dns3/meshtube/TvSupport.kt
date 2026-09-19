package eu.dns3.meshtube

import android.app.UiModeManager
import android.content.Context
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.webkit.WebView

/**
 * Android TV / Google TV: EIN APK für Handy und Fernseher.
 *
 * Die Web-Oberfläche entscheidet selbst, ob sie in den Fernbedienungs-Modus
 * schaltet (Fokus-Navigation per Steuerkreuz, 10-Fuß-Design). Sie muss das aber
 * VOR dem ersten Bild wissen — ein asynchroner Plugin-Aufruf käme zu spät, die
 * Seite spränge sichtbar vom Handy- ins TV-Layout. Deshalb hängt die native
 * Schicht ein Kennzeichen an den User-Agent der WebView, bevor die Seite lädt
 * (siehe [MeshTubeBridge.load] — Capacitor registriert Plugins vor loadWebView).
 * `static/theme-init.js` liest es synchron und setzt `html.tv`.
 */
object TvSupport {
    /** Kennzeichen im User-Agent; die Web-Schicht sucht nach „MeshTubeTV". */
    const val USER_AGENT_TOKEN = "MeshTubeTV/1"

    /**
     * Läuft die App auf einem Fernseher? Der UI-Modus ist das verlässliche
     * Signal (Android TV, Google TV, Fire TV); FEATURE_LEANBACK fängt Boxen ab,
     * die den Modus nicht sauber melden.
     */
    @JvmStatic
    fun isTelevision(context: Context): Boolean {
        val uiMode = context.getSystemService(Context.UI_MODE_SERVICE) as? UiModeManager
        if (uiMode?.currentModeType == Configuration.UI_MODE_TYPE_TELEVISION) return true
        return context.packageManager.hasSystemFeature(PackageManager.FEATURE_LEANBACK)
    }

    /** User-Agent der WebView um das TV-Kennzeichen ergänzen (idempotent). */
    @JvmStatic
    fun markWebView(webView: WebView) {
        val settings = webView.settings
        val current = settings.userAgentString ?: return
        if (!current.contains(USER_AGENT_TOKEN)) {
            settings.userAgentString = "$current $USER_AGENT_TOKEN"
        }
    }
}
