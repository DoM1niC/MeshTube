package eu.threedns.meshtube.ui.studio.channels

import androidx.compose.runtime.Composable
import androidx.compose.ui.res.stringResource
import eu.threedns.meshtube.R
import eu.threedns.meshtube.ui.nav.StudioChannel
import eu.threedns.meshtube.ui.nav.StudioSubscribers
import eu.threedns.meshtube.ui.studio.StudioPlaceholder

// PLATZHALTER des Studio-Gerüsts (Agent „Kanäle“): Signaturen bleiben, Inhalt wird ersetzt.

@Composable
fun StudioChannelsScreen() = StudioPlaceholder(stringResource(R.string.studio_channels))

@Composable
fun StudioChannelScreen(route: StudioChannel) = StudioPlaceholder(stringResource(R.string.studio_channels))

@Composable
fun StudioSubscribersScreen(route: StudioSubscribers) = StudioPlaceholder(stringResource(R.string.studio_subscribers))

@Composable
fun StudioCollabsScreen() = StudioPlaceholder(stringResource(R.string.studio_collabs))
