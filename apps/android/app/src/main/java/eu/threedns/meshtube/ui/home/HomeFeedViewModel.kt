package eu.threedns.meshtube.ui.home

import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.data.api.Category
import eu.threedns.meshtube.data.api.LiveStream
import eu.threedns.meshtube.data.api.PublicVideo
import eu.threedns.meshtube.ui.components.Page
import eu.threedns.meshtube.ui.components.Pager
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch

/** Feeds der Startseite – Werte wie `feed=` im Web. */
object HomeFeeds {
    const val FOR_YOU = "fuer-dich"
    const val NEWEST = "neu"
    const val SUBSCRIPTIONS = "abos"
    const val CONTINUE = "weiterschauen"

    /** Angemeldet „Für dich“, Gäste chronologisch (die anderen Feeds brauchen ein Konto). */
    fun default(loggedIn: Boolean) = if (loggedIn) FOR_YOU else NEWEST
}

/**
 * Zustand der Startseite: gewählter Feed bzw. Kategorie, die Videoliste mit Nachladen, die Reihen dazwischen (Shorts,
 * Jetzt live, Fediverse) und die Scrollposition. Im ViewModel, damit „Zurück“ vom Video an dieselbe Stelle führt und der
 * Reiterwechsel nichts neu lädt.
 */
class HomeFeedViewModel(private val container: AppContainer) : ViewModel() {
    private val api get() = container.api

    val gridState = LazyGridState()

    var feed by mutableStateOf(HomeFeeds.default(container.account.loggedIn))
        private set

    /** Slug der gewählten Kategorie – dann immer chronologisch (serverseitig gilt der Filter nur dort). */
    var category by mutableStateOf<String?>(null)
        private set

    var categories by mutableStateOf<List<Category>>(emptyList())
        private set
    var shorts by mutableStateOf<List<PublicVideo>>(emptyList())
        private set
    var live by mutableStateOf<List<LiveStream>>(emptyList())
        private set

    /** Föderierte Videos (Fediverse-Reihe), als [PublicVideo] mit `remote = true`. */
    var remote by mutableStateOf<List<PublicVideo>>(emptyList())
        private set

    var pager by mutableStateOf(createPager(feed, category))
        private set

    private var rowsJob: Job? = null

    init {
        pager.refresh()
        loadRows()
        loadCategories()
        // An- oder abgemeldet: andere Feeds, andere Empfehlungen – von vorn.
        viewModelScope.launch {
            container.account.user.map { it?.id }.distinctUntilChanged().drop(1).collect { id ->
                feed = HomeFeeds.default(id != null)
                category = null
                reload(scrollTop = true)
            }
        }
    }

    /**
     * „Für dich“ blättert mengenbasiert (Seitennummer + Feed-Sitzung aus der Antwort, siehe CLAUDE.md „Empfehlungen“),
     * alle anderen chronologisch über den Zeitstempel-Cursor. Ohne Sitzung (erste Seite, Ziehen zum Aktualisieren) setzt
     * der Server die zuletzt laufende Sitzung fort und bringt, was darin noch nicht dran war.
     */
    private fun createPager(feed: String, category: String?): Pager<PublicVideo> {
        var session: String? = null
        return Pager(viewModelScope, key = { it.id }) { next ->
            val page = when {
                category != null -> api.feed("video", feed = HomeFeeds.NEWEST, cursor = next?.toLongOrNull(), category = category)
                feed == HomeFeeds.FOR_YOU -> api.feed(
                    "video",
                    feed = HomeFeeds.FOR_YOU,
                    page = next?.toLongOrNull(),
                    session = if (next == null) null else session,
                )
                feed == HomeFeeds.NEWEST -> api.feed("video", cursor = next?.toLongOrNull())
                else -> api.feed("video", feed = feed, cursor = next?.toLongOrNull())
            }
            page.session?.let { session = it }
            Page(page.items.filterNot { it.isShort }, page.nextCursor?.toString())
        }
    }

    /** Feed oder Kategorie wählen (Chips). Derselbe Chip noch einmal: nach oben. */
    fun select(feed: String, category: String? = null) {
        if (feed == this.feed && category == this.category) {
            gridState.requestScrollToItem(0)
            return
        }
        this.feed = feed
        this.category = category
        reload(scrollTop = true)
    }

    /** Ziehen zum Aktualisieren bzw. „Erneut versuchen“. */
    fun refresh(pull: Boolean = false) {
        pager.refresh(pull)
        loadRows(keep = true)
        if (categories.isEmpty()) loadCategories()
    }

    private fun reload(scrollTop: Boolean) {
        pager = createPager(feed, category)
        pager.refresh()
        loadRows(keep = false)
        if (scrollTop) gridState.requestScrollToItem(0)
    }

    private fun loadCategories() {
        viewModelScope.launch {
            runCatching { api.categories(ranked = true) }.onSuccess { categories = it }
        }
    }

    /** Shorts nur in „Stöbern“- und Abo-Feeds, Live und Fediverse nur beim Stöbern – wie die Startseite im Web. */
    private val showsShorts get() = category == null && feed != HomeFeeds.CONTINUE
    private val showsDiscovery get() = category == null && (feed == HomeFeeds.FOR_YOU || feed == HomeFeeds.NEWEST)

    /**
     * Die Reihen zwischen den Videos laden. Sie sind Beiwerk: Schlägt eine fehl, fehlt sie (die Videoliste zeigt den
     * Fehler). [keep] = beim Aktualisieren die alten stehen lassen, bis die neuen da sind.
     */
    private fun loadRows(keep: Boolean = false) {
        rowsJob?.cancel()
        if (!keep) {
            shorts = emptyList()
            live = emptyList()
            remote = emptyList()
        }
        val feed = feed
        val withShorts = showsShorts
        val discovery = showsDiscovery
        val livestreaming = container.account.config.value?.livestreaming == true
        rowsJob = viewModelScope.launch {
            coroutineScope {
                val s = async {
                    if (!withShorts) return@async emptyList()
                    // Abos → Shorts abonnierter Kanäle, Neueste → streng chronologisch, Für dich → personalisierte Reihe.
                    val shortsFeed = when (feed) {
                        HomeFeeds.SUBSCRIPTIONS -> HomeFeeds.SUBSCRIPTIONS
                        HomeFeeds.NEWEST -> HomeFeeds.NEWEST
                        else -> null
                    }
                    runCatching { api.feed("short", feed = shortsFeed, limit = 12).items }.getOrDefault(emptyList())
                }
                val l = async {
                    if (!discovery || !livestreaming) emptyList()
                    else runCatching { api.liveFeed().items.filter { it.isLive } }.getOrDefault(emptyList())
                }
                val r = async {
                    when {
                        discovery -> runCatching { api.homeRemote(12).items.map { it.toPublic() } }.getOrDefault(emptyList())
                        // Im Abo-Feed die abonnierten föderierten Kanäle (die lokalen stehen schon in der Liste).
                        feed == HomeFeeds.SUBSCRIPTIONS -> runCatching {
                            api.subscriptionFeed().items.filter { it.remote }.mapNotNull(api::decodeFeedItem)
                        }.getOrDefault(emptyList())
                        else -> emptyList()
                    }
                }
                shorts = s.await()
                live = l.await()
                remote = r.await()
            }
        }
    }

    /** „Jetzt live“ aktuell halten (Streams gehen an und aus), ohne die Videoliste anzufassen. */
    fun refreshLive() {
        if (!showsDiscovery || container.account.config.value?.livestreaming != true) return
        viewModelScope.launch {
            runCatching { api.liveFeed().items.filter { it.isLive } }.onSuccess { live = it }
        }
    }
}
