package eu.threedns.meshtube.util

import android.app.UiModeManager
import android.content.Context
import android.content.pm.PackageManager
import android.content.res.Configuration

/** Android TV / Google TV / Fire TV: EIN APK für Handy und Fernseher. */
object TvSupport {
    /**
     * Läuft die App auf einem Fernseher? Der UI-Modus ist das verlässliche Signal; FEATURE_LEANBACK fängt Boxen ab, die den
     * Modus nicht sauber melden.
     */
    fun isTelevision(context: Context): Boolean {
        val uiMode = context.getSystemService(Context.UI_MODE_SERVICE) as? UiModeManager
        if (uiMode?.currentModeType == Configuration.UI_MODE_TYPE_TELEVISION) return true
        return context.packageManager.hasSystemFeature(PackageManager.FEATURE_LEANBACK)
    }
}
