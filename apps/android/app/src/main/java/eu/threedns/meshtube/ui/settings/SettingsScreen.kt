package eu.threedns.meshtube.ui.settings

import androidx.compose.runtime.Composable
import eu.threedns.meshtube.ui.components.PlaceholderScreen
import eu.threedns.meshtube.ui.nav.ConnectDevice
import eu.threedns.meshtube.ui.nav.LegalText

// PLATZHALTER des Grundgerüsts – wird durch die vollständige Fassung ersetzt.

@Composable
fun SettingsScreen() = PlaceholderScreen("Einstellungen")

@Composable
fun SettingsPageScreen(page: String) = PlaceholderScreen(page)

@Composable
fun EditProfileScreen() = PlaceholderScreen("Profil")

@Composable
fun ChangePasswordScreen() = PlaceholderScreen("Passwort")

@Composable
fun ConnectDeviceScreen(route: ConnectDevice) = PlaceholderScreen("Gerät verbinden")

@Composable
fun BlockedChannelsScreen() = PlaceholderScreen("Blockierte Kanäle")

@Composable
fun LegalTextScreen(route: LegalText) = PlaceholderScreen(route.kind)
