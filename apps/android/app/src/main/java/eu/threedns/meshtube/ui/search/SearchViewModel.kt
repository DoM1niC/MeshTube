package eu.threedns.meshtube.ui.search

import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.data.api.SearchResult
import eu.threedns.meshtube.data.api.SearchSuggest
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.debounce
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch

/** Filter der Suche – Werte wie die Query-Parameter von GET /search (leer = beliebig). */
data class SearchFilters(
    /** '' | 'video' | 'short' | 'channel' */
    val type: String = "",
    /** '' | 'kurz' | 'mittel' | 'lang' */
    val duration: String = "",
    /** '' | 'heute' | 'woche' | 'monat' | 'jahr' */
    val date: String = "",
    /** '' (Relevanz) | 'newest' | 'popular' */
    val sort: String = "",
) {
    /** Verfeinerungen über den Typ hinaus (für den Punkt am Filter-Knopf). */
    val refined: Boolean get() = duration.isNotEmpty() || date.isNotEmpty() || sort.isNotEmpty()
}

/**
 * Suche: Eingabe, Vorschläge (gemerkte und vom Server), Ergebnisse mit Filtern. Im ViewModel, damit „Zurück“ vom Video
 * wieder dieselben Treffer an derselben Stelle zeigt.
 */
class SearchViewModel(private val container: AppContainer, initialQuery: String?) : ViewModel() {
    private val api get() = container.api

    val text = TextFieldState(initialQuery?.trim().orEmpty())
    val gridState = LazyGridState()

    /** Zuletzt abgeschickter Begriff; null = noch nichts gesucht (dann stehen die Vorschläge offen). */
    var submitted by mutableStateOf<String?>(null)
        private set
    var filters by mutableStateOf(SearchFilters())
        private set
    var result by mutableStateOf<SearchResult?>(null)
        private set
    var loading by mutableStateOf(false)
        private set
    var error by mutableStateOf<Throwable?>(null)
        private set
    var suggestions by mutableStateOf(SearchSuggest())
        private set

    private var searchJob: Job? = null
    private var runs = 0

    init {
        if (!initialQuery.isNullOrBlank()) submit(initialQuery)
        // Vorschläge passend zur Eingabe, kurz entprellt (leer = Meistgesucht).
        viewModelScope.launch {
            snapshotFlow { text.text.toString().trim() }
                .distinctUntilChanged()
                .debounce(SUGGEST_DEBOUNCE_MS)
                .collectLatest { q -> runCatching { api.searchSuggest(q) }.onSuccess { suggestions = it } }
        }
    }

    fun submit(query: String) {
        val q = query.trim()
        if (q.isEmpty()) return
        submitted = q
        run(q, filters)
    }

    fun applyFilters(next: SearchFilters) {
        if (next == filters) return
        filters = next
        submitted?.let { run(it, next) }
    }

    fun retry() {
        submitted?.let { run(it, filters) }
    }

    private fun run(q: String, f: SearchFilters) {
        searchJob?.cancel()
        // Eine abgebrochene ältere Suche darf den Zustand der neuen nicht mehr anfassen (ihr finally läuft später).
        val token = ++runs
        searchJob = viewModelScope.launch {
            loading = true
            error = null
            result = null
            gridState.requestScrollToItem(0)
            try {
                // Dauer/Datum/Sortierung gelten nur für Videos – bei Kanälen schickt das Web sie nicht mit.
                val forVideos = f.type != "channel"
                result = api.search(
                    q,
                    type = f.type.ifEmpty { null },
                    duration = f.duration.takeIf { forVideos && it.isNotEmpty() },
                    date = f.date.takeIf { forVideos && it.isNotEmpty() },
                    sort = f.sort.takeIf { forVideos && it.isNotEmpty() },
                )
                container.settings.addRecentSearch(q)
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                if (token == runs) error = e
            } finally {
                if (token == runs) loading = false
            }
        }
    }

    fun removeRecent(query: String) {
        viewModelScope.launch { container.settings.removeRecentSearch(query) }
    }

    companion object {
        private const val SUGGEST_DEBOUNCE_MS = 200L
    }
}
