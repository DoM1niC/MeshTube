package eu.threedns.meshtube.ui.nav

import androidx.compose.runtime.staticCompositionLocalOf
import androidx.navigation3.runtime.NavBackStack
import androidx.navigation3.runtime.NavKey
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.data.api.PublicVideo
import kotlinx.serialization.Serializable

/*
 * Alle Ziele der App (Navigation 3). Jeder Eintrag ist serialisierbar, damit der Stapel einen Prozess-Neustart übersteht.
 */

/** Instanz wählen (erster Start oder „Instanz wechseln“). */
@Serializable
data object Onboarding : NavKey

/** Anmelden: lokal, SSO, Zahlencode. [register] öffnet gleich „Konto erstellen“. */
@Serializable
data class Login(val register: Boolean = false) : NavKey

/** Dieses Gerät per Zahlencode anmelden (Code + QR anzeigen, ein anderes Gerät bestätigt). */
@Serializable
data object DeviceLogin : NavKey

/** Startseite mit den Reitern unten (Start, Shorts, Abos, Bibliothek). [tab] = beim Öffnen gewählter Reiter. */
@Serializable
data class Home(val tab: Int = HomeTab.START) : NavKey

object HomeTab {
    const val START = 0
    const val SHORTS = 1
    const val SUBSCRIPTIONS = 2
    const val LIBRARY = 3
}

/**
 * Shorts-Swipe außerhalb des Reiters: ab [startId], optional als Kanal-Lauf ([channel] + [channelSort], wie im Web
 * `?channel=&channelSort=&channelAnchor=`), [remote] = der Start-Short ist föderiert, [commentId] öffnet die Kommentare.
 */
@Serializable
data class Shorts(
    val startId: String? = null,
    val remote: Boolean = false,
    val channel: String? = null,
    val channelSort: String? = null,
    val commentId: String? = null,
) : NavKey

/**
 * Video ansehen. [remote] = föderiert (PeerTube o. Ä.), [startSeconds] = Sprungmarke (`?t=`), [playlistId] = aus einer
 * Liste gestartet (`watch-later` für „Später ansehen“; dann folgen Autoplay/⏭ der Liste), [commentId] = Kommentare
 * gleich öffnen und diesen hervorheben, [openComments] = Kommentare gleich öffnen. [fullscreen]: Autoplay/⏭ aus dem
 * Vollbild – die neue Seite übernimmt es (sonst fiel jedes nächste Video aus dem Vollbild, und das Handy kippte hochkant).
 */
@Serializable
data class Watch(
    val videoId: String,
    val remote: Boolean = false,
    val startSeconds: Long? = null,
    val playlistId: String? = null,
    val commentId: String? = null,
    val openComments: Boolean = false,
    val fullscreen: Boolean = false,
) : NavKey

/** Einladung zur Watch Party (`/party/<code>`). */
@Serializable
data class PartyInvite(val code: String) : NavKey

@Serializable
data class Channel(val handle: String) : NavKey

/** Föderierter Kanal (Remote-Actor-ID). */
@Serializable
data class RemoteChannel(val id: String) : NavKey

@Serializable
data class Search(val query: String? = null) : NavKey

@Serializable
data class Tag(val name: String) : NavKey

@Serializable
data class PlaylistScreen(val id: String) : NavKey

@Serializable
data object WatchLater : NavKey

/** Offline gespeicherte Videos („Du“ → Downloads). */
@Serializable
data object Downloads : NavKey

@Serializable
data object History : NavKey

@Serializable
data object Playlists : NavKey

@Serializable
data object Subscriptions : NavKey

@Serializable
data object Notifications : NavKey

@Serializable
data object LiveList : NavKey

@Serializable
data class LiveWatch(val handle: String) : NavKey

/** Video hochladen; [uri] = schon gewählte Datei (Teilen an MeshTube), sonst Auswahl. */
@Serializable
data class Upload(val uri: String? = null) : NavKey

/** Video per Link importieren (yt-dlp im Runner); [url] = geteilter Link. */
@Serializable
data class Import(val url: String? = null) : NavKey

/** Laufende und letzte Uploads. */
@Serializable
data object Uploads : NavKey

@Serializable
data object Settings : NavKey

/** Unterseite der Einstellungen (siehe ui.settings.SettingsPages). */
@Serializable
data class SettingsPage(val page: String) : NavKey

@Serializable
data object EditProfile : NavKey

@Serializable
data object ChangePassword : NavKey

/** „Gerät verbinden“: Zahlencode eines Fernsehers bestätigen ([code] aus dem QR-Code bzw. App-Link /tv?code=). */
@Serializable
data class ConnectDevice(val code: String? = null) : NavKey

@Serializable
data object BlockedChannels : NavKey

/** Lizenzen, Impressum & Co. (Texte der Instanz). [kind]: imprint | privacy | terms | contact. */
@Serializable
data class LegalText(val kind: String) : NavKey

/*
 * Studio (wie /studio im Web): eigene Videos und Kanäle verwalten. Live-Dashboard und Schnitt-Editor bleiben vorerst im
 * Browser (openInstancePage).
 */

/** Studio-Start: eigene Videos (alle Kanäle, die man bearbeiten darf) und der Weg zu den übrigen Bereichen. */
@Serializable
data object StudioHome : NavKey

/** Ein Video bearbeiten (Titel, Beschreibung, Sichtbarkeit, Vorschaubild, Untertitel …). */
@Serializable
data class StudioVideo(val videoId: String) : NavKey

/** Eigene Kanäle (und die, bei denen man Bearbeiter ist). */
@Serializable
data object StudioChannels : NavKey

/** Kanal bearbeiten; [channelId] = null legt einen neuen an. */
@Serializable
data class StudioChannel(val channelId: String? = null) : NavKey

/** Abonnenten (lokal + föderiert), optional auf einen Kanal eingeschränkt. */
@Serializable
data class StudioSubscribers(val channelId: String? = null) : NavKey

/** Zusammenarbeit: Einladungen als Mitwirkende an Videos und Streams. */
@Serializable
data object StudioCollabs : NavKey

/** Statistik eines Kanals (null = erster eigener Kanal bzw. Auswahl). */
@Serializable
data class StudioAnalytics(val channelId: String? = null) : NavKey

/** Statistik eines Videos. */
@Serializable
data class StudioVideoAnalytics(val videoId: String) : NavKey

/** Kommentare zu den eigenen Videos (moderieren, antworten), optional je Kanal. */
@Serializable
data class StudioComments(val channelId: String? = null) : NavKey

/**
 * Live-Dashboard eines Kanals (Stream-Key, Ingest-Adressen, Titel, Zugriff, Chat-Einstellungen, Statistik, Chat);
 * [channelId] = null wählt den Kanal (nur einer: gleich dieser).
 */
@Serializable
data class StudioLive(val channelId: String? = null) : NavKey

/** Vom Handy live senden: Kamera + Mikrofon per WebRTC (WHIP) an MediaMTX, für [channelId]. */
@Serializable
data class LiveBroadcast(val channelId: String) : NavKey

/**
 * [onExit] schließt die Activity, wenn der unterste Eintrag nicht die Startseite ist und zurückgegangen wird – etwa
 * beim Teilen aus einer anderen App: Dann läuft MeshTube in deren Aufgabe, und danach geht es zurück zu ihr.
 */
class Navigator(val backStack: NavBackStack<NavKey>, private val onExit: () -> Unit = {}) {
    /** Öffnet [key] – nicht noch einmal, wenn er schon oben liegt (doppelt angetippt: sonst zwei Übergänge ineinander). */
    fun open(key: NavKey) {
        if (backStack.lastOrNull() == key) return
        backStack.add(key)
    }

    fun back() {
        if (backStack.size > 1) {
            backStack.removeAt(backStack.lastIndex)
        } else if (backStack.lastOrNull().let { it != null && it !is Home && it != Onboarding }) {
            onExit()
        }
    }

    /**
     * Zur laufenden Wiedergabe (Benachrichtigung, Miniplayer): Liegt schon eine Watch-Seite dieses Videos im Stapel,
     * geht es dorthin zurück (die Seiten darüber fallen weg) – statt eine zweite Seite desselben Videos zu stapeln.
     */
    fun openPlaying(key: NavKey) {
        val index = when (key) {
            is Watch -> backStack.indexOfLast { it is Watch && it.videoId == key.videoId && it.remote == key.remote }
            is LiveWatch -> backStack.indexOfLast { it is LiveWatch && it.handle == key.handle }
            else -> -1
        }
        if (index < 0) {
            open(key)
            return
        }
        while (backStack.lastIndex > index) backStack.removeAt(backStack.lastIndex)
    }

    /** Ersetzt den obersten Eintrag (z. B. Anmelden → Startseite). */
    fun replace(key: NavKey) {
        if (backStack.isNotEmpty()) backStack.removeAt(backStack.lastIndex)
        backStack.add(key)
    }

    fun resetTo(key: NavKey) {
        backStack.clear()
        backStack.add(key)
    }

    /**
     * Ein Video öffnen, wie es ist: Shorts im Swipe-Feed, alles andere auf der Watch-Seite. Wie bei YouTube stapeln sich
     * Empfehlungen („Zurück“ führt zum vorigen Video), aber nie dasselbe Video zweimal hintereinander.
     */
    fun openVideo(video: PublicVideo, playlistId: String? = null, startSeconds: Long? = null) {
        if (video.isShort && playlistId == null) {
            open(Shorts(startId = video.id, remote = video.remote))
        } else {
            val top = backStack.lastOrNull()
            if (top is Watch && top.videoId == video.id) return
            open(Watch(video.id, remote = video.remote, playlistId = playlistId, startSeconds = startSeconds))
        }
    }

    /** Kanal eines Videos öffnen (föderiert → Remote-Kanal). */
    fun openChannel(video: PublicVideo) {
        if (video.remote) open(RemoteChannel(video.channel.id)) else open(Channel(video.channel.handle))
    }
}

val LocalContainer = staticCompositionLocalOf<AppContainer> { error("Kein AppContainer") }
val LocalNavigator = staticCompositionLocalOf<Navigator> { error("Kein Navigator") }
