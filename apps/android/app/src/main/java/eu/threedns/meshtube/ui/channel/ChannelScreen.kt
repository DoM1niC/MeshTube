package eu.threedns.meshtube.ui.channel

import androidx.compose.runtime.Composable
import eu.threedns.meshtube.ui.components.PlaceholderScreen
import eu.threedns.meshtube.ui.nav.Channel
import eu.threedns.meshtube.ui.nav.RemoteChannel

// PLATZHALTER des Grundgerüsts – wird durch die vollständige Fassung ersetzt.

@Composable
fun ChannelScreen(route: Channel) = PlaceholderScreen("@${route.handle}")

@Composable
fun RemoteChannelScreen(route: RemoteChannel) = PlaceholderScreen(route.id)
