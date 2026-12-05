package eu.threedns.meshtube

import android.content.Context
import eu.threedns.meshtube.data.NetworkMonitor
import eu.threedns.meshtube.data.MyChannels
import eu.threedns.meshtube.data.NotificationBadge
import eu.threedns.meshtube.data.account.AccountManager
import eu.threedns.meshtube.data.api.ApiClient
import eu.threedns.meshtube.data.api.MeshTubeApi
import eu.threedns.meshtube.data.api.OfflineCacheInterceptor
import eu.threedns.meshtube.data.api.createHttpClient
import eu.threedns.meshtube.data.session.SessionStore
import eu.threedns.meshtube.data.settings.SettingsRepository
import eu.threedns.meshtube.cast.CastManager
import eu.threedns.meshtube.offline.OfflineVideos
import eu.threedns.meshtube.party.PartyManager
import eu.threedns.meshtube.player.PlayerManager
import eu.threedns.meshtube.push.PushManager
import eu.threedns.meshtube.update.AppUpdater
import eu.threedns.meshtube.upload.UploadManager
import eu.threedns.meshtube.util.TvSupport
import eu.threedns.meshtube.util.bestEffort
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.Cache
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import java.io.File

/**
 * Alles, was die App einmal braucht, an einer Stelle (wie bei MeshUp): Einstellungen, Sitzung, HTTP/API, Konto,
 * Player, Push, Uploads, Update. Lebt so lange wie der Prozess; Bildschirme holen es über LocalContainer.
 */
class AppContainer(val context: Context) {
    /** Für Arbeit, die einen Bildschirm überlebt (Haupt-Thread, Fehler eines Kindes reißen die anderen nicht mit). */
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    val settings: SettingsRepository = SettingsRepository(context, scope)
    val session: SessionStore = SessionStore(context, scope)

    /** Netzstand (online, getaktet) und Wechsel des Standardnetzes – siehe [NetworkMonitor]. */
    val network: NetworkMonitor = NetworkMonitor(context)

    /** Ein Client für API, Bilder und Wiedergabe; der Bearer geht nur an die Instanz bzw. ihre Medien-Domain. */
    val http: OkHttpClient = createHttpClient(session) { account.config.value?.mediaBaseUrl?.takeIf { it.isNotEmpty() }?.toHttpUrlOrNull() }

    /**
     * Zwischenspeicher NUR für API-Antworten (offline lesbar, siehe [OfflineCacheInterceptor]). Bilder (Coil) und Videos
     * (PlayerManager) haben eigene – über den gemeinsamen Client landeten sonst auch jedes Vorschaubild und jedes
     * Video-Segment hier und verdrängten die API-Antworten. Teilt sich Verbindungen und Threads mit [http].
     */
    val apiCache: Cache = Cache(File(context.cacheDir, API_CACHE_DIR), API_CACHE_BYTES)
    private val apiHttp: OkHttpClient = http.newBuilder().cache(apiCache).addInterceptor(OfflineCacheInterceptor(network)).build()
    val apiClient: ApiClient = ApiClient(session, apiHttp)
    val api: MeshTubeApi = MeshTubeApi(apiClient)
    val account: AccountManager = AccountManager(context, session, api, scope)
    val player: PlayerManager = PlayerManager(context, http, settings, api, network, scope)

    /** Watch Party: übersteht den Wechsel zwischen Seiten wie der Player, den sie abgleicht. */
    val party: PartyManager = PartyManager(context, http, apiClient, api, account, player, scope, network)
    val updater: AppUpdater = AppUpdater(context, scope)
    val push: PushManager = PushManager(context, api, account, settings, scope)
    val uploads: UploadManager = UploadManager(context, api, scope)
    val notificationBadge: NotificationBadge = NotificationBadge(api, account, scope)

    /** Kanäle, die das Konto bearbeiten darf – ein Stand für die ganze App (siehe [MyChannels]). */
    val myChannels: MyChannels = MyChannels(api, account, scope)

    /** Fernseher (Android TV, Google TV): Bedienung per Steuerkreuz, Anmeldung zuerst per Zahlencode. */
    val isTv: Boolean = TvSupport.isTelevision(context)

    /** „Auf dem Fernseher abspielen“ – die App als Fernbedienung (nicht auf dem Fernseher selbst). */
    val cast: CastManager = CastManager(context, http, apiClient, api, account, player, scope, network, enabled = !isTv)

    /** Offline-Videos (gespeicherte HLS-Stufe, auch ohne Netz abspielbar); der Player liest zuerst dort. */
    val offline: OfflineVideos = OfflineVideos(context, http, apiClient, session, account, settings, scope)

    init {
        // Automatisches Update erst, wenn nichts läuft: kein Abbruch mitten im Video oder Upload.
        updater.installBlocked = { player.isPlaying.value || uploads.busy }
        player.offline = offline
        offline.start()
        // Neues Standardnetz: Die ruhenden Verbindungen gehören zum alten und sind tot – verwerfen, statt die nächsten
        // Anfragen erst in eine Zeitüberschreitung laufen zu lassen.
        scope.launch { network.changes.collect { http.connectionPool.evictAll() } }
        // Anderes Konto oder andere Instanz: Gespeicherte API-Antworten gehören dem vorigen – weg damit.
        scope.launch {
            combine(session.session.map { it.instanceUrl }, account.user.map { it?.id }) { instance, user -> instance to user }
                .distinctUntilChanged()
                .drop(1)
                .collect { withContext(Dispatchers.IO) { bestEffort { apiCache.evictAll() } } }
        }
    }

    companion object {
        /** Verzeichnis des API-Zwischenspeichers in cacheDir (Einstellungen → Speicher fasst ihn nicht als Ordner an). */
        const val API_CACHE_DIR = "api"
        private const val API_CACHE_BYTES = 20L * 1024 * 1024
    }
}
