package eu.threedns.meshtube.ui.home

import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import eu.threedns.meshtube.ui.components.PlaceholderTab

// PLATZHALTER des Grundgerüsts – wird durch die vollständige Fassung ersetzt.

/** Reiter „Start“: Feed (Für dich / Neueste / Abos / Weiterschauen, Kategorien-Chips), Shorts-Reihe, Jetzt live. */
/** [header] = erster Eintrag der Liste (Update-Hinweis), scrollt mit. */
@Composable
fun HomeFeed(contentPadding: PaddingValues, header: @Composable () -> Unit = {}) {
    PlaceholderTab("Start", Modifier.padding(contentPadding))
}
