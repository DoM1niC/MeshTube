package eu.threedns.meshtube.ui.settings

import android.content.Intent
import android.provider.Settings
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Article
import androidx.compose.material.icons.outlined.AdminPanelSettings
import androidx.compose.material.icons.outlined.Autorenew
import androidx.compose.material.icons.outlined.Code
import androidx.compose.material.icons.outlined.ContactMail
import androidx.compose.material.icons.outlined.Gavel
import androidx.compose.material.icons.outlined.Info
import androidx.compose.material.icons.outlined.InstallMobile
import androidx.compose.material.icons.outlined.Key
import androidx.compose.material.icons.outlined.PrivacyTip
import androidx.compose.material.icons.outlined.SystemUpdate
import androidx.compose.material.icons.outlined.VideoLibrary
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import eu.threedns.meshtube.BuildConfig
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.LegalItem
import eu.threedns.meshtube.ui.components.SettingsGroup
import eu.threedns.meshtube.ui.components.SettingsNote
import eu.threedns.meshtube.ui.components.SettingsRow
import eu.threedns.meshtube.ui.components.openBrowser
import eu.threedns.meshtube.ui.components.openInstancePage
import eu.threedns.meshtube.ui.nav.LegalText
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.StudioHome
import eu.threedns.meshtube.ui.update.UpdateCard
import eu.threedns.meshtube.ui.update.updateStatusText
import eu.threedns.meshtube.update.UpdateRules
import eu.threedns.meshtube.util.bestEffort
import kotlinx.coroutines.launch

private const val SOURCE_URL = "https://git.3dns.eu/dom1nic/MeshTube"

/** Rechtliche Texte der Instanz in fester Reihenfolge. */
internal object LegalKinds {
    const val IMPRINT = "imprint"
    const val PRIVACY = "privacy"
    const val TERMS = "terms"
    const val CONTACT = "contact"
}

internal fun legalTitle(kind: String): Int = when (kind) {
    LegalKinds.IMPRINT -> R.string.settings_legal_imprint
    LegalKinds.PRIVACY -> R.string.settings_legal_privacy
    LegalKinds.TERMS -> R.string.settings_legal_terms
    else -> R.string.settings_legal_contact
}

/** Erweitert: Studio (in der App), Verwaltung (nur Admins) und API-Token – im Browser, angemeldet als derselbe Nutzer. */
@Composable
internal fun AdvancedPage() {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val user by container.account.user.collectAsStateWithLifecycle()
    SettingsGroup(footer = stringResource(R.string.settings_advanced_hint)) {
        ClickRow(Icons.Outlined.VideoLibrary, stringResource(R.string.settings_studio), stringResource(R.string.settings_studio_summary)) {
            nav.open(StudioHome)
        }
        if (user?.isAdmin == true) {
            ClickRow(Icons.Outlined.AdminPanelSettings, stringResource(R.string.settings_admin), stringResource(R.string.settings_admin_summary)) {
                openInstancePage(container, context, scope, "/admin")
            }
        }
        ClickRow(Icons.Outlined.Key, stringResource(R.string.settings_api_tokens), stringResource(R.string.settings_api_tokens_summary)) {
            openInstancePage(container, context, scope, "/settings/api-tokens")
        }
    }
}

/** Hilfe: Version, Quellcode, Rechtliches der Instanz und – wie bei MeshUp – die App-Updates. */
@Composable
internal fun HelpPage() {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val context = LocalContext.current
    val config by container.account.config.collectAsStateWithLifecycle()
    // „nightly-20261023-1200 (3f2a1b9)“: Versionsname und Commit des Builds.
    val version = BuildConfig.VERSION_NAME + BuildConfig.GIT_COMMIT.takeIf { it.isNotEmpty() }?.let { " ($it)" }.orEmpty()
    SettingsGroup {
        SettingsRow(stringResource(R.string.settings_version, version), stringResource(R.string.settings_version_summary), Icons.Outlined.Info, onClick = {
            bestEffort { context.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, "package:${context.packageName}".toUri())) }
        })
        SettingsRow(stringResource(R.string.settings_source), SOURCE_URL.removePrefix("https://"), Icons.Outlined.Code, onClick = {
            openBrowser(context, SOURCE_URL)
        })
    }
    val legal = config?.legal
    if (legal != null) {
        val entries = listOf(
            Triple(LegalKinds.IMPRINT, legal.imprint, Icons.Outlined.Gavel),
            Triple(LegalKinds.PRIVACY, legal.privacy, Icons.Outlined.PrivacyTip),
            Triple(LegalKinds.TERMS, legal.terms, Icons.AutoMirrored.Outlined.Article),
            Triple(LegalKinds.CONTACT, legal.contact, Icons.Outlined.ContactMail),
        ).filter { (_, item, _) -> item.url.isNotBlank() || item.text.isNotBlank() }
        if (entries.isNotEmpty()) {
            SettingsGroup(stringResource(R.string.settings_legal, config?.instanceName.orEmpty())) {
                entries.forEach { (kind, item, icon) -> LegalRow(kind, item, icon) { if (item.url.isNotBlank()) openBrowser(context, item.url) else nav.open(LegalText(kind)) } }
            }
        }
    }
    UpdateSection()
}

@Composable
private fun LegalRow(kind: String, item: LegalItem, icon: ImageVector, onClick: () -> Unit) {
    SettingsRow(
        stringResource(legalTitle(kind)),
        if (item.url.isNotBlank()) item.url.removePrefix("https://").removePrefix("http://") else null,
        icon,
        onClick = onClick,
    )
}

/** „App-Updates“ unter Hilfe (wie MeshUp): anstehendes Update, „Nach Updates suchen“ und die automatische Prüfung. */
@Composable
private fun UpdateSection() {
    val updater = LocalContainer.current.updater
    val state by updater.state.collectAsStateWithLifecycle()
    val prefs by updater.prefs.collectAsStateWithLifecycle()
    val needsPermission by updater.needsPermission.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    if (updater.enabled) {
        UpdateCard(state, needsPermission, Modifier.padding(horizontal = 12.dp).padding(top = 12.dp))
    }
    SettingsGroup(stringResource(R.string.update_section)) {
        if (updater.enabled) {
            ClickRow(Icons.Outlined.SystemUpdate, stringResource(R.string.update_check), updateStatusText(state, prefs.lastCheck)) { updater.check() }
            SwitchRow(
                Icons.Outlined.Autorenew,
                stringResource(R.string.update_auto),
                stringResource(R.string.update_auto_summary, UpdateRules.hostOf(updater.updateUrl)),
                prefs.autoCheck,
            ) { scope.launch { updater.setAutoCheck(it) } }
            SwitchRow(
                Icons.Outlined.InstallMobile,
                stringResource(R.string.update_auto_install),
                stringResource(R.string.update_auto_install_summary),
                prefs.autoInstall,
            ) { scope.launch { updater.setAutoInstall(it) } }
        } else {
            SettingsNote(stringResource(R.string.update_debug_build), indent = false)
        }
    }
}
