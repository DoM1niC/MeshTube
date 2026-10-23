package eu.threedns.meshtube.ui.shorts

import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import eu.threedns.meshtube.ui.components.PlaceholderScreen
import eu.threedns.meshtube.ui.components.PlaceholderTab
import eu.threedns.meshtube.ui.nav.Shorts

// PLATZHALTER des Grundgerüsts – wird durch die vollständige Fassung ersetzt.

/** Reiter „Shorts“ (Swipe-Feed). [active] = Reiter ist sichtbar (sonst pausieren). */
@Composable
fun ShortsTab(contentPadding: PaddingValues, active: Boolean) {
    PlaceholderTab("Shorts", Modifier.padding(contentPadding))
}

/** Shorts-Swipe als eigener Bildschirm (aus Karten, Kanal, Benachrichtigung). */
@Composable
fun ShortsScreen(route: Shorts) = PlaceholderScreen("Shorts")
