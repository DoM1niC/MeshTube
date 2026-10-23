package eu.threedns.meshtube.ui.components

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.widget.Toast
import androidx.browser.customtabs.CustomTabColorSchemeParams
import androidx.browser.customtabs.CustomTabsClient
import androidx.browser.customtabs.CustomTabsIntent
import androidx.core.net.toUri
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.PublicVideo
import eu.threedns.meshtube.ui.nav.Login
import eu.threedns.meshtube.ui.nav.Navigator
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/**
 * Adresse im Custom Tab öffnen (Browser in der App, mit Zurück in die App); ohne Browser ein Hinweis. Der Browser wird
 * ausdrücklich gewählt ([browserPackage]): Ohne festes Paket ginge ein meshtube.eu-Link über die App-Link-Verifizierung
 * wieder an MeshTube selbst – und von dort (andere Instanz) wieder in den Browser, im Kreis.
 */
fun openBrowser(context: Context, url: String, toolbarColor: Int? = null) {
    val uri = url.toUri()
    val browser = browserPackage(context)
    try {
        val builder = CustomTabsIntent.Builder().setShowTitle(true)
        if (toolbarColor != null) builder.setDefaultColorSchemeParams(CustomTabColorSchemeParams.Builder().setToolbarColor(toolbarColor).build())
        val tab = builder.build()
        if (browser != null) tab.intent.setPackage(browser)
        tab.launchUrl(context, uri)
    } catch (_: ActivityNotFoundException) {
        try {
            val view = Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            if (browser != null) view.setPackage(browser)
            context.startActivity(view)
        } catch (_: ActivityNotFoundException) {
            Toast.makeText(context, R.string.common_no_browser, Toast.LENGTH_LONG).show()
        }
    }
}

/** Browser mit Custom Tabs (bevorzugt der Standardbrowser), sonst der Standardbrowser überhaupt – nie MeshTube selbst. */
private fun browserPackage(context: Context): String? {
    val own = context.packageName
    runCatching { CustomTabsClient.getPackageName(context, null) }.getOrNull()?.takeIf { it != own }?.let { return it }
    val probe = Intent(Intent.ACTION_VIEW, "https://example.org".toUri()).addCategory(Intent.CATEGORY_BROWSABLE)
    return context.packageManager.resolveActivity(probe, PackageManager.MATCH_DEFAULT_ONLY)?.activityInfo?.packageName
        // „android“ = Auswahldialog (kein Standardbrowser gesetzt): dann das System entscheiden lassen.
        ?.takeIf { it != own && it != "android" }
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
