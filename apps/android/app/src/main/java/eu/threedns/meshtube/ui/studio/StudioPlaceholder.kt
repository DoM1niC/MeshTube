package eu.threedns.meshtube.ui.studio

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

// PLATZHALTER des Studio-Gerüsts: wird entfernt, sobald alle Bereiche gebaut sind.
@Composable
internal fun StudioPlaceholder(title: String) {
    ListScaffold(title = title) { padding ->
        Box(Modifier.padding(padding).fillMaxSize(), contentAlignment = Alignment.Center) {
            Text(stringResource(R.string.studio_title))
        }
    }
}
