package eu.threedns.meshtube.ui.studio.live

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import eu.threedns.meshtube.R
import eu.threedns.meshtube.ui.home.ListScaffold
import eu.threedns.meshtube.ui.nav.StudioLive

// PLATZHALTER des Live-Gerüsts (Agent „Live-Dashboard“): Signatur bleibt, Inhalt wird ersetzt.

/** Live-Dashboard eines Kanals. */
@Composable
fun StudioLiveScreen(route: StudioLive) {
    ListScaffold(title = stringResource(R.string.studio_live)) { padding ->
        Box(Modifier.padding(padding).fillMaxSize(), contentAlignment = Alignment.Center) { Text(stringResource(R.string.studio_live)) }
    }
}
