package eu.threedns.meshtube.ui.settings

import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Article
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.LegalItem
import eu.threedns.meshtube.ui.components.EmptyBox
import eu.threedns.meshtube.ui.components.RichText
import eu.threedns.meshtube.ui.nav.LegalText
import eu.threedns.meshtube.ui.nav.LocalContainer

/** Impressum, Datenschutz, Nutzungsbedingungen, Kontakt – als Text der Instanz (Markdown wie im Web). */
@Composable
fun LegalTextScreen(route: LegalText) {
    val container = LocalContainer.current
    val config by container.account.config.collectAsStateWithLifecycle()
    val legal = config?.legal
    val item: LegalItem? = when (route.kind) {
        LegalKinds.IMPRINT -> legal?.imprint
        LegalKinds.PRIVACY -> legal?.privacy
        LegalKinds.TERMS -> legal?.terms
        LegalKinds.CONTACT -> legal?.contact
        else -> null
    }
    val title = stringResource(legalTitle(route.kind))
    SettingsScaffold(title) {
        val text = item?.text.orEmpty()
        if (text.isBlank()) {
            EmptyBox(stringResource(R.string.settings_legal_empty), icon = Icons.AutoMirrored.Outlined.Article)
        } else {
            RichText(
                text,
                modifier = Modifier.padding(horizontal = 20.dp, vertical = 16.dp),
                style = MaterialTheme.typography.bodyLarge,
                markdown = true,
            )
        }
    }
}
