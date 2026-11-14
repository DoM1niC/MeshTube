package eu.threedns.meshtube.ui.settings

import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Block
import androidx.compose.material.icons.outlined.DeleteSweep
import androidx.compose.material.icons.outlined.History
import androidx.compose.material.icons.automirrored.outlined.ManageSearch
import androidx.compose.material.icons.outlined.RestartAlt
import androidx.compose.material.icons.outlined.Shield
import androidx.compose.material.icons.outlined.Visibility
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.ApiException
import eu.threedns.meshtube.ui.components.SettingsGroup
import eu.threedns.meshtube.ui.components.SettingsNote
import eu.threedns.meshtube.ui.nav.BlockedChannels
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.ui.nav.LocalNavigator
import eu.threedns.meshtube.util.Strings
import kotlinx.coroutines.launch

/** Datenschutz: Verlauf, Suchverlauf, Empfehlungen, blockierte Kanäle, sensible Inhalte. */
@Composable
internal fun PrivacyPage(snackbar: SnackbarHostState) {
    val container = LocalContainer.current
    val nav = LocalNavigator.current
    val scope = rememberCoroutineScope()
    val user by container.account.user.collectAsStateWithLifecycle()
    val settings by container.settings.settings.collectAsStateWithLifecycle()
    val recent by container.settings.recentSearches.collectAsStateWithLifecycle()
    var confirmHistory by rememberSaveable { mutableStateOf(false) }
    var confirmInterests by rememberSaveable { mutableStateOf(false) }
    val loggedIn = user != null

    /** Server-Aufruf mit Snackbar für Erfolg bzw. die (übersetzte) Fehlermeldung. */
    fun call(done: Int, block: suspend () -> Unit) {
        scope.launch {
            val message = runCatching { block() }.fold({ Strings.get(done) }, { errorMessage(it) })
            snackbar.showSnackbar(message)
        }
    }

    if (loggedIn) {
        SettingsGroup(stringResource(R.string.settings_history)) {
            ClickRow(Icons.Outlined.History, stringResource(R.string.settings_clear_history), stringResource(R.string.settings_clear_history_summary)) {
                confirmHistory = true
            }
        }
    }
    SettingsGroup(stringResource(R.string.settings_search)) {
        SwitchRow(
            Icons.AutoMirrored.Outlined.ManageSearch,
            stringResource(R.string.settings_search_history),
            stringResource(R.string.settings_search_history_summary),
            settings.searchHistory,
        ) { scope.launch { container.settings.setSearchHistory(it) } }
        ClickRow(
            Icons.Outlined.DeleteSweep,
            stringResource(R.string.settings_clear_searches),
            if (recent.isEmpty()) stringResource(R.string.settings_clear_searches_none) else pluralStringResource(R.plurals.settings_clear_searches_count, recent.size, recent.size),
            enabled = recent.isNotEmpty(),
        ) {
            scope.launch {
                container.settings.clearRecentSearches()
                snackbar.showSnackbar(Strings.get(R.string.settings_clear_searches_done))
            }
        }
    }
    if (loggedIn) {
        SettingsGroup(stringResource(R.string.settings_recommendations), footer = stringResource(R.string.settings_recommendations_hint)) {
            ClickRow(Icons.Outlined.RestartAlt, stringResource(R.string.settings_reset_interests), stringResource(R.string.settings_reset_interests_summary)) {
                confirmInterests = true
            }
            ClickRow(Icons.Outlined.Block, stringResource(R.string.settings_blocked_channels), stringResource(R.string.settings_blocked_channels_summary)) {
                nav.open(BlockedChannels)
            }
        }
    }
    SensitiveSection(snackbar)

    if (confirmHistory) {
        ConfirmDialog(
            title = stringResource(R.string.settings_clear_history),
            text = stringResource(R.string.settings_clear_history_text),
            confirm = stringResource(R.string.settings_clear_history_confirm),
            icon = Icons.Outlined.History,
            onConfirm = { call(R.string.settings_clear_history_done) { container.api.clearHistory() } },
            onDismiss = { confirmHistory = false },
        )
    }
    if (confirmInterests) {
        ConfirmDialog(
            title = stringResource(R.string.settings_reset_interests),
            text = stringResource(R.string.settings_reset_interests_text),
            confirm = stringResource(R.string.settings_reset_interests_confirm),
            icon = Icons.Outlined.RestartAlt,
            onConfirm = { call(R.string.settings_reset_interests_done) { container.api.resetInterests() } },
            onDismiss = { confirmInterests = false },
        )
    }
}

/** Fehlertext außerhalb von Compose (Snackbar aus einer Coroutine). */
internal fun errorMessage(e: Throwable): String = when {
    e is ApiException && e.isNetwork -> Strings.get(R.string.common_error_network_text)
    e is ApiException && e.status == 404 && e.code.startsWith("HTTP_") -> Strings.get(R.string.settings_unsupported)
    else -> e.message ?: Strings.get(R.string.common_error_unknown)
}

/** Name einer Richtlinie für sensible Inhalte. */
@Composable
private fun policyLabel(policy: String): String = stringResource(
    when (policy) {
        "hide" -> R.string.settings_policy_hide
        "blur" -> R.string.settings_policy_blur
        "show" -> R.string.settings_policy_show
        else -> R.string.settings_policy_warn
    },
)

private val POLICIES = listOf("hide", "blur", "warn", "show")

/**
 * Sensible Inhalte (wie Einstellungen → Privatsphäre im Web): eine Richtlinie für alles, dazu optional je Art (Gewalt,
 * sexuell eindeutig). „Standard“ folgt der Ebene darüber – je Art der eigenen Gesamtwahl, sonst der Instanz.
 */
@Composable
private fun SensitiveSection(snackbar: SnackbarHostState) {
    val container = LocalContainer.current
    val scope = rememberCoroutineScope()
    val user by container.account.user.collectAsStateWithLifecycle()
    val config by container.account.config.collectAsStateWithLifecycle()
    var editing by rememberSaveable { mutableStateOf<String?>(null) }
    // Bewusst nicht gespeichert: Verlässt man die Seite während des Speicherns, bräche der Aufruf ab und ein
    // gemerktes „true“ sperrte die Zeilen nach der Rückkehr dauerhaft.
    var saving by remember { mutableStateOf(false) }
    val instanceDefault = config?.sensitiveDefaultPolicy ?: "warn"
    val prefs = user?.sensitivePrefs
    val overall = prefs?.default ?: instanceDefault

    SettingsGroup(stringResource(R.string.settings_sensitive), footer = stringResource(R.string.settings_sensitive_hint)) {
        if (user == null) {
            SettingsNote(stringResource(R.string.settings_sensitive_guest, policyLabel(instanceDefault)), indent = false)
            return@SettingsGroup
        }
        ClickRow(
            Icons.Outlined.Visibility,
            stringResource(R.string.settings_sensitive_default),
            prefs?.default?.let { policyLabel(it) } ?: stringResource(R.string.settings_policy_instance, policyLabel(instanceDefault)),
            enabled = !saving,
        ) { editing = SensitiveField.DEFAULT }
        ClickRow(
            Icons.Outlined.Shield,
            stringResource(R.string.settings_sensitive_violent),
            prefs?.violent?.let { policyLabel(it) } ?: stringResource(R.string.settings_policy_inherit, policyLabel(overall)),
            enabled = !saving,
        ) { editing = SensitiveField.VIOLENT }
        ClickRow(
            Icons.Outlined.Shield,
            stringResource(R.string.settings_sensitive_sexual),
            prefs?.sexual?.let { policyLabel(it) } ?: stringResource(R.string.settings_policy_inherit, policyLabel(overall)),
            enabled = !saving,
        ) { editing = SensitiveField.SEXUAL }
    }

    val field = editing ?: return
    val current = when (field) {
        SensitiveField.VIOLENT -> prefs?.violent
        SensitiveField.SEXUAL -> prefs?.sexual
        else -> prefs?.default
    }
    val inherit = if (field == SensitiveField.DEFAULT) {
        stringResource(R.string.settings_policy_instance, policyLabel(instanceDefault))
    } else {
        stringResource(R.string.settings_policy_inherit, policyLabel(overall))
    }
    val options: List<Pair<String?, String>> = listOf<Pair<String?, String>>(null to inherit) + POLICIES.map { it to policyLabel(it) }
    ChoiceDialog(
        title = stringResource(
            when (field) {
                SensitiveField.VIOLENT -> R.string.settings_sensitive_violent
                SensitiveField.SEXUAL -> R.string.settings_sensitive_sexual
                else -> R.string.settings_sensitive_default
            },
        ),
        options = options,
        selected = current,
        onSelect = { value ->
            if (value == current) return@ChoiceDialog
            saving = true
            scope.launch {
                runCatching { container.api.setSensitivePolicy(field, value) }
                    .onSuccess { container.account.refresh() }
                    .onFailure { snackbar.showSnackbar(errorMessage(it)) }
                saving = false
            }
        },
        onDismiss = { editing = null },
    )
}
