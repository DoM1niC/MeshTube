package eu.threedns.meshtube.ui.live.broadcast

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
import eu.threedns.meshtube.ui.nav.LiveBroadcast

// PLATZHALTER des Live-Gerüsts (Agent „WebRTC“): Signatur bleibt, Inhalt wird ersetzt.

/** Vom Handy live senden (Kamera + Mikrofon, WHIP). */
@Composable
fun LiveBroadcastScreen(route: LiveBroadcast) {
    ListScaffold(title = stringResource(R.string.studio_live)) { padding ->
        Box(Modifier.padding(padding).fillMaxSize(), contentAlignment = Alignment.Center) { Text(route.channelId) }
    }
}
