package eu.threedns.meshtube

import android.content.Context
import eu.threedns.meshtube.data.NotificationBadge
import eu.threedns.meshtube.data.account.AccountManager
import eu.threedns.meshtube.data.api.ApiClient
import eu.threedns.meshtube.data.api.MeshTubeApi
import eu.threedns.meshtube.data.api.createHttpClient
import eu.threedns.meshtube.data.session.SessionStore
import eu.threedns.meshtube.data.settings.SettingsRepository
import eu.threedns.meshtube.player.PlayerManager
import eu.threedns.meshtube.push.PushManager
import eu.threedns.meshtube.update.AppUpdater
import eu.threedns.meshtube.upload.UploadManager
import eu.threedns.meshtube.util.TvSupport
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient

/**
 * Alles, was die App einmal braucht, an einer Stelle (wie bei MeshUp): Einstellungen, Sitzung, HTTP/API, Konto,
 * Player, Push, Uploads, Update. Lebt so lange wie der Prozess; Bildschirme holen es über LocalContainer.
 */
class AppContainer(val context: Context) {
    /** Für Arbeit, die einen Bildschirm überlebt (Haupt-Thread, Fehler eines Kindes reißen die anderen nicht mit). */
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    val settings: SettingsRepository = SettingsRepository(context, scope)
    val session: SessionStore = SessionStore(context, scope)

    /** Ein Client für API, Bilder und Wiedergabe; der Bearer geht nur an die Instanz bzw. ihre Medien-Domain. */
    val http: OkHttpClient = createHttpClient(session) { account.config.value?.mediaBaseUrl?.takeIf { it.isNotEmpty() }?.toHttpUrlOrNull()?.host }
    val apiClient: ApiClient = ApiClient(session, http)
    val api: MeshTubeApi = MeshTubeApi(apiClient)
    val account: AccountManager = AccountManager(context, session, api, scope)
    val player: PlayerManager = PlayerManager(context, http, settings, api, scope)
    val updater: AppUpdater = AppUpdater(context, scope)
    val push: PushManager = PushManager(context, api, account, settings, scope)
    val uploads: UploadManager = UploadManager(context, api, scope)
    val notificationBadge: NotificationBadge = NotificationBadge(api, account, scope)

    /** Fernseher (Android TV, Google TV): Bedienung per Steuerkreuz, Anmeldung zuerst per Zahlencode. */
    val isTv: Boolean = TvSupport.isTelevision(context)

    init {
        // Automatisches Update erst, wenn nichts läuft: kein Abbruch mitten im Video oder Upload.
        updater.installBlocked = { player.isPlaying.value || uploads.busy }
    }
}
