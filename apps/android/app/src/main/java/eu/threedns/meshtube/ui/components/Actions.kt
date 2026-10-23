package eu.threedns.meshtube.ui.components

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.widget.Toast
import androidx.browser.customtabs.CustomTabColorSchemeParams
import androidx.browser.customtabs.CustomTabsIntent
import androidx.core.net.toUri
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.PublicVideo
import eu.threedns.meshtube.ui.nav.Login
import eu.threedns.meshtube.ui.nav.Navigator
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/** Adresse im Custom Tab öffnen (Browser in der App, mit Zurück in die App); ohne Browser ein Hinweis. */
fun openBrowser(context: Context, url: String, toolbarColor: Int? = null) {
    try {
        val builder = CustomTabsIntent.Builder().setShowTitle(true)
        if (toolbarColor != null) builder.setDefaultColorSchemeParams(CustomTabColorSchemeParams.Builder().setToolbarColor(toolbarColor).build())
        builder.build().launchUrl(context, url.toUri())
    } catch (_: ActivityNotFoundException) {
        try {
            context.startActivity(Intent(Intent.ACTION_VIEW, url.toUri()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (_: ActivityNotFoundException) {
            Toast.makeText(context, R.string.common_no_browser, Toast.LENGTH_LONG).show()
        }
    }
}

/**
 * Seite der Instanz im Browser öffnen – angemeldet als derselbe Nutzer, falls möglich (Studio, Verwaltung,
 * API-Token): siehe [eu.threedns.meshtube.data.account.AccountManager.browserUrl].
 */
fun openInstancePage(container: AppContainer, context: Context, scope: CoroutineScope, path: String) {
    scope.launch {
        val url = container.account.browserUrl(path)
        openBrowser(context, url)
    }
}

/** Android-Teilen-Dialog mit Titel und Link. */
fun shareLink(context: Context, url: String, title: String? = null) {
    val text = if (title.isNullOrBlank()) url else "$title\n$url"
    val intent = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text)
    if (!title.isNullOrBlank()) intent.putExtra(Intent.EXTRA_SUBJECT, title)
    context.startActivity(Intent.createChooser(intent, context.getString(R.string.common_share)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
}

/** Öffentlicher Link zu einem Video (föderiert: dessen Seite auf der Ursprungsinstanz, sonst /watch bzw. /shorts). */
fun videoShareUrl(container: AppContainer, video: PublicVideo): String = when {
    video.remote -> container.apiClient.pageUrl("/remote/${video.id}")
    video.isShort -> container.apiClient.pageUrl("/shorts/${video.id}")
    else -> container.apiClient.pageUrl("/watch/${video.id}")
}

/** Nur für Angemeldete: sonst zur Anmeldung und `false`. */
fun requireLogin(container: AppContainer, nav: Navigator): Boolean {
    if (container.account.loggedIn) return true
    nav.open(Login())
    return false
}
