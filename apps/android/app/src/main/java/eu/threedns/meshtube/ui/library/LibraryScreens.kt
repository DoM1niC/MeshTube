package eu.threedns.meshtube.ui.library

import androidx.compose.runtime.Composable
import eu.threedns.meshtube.ui.components.PlaceholderScreen
import eu.threedns.meshtube.ui.nav.PlaylistScreen

// PLATZHALTER des Grundgerüsts – wird durch die vollständige Fassung ersetzt.

@Composable
fun HistoryScreen() = PlaceholderScreen("Verlauf")

@Composable
fun WatchLaterScreen() = PlaceholderScreen("Später ansehen")

@Composable
fun PlaylistsScreen() = PlaceholderScreen("Playlists")

@Composable
fun PlaylistDetailScreen(route: PlaylistScreen) = PlaceholderScreen("Playlist ${route.id}")

@Composable
fun SubscriptionsListScreen() = eu.threedns.meshtube.ui.subscriptions.SubscriptionsManageScreen()
