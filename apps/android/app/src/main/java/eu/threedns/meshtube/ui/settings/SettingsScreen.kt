package eu.threedns.meshtube.ui.settings

import android.app.LocaleManager
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.outlined.HelpOutline
import androidx.compose.material.icons.outlined.DataUsage
import androidx.compose.material.icons.outlined.Language
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.Notifications
import androidx.compose.material.icons.outlined.Palette
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material.icons.outlined.PlayCircle
import androidx.compose.material.icons.outlined.Tune
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import eu.threedns.meshtube.R
import eu.threedns.meshtube.ui.components.ChannelAvatar
import eu.threedns.meshtube.ui.components.SettingsCategory
import eu.threedns.meshtube.ui.components.SettingsGroup
import eu.threedns.meshtube.ui.components.SettingsRow
import eu.threedns.meshtube.ui.components.SettingsSwitch
import eu.threedns.meshtube.ui.nav.EditProfile
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.ui.nav.Login
import eu.threedns.meshtube.ui.nav.SettingsPage
import eu.threedns.meshtube.ui.theme.MeshTubeTheme
import eu.threedns.meshtube.util.bestEffort
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

/** Unterseiten der Einstellungen (Route [SettingsPage]). */
object SettingsPages {
    const val ACCOUNT = "konto"
    const val PRIVACY = "datenschutz"
    const val PLAYBACK = "wiedergabe"
    const val APPEARANCE = "darstellung"
    const val NOTIFICATIONS = "benachrichtigungen"
    const val STORAGE = "speicher"
    const val ADVANCED = "erweitert"
    const val HELP = "hilfe"
}

/** Einstellungen wie bei MeshUp: Profil oben, darunter Kategorien mit Symbol auf farbiger Scheibe und Kurzbeschreibung. */
@Composable
fun SettingsScreen() {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val user by container.account.user.collectAsStateWithLifecycle()
    val loggedIn = user != null

    SettingsScaffold(stringResource(R.string.settings_title)) {
        ProfileCard()
        SettingsGroup {
            CategoryRow(
                Icons.Outlined.Person,
                stringResource(R.string.settings_account),
                stringResource(if (loggedIn) R.string.settings_account_summary else R.string.settings_account_summary_guest),
                Hue.YELLOW,
            ) { nav.open(SettingsPage(SettingsPages.ACCOUNT)) }
            CategoryRow(Icons.Outlined.Lock, stringResource(R.string.settings_privacy), stringResource(R.string.settings_privacy_summary), Hue.GREEN) {
                nav.open(SettingsPage(SettingsPages.PRIVACY))
            }
        }
        SettingsGroup {
            CategoryRow(Icons.Outlined.PlayCircle, stringResource(R.string.settings_playback), stringResource(R.string.settings_playback_summary), Hue.RED) {
                nav.open(SettingsPage(SettingsPages.PLAYBACK))
            }
            CategoryRow(Icons.Outlined.Palette, stringResource(R.string.settings_appearance), stringResource(R.string.settings_appearance_summary), Hue.PURPLE) {
                nav.open(SettingsPage(SettingsPages.APPEARANCE))
            }
            CategoryRow(
                Icons.Outlined.Notifications,
                stringResource(R.string.settings_notifications),
                stringResource(R.string.settings_notifications_summary),
                Hue.ORANGE,
            ) { nav.open(SettingsPage(SettingsPages.NOTIFICATIONS)) }
        }
        SettingsGroup {
            LanguageRow()
            CategoryRow(Icons.Outlined.DataUsage, stringResource(R.string.settings_storage), stringResource(R.string.settings_storage_summary), Hue.TEAL) {
                nav.open(SettingsPage(SettingsPages.STORAGE))
            }
            if (loggedIn) {
                CategoryRow(Icons.Outlined.Tune, stringResource(R.string.settings_advanced), stringResource(R.string.settings_advanced_summary), Hue.BLUE) {
                    nav.open(SettingsPage(SettingsPages.ADVANCED))
                }
            }
            CategoryRow(Icons.AutoMirrored.Outlined.HelpOutline, stringResource(R.string.settings_help), stringResource(R.string.settings_help_summary), Hue.PINK) {
                nav.open(SettingsPage(SettingsPages.HELP))
            }
        }
        Spacer(Modifier.height(24.dp))
    }
}

/** Eine Unterseite der Einstellungen. */
@Composable
fun SettingsPageScreen(page: String) {
    val snackbar = remember { SnackbarHostState() }
    val title = stringResource(
        when (page) {
            SettingsPages.ACCOUNT -> R.string.settings_account
            SettingsPages.PRIVACY -> R.string.settings_privacy
            SettingsPages.PLAYBACK -> R.string.settings_playback
            SettingsPages.APPEARANCE -> R.string.settings_appearance
            SettingsPages.NOTIFICATIONS -> R.string.settings_notifications
            SettingsPages.STORAGE -> R.string.settings_storage
            SettingsPages.ADVANCED -> R.string.settings_advanced
            else -> R.string.settings_help
        },
    )
    SettingsScaffold(title, snackbar) {
        when (page) {
            SettingsPages.ACCOUNT -> AccountPage()
            SettingsPages.PRIVACY -> PrivacyPage(snackbar)
            SettingsPages.PLAYBACK -> PlaybackPage()
            SettingsPages.APPEARANCE -> AppearancePage()
            SettingsPages.NOTIFICATIONS -> NotificationsPage(snackbar)
            SettingsPages.STORAGE -> StoragePage(snackbar)
            SettingsPages.ADVANCED -> AdvancedPage()
            else -> HelpPage()
        }
        Spacer(Modifier.height(24.dp))
    }
}

/** Gerüst der Einstellungsseiten: Titelleiste mit Zurück, scrollbare Spalte (auf breiten Schirmen mittig begrenzt). */
@Composable
internal fun SettingsScaffold(
    title: String,
    snackbar: SnackbarHostState? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    val nav = LocalNavigator.current
    Scaffold(
        topBar = {
            TopAppBar(
                navigationIcon = { IconButton(onClick = nav::back) { Icon(Icons.AutoMirrored.Filled.ArrowBack, stringResource(R.string.common_back)) } },
                title = { Text(title) },
            )
        },
        snackbarHost = { if (snackbar != null) SnackbarHost(snackbar) },
    ) { padding ->
        Box(
            Modifier
                .padding(padding)
                .fillMaxSize()
                .verticalScroll(rememberScrollState()),
            contentAlignment = Alignment.TopCenter,
        ) {
            Column(Modifier.widthIn(max = 720.dp).fillMaxWidth(), content = content)
        }
    }
}

/** Profil als Karte oben: Bild, Name, @Benutzername bzw. E-Mail und Instanz; als Gast die Einladung zum Anmelden. */
@Composable
private fun ProfileCard() {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val user by container.account.user.collectAsStateWithLifecycle()
    val config by container.account.config.collectAsStateWithLifecycle()
    val host = container.apiClient.instanceUrl?.toHttpUrlOrNull()?.host.orEmpty()
    val u = user
    Row(
        Modifier
            .padding(horizontal = 16.dp, vertical = 8.dp)
            .fillMaxWidth()
            .clip(RoundedCornerShape(24.dp))
            .background(MaterialTheme.colorScheme.surfaceContainerHigh)
            .clickable { if (u != null) nav.open(EditProfile) else nav.open(Login()) }
            .padding(16.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (u != null) {
            ChannelAvatar(u.avatarUrl, u.displayName, 64.dp)
        } else {
            Box(
                Modifier.size(64.dp).clip(CircleShape).background(MaterialTheme.colorScheme.secondaryContainer),
                contentAlignment = Alignment.Center,
            ) { Icon(Icons.Outlined.Person, null, Modifier.size(32.dp), tint = MaterialTheme.colorScheme.onSecondaryContainer) }
        }
        Spacer(Modifier.width(16.dp))
        Column(Modifier.weight(1f)) {
            Text(
                u?.displayName ?: stringResource(R.string.settings_guest_title),
                fontSize = 21.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                when {
                    u == null -> stringResource(R.string.settings_guest_text)
                    !u.username.isNullOrBlank() -> "@${u.username}"
                    else -> u.email
                },
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                listOfNotNull(config?.instanceName, host.takeIf { it.isNotEmpty() }).distinct().joinToString(" · "),
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.primary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/**
 * Farbe der Scheibe hinter dem Symbol einer Kategorie: ein Farbton, Helligkeit je Design (hell: zarte Fläche, kräftiges
 * Symbol; dunkel umgekehrt). Aus dem Farbton gerechnet statt fester Werte – so passt es zu beiden Designs.
 */
internal enum class Hue(val degrees: Float) { ORANGE(28f), BLUE(212f), GREEN(140f), PURPLE(275f), TEAL(178f), PINK(330f), RED(356f), YELLOW(46f) }

@Composable
private fun Hue.colors(): Pair<Color, Color> =
    if (MeshTubeTheme.isDark) {
        Color.hsl(degrees, 0.42f, 0.24f) to Color.hsl(degrees, 0.85f, 0.80f)
    } else {
        Color.hsl(degrees, 0.75f, 0.90f) to Color.hsl(degrees, 0.65f, 0.33f)
    }

@Composable
internal fun CategoryRow(icon: ImageVector, title: String, subtitle: String, hue: Hue, onClick: () -> Unit) =
    SettingsCategory(icon, title, subtitle, hue.colors(), onClick)

/**
 * App-Sprache wie bei MeshUp: zeigt die Sprache, in der die App gerade läuft. Gewählt wird sie ab Android 13 in den
 * System-Einstellungen der App (`locales_config.xml`), davor gilt die Sprache des Geräts. Den Wechsel meldet der
 * PushManager dem Server (Sprache für Push und Mails).
 */
@Composable
private fun LanguageRow() {
    val context = LocalContext.current
    val name = stringResource(R.string.settings_language_name)
    val followsDevice = remember {
        Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
            context.getSystemService(LocaleManager::class.java).applicationLocales.isEmpty
    }
    CategoryRow(
        Icons.Outlined.Language,
        stringResource(R.string.settings_language),
        if (followsDevice) stringResource(R.string.settings_language_device, name) else name,
        Hue.GREEN,
    ) {
        val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            Intent(Settings.ACTION_APP_LOCALE_SETTINGS, Uri.fromParts("package", context.packageName, null))
        } else {
            Intent(Settings.ACTION_LOCALE_SETTINGS)
        }
        runCatching { context.startActivity(intent) }
            .onFailure { bestEffort { context.startActivity(Intent(Settings.ACTION_LOCALE_SETTINGS)) } }
    }
}

// ---------------------------------------------------------------- Bausteine der Unterseiten

@Composable
internal fun SwitchRow(icon: ImageVector, title: String, subtitle: String?, checked: Boolean, enabled: Boolean = true, onChange: (Boolean) -> Unit) =
    SettingsSwitch(title, subtitle, checked, icon = icon, enabled = enabled, onChange = onChange)

@Composable
internal fun ClickRow(icon: ImageVector, title: String, subtitle: String?, enabled: Boolean = true, titleColor: Color = Color.Unspecified, onClick: () -> Unit) =
    SettingsRow(title, subtitle, icon, enabled = enabled, titleColor = titleColor, iconTint = if (titleColor != Color.Unspecified) titleColor else MaterialTheme.colorScheme.onSurfaceVariant, onClick = onClick)

/** Auswahl mit Radioknöpfen; [selected] ist vorgewählt, ein Tipp wählt und schließt. [footer]: Hinweis unter der Liste. */
@Composable
internal fun <T> ChoiceDialog(
    title: String,
    options: List<Pair<T, String>>,
    selected: T,
    onSelect: (T) -> Unit,
    onDismiss: () -> Unit,
    footer: String? = null,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(title) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                options.forEach { (value, label) ->
                    Row(
                        Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(12.dp))
                            .clickable {
                                onSelect(value)
                                onDismiss()
                            }
                            .padding(vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        RadioButton(selected = value == selected, onClick = null)
                        Spacer(Modifier.width(12.dp))
                        Text(label)
                    }
                }
                if (footer != null) {
                    Text(
                        footer,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(top = 12.dp),
                    )
                }
            }
        },
        confirmButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.common_close)) } },
    )
}

/** Rückfrage vor einer Aktion, die sich nicht rückgängig machen lässt. */
@Composable
internal fun ConfirmDialog(
    title: String,
    text: String,
    confirm: String,
    onConfirm: () -> Unit,
    onDismiss: () -> Unit,
    destructive: Boolean = true,
    icon: ImageVector? = null,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        icon = icon?.let { { Icon(it, null) } },
        title = { Text(title) },
        text = { Text(text) },
        confirmButton = {
            TextButton(onClick = {
                onDismiss()
                onConfirm()
            }) { Text(confirm, color = if (destructive) MaterialTheme.colorScheme.error else Color.Unspecified) }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.common_cancel)) } },
    )
}
