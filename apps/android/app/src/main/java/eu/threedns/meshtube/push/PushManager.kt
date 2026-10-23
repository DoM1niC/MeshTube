package eu.threedns.meshtube.push

import android.content.Context
import eu.threedns.meshtube.data.account.AccountManager
import eu.threedns.meshtube.data.api.MeshTubeApi
import eu.threedns.meshtube.data.settings.SettingsRepository
import kotlinx.coroutines.CoroutineScope

/**
 * Push vom Server (UnifiedPush bevorzugt, FCM als Ausweg). PLATZHALTER des Grundgerüsts – die vollständige Fassung
 * (Registrierung beim Verteiler, Anmeldung beim Server nach jedem Login, Abmelden vor dem Logout, Zustand für die
 * Einstellungen) folgt.
 */
class PushManager(
    private val context: Context,
    private val api: MeshTubeApi,
    private val account: AccountManager,
    private val settings: SettingsRepository,
    private val scope: CoroutineScope,
) {
    /** Beim Start der App (MeshTubeApp.onCreate). */
    fun start() {}
}
