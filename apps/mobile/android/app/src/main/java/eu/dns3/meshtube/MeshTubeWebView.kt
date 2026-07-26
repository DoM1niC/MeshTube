package eu.dns3.meshtube

import android.content.Context
import android.util.AttributeSet
import android.view.View
import com.getcapacitor.CapacitorWebView

/**
 * WebView der App mit Hintergrundwiedergabe.
 *
 * Chromium hält die Wiedergabe eines `<video>` an, sobald das Fenster unsichtbar
 * wird — beim Bildschirm-Aus also sofort. Für eine Videoseite ist das richtig,
 * für ein Video mit Media-Notification nicht: dort erwartet der Nutzer, dass er
 * das Display ausschalten kann und weiterhört. Ohne diesen Override stoppte die
 * Wiedergabe, ließ sich aus der Benachrichtigung heraus nicht wieder starten
 * (nur durch Öffnen der App) und ein offenes PiP-Fenster blieb als eingefrorenes
 * Bild zurück.
 *
 * Solange [MeshTubeBridge.isBackgroundPlaybackAllowed] gilt, melden wir dem
 * Chromium-Unterbau weiterhin ein sichtbares Fenster. Am Leben hält den Prozess
 * dabei der Foreground-Service der Media-Session (Typ `mediaPlayback`) — ohne
 * ihn fröre Android die App im Hintergrund ohnehin ein. Endet die Wiedergabe
 * (Player abgebaut), nimmt die Web-Schicht das Flag zurück und die WebView
 * verhält sich wieder normal.
 *
 * Eingehängt über `res/layout/capacitor_bridge_layout_main.xml`, das die
 * gleichnamige Layout-Datei von @capacitor/android überschreibt. Capacitor
 * erwartet dort eine CapacitorWebView — davon erbt diese Klasse, sonst
 * verweigert die Bridge den Start.
 */
class MeshTubeWebView(context: Context, attrs: AttributeSet?) : CapacitorWebView(context, attrs) {

    /** Fenster unsichtbar (Bildschirm aus, App im Hintergrund) */
    override fun onWindowVisibilityChanged(visibility: Int) {
        super.onWindowVisibilityChanged(effectiveVisibility(visibility))
    }

    /** View unsichtbar geschaltet (z. B. beim Wechsel in ein anderes Fenster) */
    override fun onVisibilityChanged(changedView: View, visibility: Int) {
        super.onVisibilityChanged(changedView, effectiveVisibility(visibility))
    }

    private fun effectiveVisibility(visibility: Int): Int =
        if (visibility != View.VISIBLE && MeshTubeBridge.isBackgroundPlaybackAllowed()) {
            View.VISIBLE
        } else {
            visibility
        }
}
