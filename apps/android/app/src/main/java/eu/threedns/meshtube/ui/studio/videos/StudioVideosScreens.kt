package eu.threedns.meshtube.ui.studio.videos

import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource
import eu.threedns.meshtube.R
import eu.threedns.meshtube.ui.nav.StudioVideo
import eu.threedns.meshtube.ui.studio.StudioPlaceholder

// PLATZHALTER des Studio-Gerüsts (Agent „Videos“): Signaturen bleiben, Inhalt wird ersetzt.

/** Studio-Start: eigene Videos + Wege zu den übrigen Bereichen. */
@Composable
fun StudioHomeScreen() = StudioPlaceholder(stringResource(R.string.studio_title))

/** Ein Video bearbeiten. */
@Composable
fun StudioVideoScreen(route: StudioVideo) = StudioPlaceholder(stringResource(R.string.studio_videos))
