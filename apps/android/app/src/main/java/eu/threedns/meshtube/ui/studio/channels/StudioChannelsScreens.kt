package eu.threedns.meshtube.ui.studio.channels

import androidx.compose.runtime.Composable
import eu.threedns.meshtube.ui.nav.StudioChannel
import eu.threedns.meshtube.ui.nav.StudioSubscribers

/*
 * Einstiege des Studio-Bereichs „Kanäle“ (feste Signaturen, MainActivity trägt sie als Nav-Ziele ein). Die Bildschirme
 * selbst stehen in eigenen Dateien dieses Pakets.
 */

/** Eigene Kanäle, „Neuer Kanal“ und Kanal-Import. */
@Composable
fun StudioChannelsScreen() = ChannelListScreen()

/** Kanal bearbeiten bzw. mit `channelId = null` neu anlegen. */
@Composable
fun StudioChannelScreen(route: StudioChannel) = ChannelEditScreen(route.channelId)

/** Abonnenten (lokal + föderiert), optional auf einen Kanal vorgefiltert. */
@Composable
fun StudioSubscribersScreen(route: StudioSubscribers) = SubscribersScreen(route.channelId)

/** Einladungen zur Zusammenarbeit und Mit-Streamer. */
@Composable
fun StudioCollabsScreen() = CollabsScreen()
