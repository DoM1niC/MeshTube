package eu.threedns.meshtube.ui.studio.videos

import androidx.compose.runtime.Composable
import eu.threedns.meshtube.ui.nav.StudioVideo

/*
 * Einstiege des Studio-Bereichs „Videos“ (feste Signaturen – MainActivity trägt sie als Nav-Ziele ein).
 */

/** Studio-Start: eigene Videos + Wege zu den übrigen Bereichen. */
@Composable
fun StudioHomeScreen() = StudioHomeContent()

/** Ein Video bearbeiten. */
@Composable
fun StudioVideoScreen(route: StudioVideo) = StudioVideoEditor(route.videoId)
