package eu.threedns.meshtube.ui.channel

import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.data.api.LiveStream
import eu.threedns.meshtube.data.api.PublicChannel
import eu.threedns.meshtube.data.api.PublicVideo
import eu.threedns.meshtube.ui.components.Page
import eu.threedns.meshtube.ui.components.Pager
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch

/** Reiter der Kanalseite. */
object ChannelTabs {
    const val OVERVIEW = 0
    const val VIDEOS = 1
    const val SHORTS = 2
    const val ABOUT = 3
}

/** Sortierung der Kanallisten – gilt für Videos UND Shorts (der Shorts-Lauf übernimmt sie). */
val CHANNEL_SORTS = listOf("newest", "popular", "oldest")

/**
 * Zustand der Kanalseite: Kanal, Übersicht (Neueste, Shorts, Beliebteste, Live), Listen je Reiter mit Nachladen,
 * gewählter Reiter und Sortierung, Scrollposition. Im ViewModel, damit „Zurück“ vom Video wieder denselben Reiter mit
 * denselben nachgeladenen Seiten an derselben Stelle zeigt.
 */
class ChannelViewModel(private val container: AppContainer, val handle: String) : ViewModel() {
    private val api get() = container.api

    val gridState = LazyGridState()

    var channel by mutableStateOf<PublicChannel?>(null)
        private set
    var error by mutableStateOf<Throwable?>(null)
        private set
    var refreshing by mutableStateOf(false)
        private set

    /** Laufender Livestream des Kanals (nur wenn wirklich live). */
    var live by mutableStateOf<LiveStream?>(null)
        private set

    /** Darf der Nutzer den Kanal bearbeiten (Inhaber, Bearbeiter)? */
    var editable by mutableStateOf(false)
        private set

    var latest by mutableStateOf<List<PublicVideo>>(emptyList())
        private set
    var popular by mutableStateOf<List<PublicVideo>>(emptyList())
        private set
    var shortsPreview by mutableStateOf<List<PublicVideo>>(emptyList())
        private set

    /** Übersicht geladen (für „noch keine Videos“ statt eines leeren Bildschirms). */
    var overviewLoaded by mutableStateOf(false)
        private set

    var tab by mutableIntStateOf(ChannelTabs.OVERVIEW)
        private set
    var sort by mutableStateOf("newest")
        private set

    var videos by mutableStateOf(createPager("video", sort))
        private set
    var shorts by mutableStateOf(createPager("short", sort))
        private set
    private var videosStarted = false
    private var shortsStarted = false

    init {
        load()
    }

    private fun createPager(type: String, sort: String) = Pager<PublicVideo>(viewModelScope, key = { it.id }) { next ->
        val page = api.channelVideos(handle, type = type, sort = sort, cursor = next?.toLongOrNull())
        Page(page.items, page.nextCursor?.toString())
    }

    fun load(pull: Boolean = false) {
        viewModelScope.launch {
            refreshing = pull
            error = null
            try {
                coroutineScope {
                    val ch = async { api.channel(handle) }
                    val lat = async { runCatching { api.channelVideos(handle, type = "video", limit = 8).items }.getOrDefault(emptyList()) }
                    val pop = async { runCatching { api.channelVideos(handle, type = "video", sort = "popular", limit = 12).items }.getOrDefault(emptyList()) }
                    val sh = async { runCatching { api.channelVideos(handle, type = "short", limit = 24).items }.getOrDefault(emptyList()) }
                    val lv = async { runCatching { api.live(handle) }.getOrNull()?.takeIf { it.isLive } }
                    val c = ch.await()
                    channel = c
                    latest = lat.await()
                    popular = pop.await()
                    shortsPreview = sh.await()
                    live = lv.await()
                    overviewLoaded = true
                    editable = container.account.loggedIn &&
                        runCatching { container.myChannels.get().any { it.id == c.id } }.getOrDefault(false)
                }
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                error = e
            } finally {
                refreshing = false
            }
            if (pull) {
                if (videosStarted) videos.refresh()
                if (shortsStarted) shorts.refresh()
            }
        }
    }

    fun selectTab(index: Int) {
        if (index != tab) {
            // Tief unten gewechselt: zurück an die Reiterleiste (nach Banner und Kanalinfo), nicht mitten in die neue Liste.
            val tabsIndex = (if (channel?.bannerUrl != null) 1 else 0) + 1
            if (gridState.firstVisibleItemIndex > tabsIndex) gridState.requestScrollToItem(tabsIndex)
        }
        tab = index
        when (index) {
            ChannelTabs.VIDEOS -> if (!videosStarted) {
                videosStarted = true
                videos.refresh()
            }
            ChannelTabs.SHORTS -> if (!shortsStarted) {
                shortsStarted = true
                shorts.refresh()
            }
        }
    }

    /** Sortierung wechseln: beide Listen von vorn (der gerade sichtbare Reiter sofort, der andere beim Öffnen). */
    fun selectSort(value: String) {
        if (value == sort) return
        sort = value
        videos = createPager("video", value)
        shorts = createPager("short", value)
        videosStarted = false
        shortsStarted = false
        selectTab(tab)
    }

    /** Abonnentenzahl nach (De-)Abonnieren mitziehen, ohne neu zu laden. */
    fun onSubscribed(subscribed: Boolean) {
        val c = channel ?: return
        val count = c.subscriberCount ?: return
        channel = c.copy(subscriberCount = (count + if (subscribed) 1 else -1).coerceAtLeast(0))
    }
}
