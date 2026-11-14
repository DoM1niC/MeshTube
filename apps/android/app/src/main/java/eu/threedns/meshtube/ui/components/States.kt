package eu.threedns.meshtube.ui.components

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CloudOff
import androidx.compose.material.icons.outlined.Inbox
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.LoadingIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.NetworkMonitor
import eu.threedns.meshtube.data.api.ApiException
import eu.threedns.meshtube.ui.nav.LocalContainer
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.filter
import kotlinx.coroutines.launch

/** M3-Expressive-Ladeanzeige mittig in der verfügbaren Fläche. */
@Composable
fun LoadingBox(modifier: Modifier = Modifier) {
    Box(modifier.fillMaxSize(), contentAlignment = Alignment.Center) { LoadingIndicator() }
}

/** Kleine Ladeanzeige am Listenende (Nachladen). */
@Composable
fun LoadingFooter(modifier: Modifier = Modifier) {
    Box(modifier.fillMaxWidth().padding(16.dp), contentAlignment = Alignment.Center) { LoadingIndicator(Modifier.size(40.dp)) }
}

/** Fehler mit „Erneut versuchen“. [error] wird verständlich gemacht (kein Netz ≠ Serverfehler). */
@Composable
fun ErrorBox(error: Throwable?, onRetry: (() -> Unit)?, modifier: Modifier = Modifier) {
    // Kein Netz war der Grund: Sobald wieder eins da ist (oder ein anderes), von selbst neu laden.
    if (onRetry != null && (error as? ApiException)?.isNetwork != false) RetryOnReconnect(onRetry)
    MessageBox(
        icon = Icons.Outlined.CloudOff,
        title = stringResource(if ((error as? ApiException)?.isNetwork != false) R.string.common_error_network else R.string.common_error_title),
        text = errorText(error),
        action = onRetry?.let { stringResource(R.string.common_retry) to it },
        modifier = modifier,
    )
}

/**
 * Ruft [onRetry] auf, sobald das Standardnetz wechselt bzw. nach einem Ausfall zurückkommt ([NetworkMonitor.changes]) –
 * statt dass man nach dem Tunnel oder dem WLAN-Wechsel selbst auf „Erneut versuchen“ tippen muss.
 */
@Composable
fun RetryOnReconnect(onRetry: () -> Unit) {
    val network = LocalContainer.current.network
    val retry by rememberUpdatedState(onRetry)
    LaunchedEffect(network) { network.changes.collect { retry() } }
}

/** Leerer Zustand („Noch keine Videos“). */
@Composable
fun EmptyBox(title: String, text: String? = null, icon: ImageVector = Icons.Outlined.Inbox, action: Pair<String, () -> Unit>? = null, modifier: Modifier = Modifier) {
    MessageBox(icon, title, text, action, modifier)
}

@Composable
private fun MessageBox(icon: ImageVector, title: String, text: String?, action: Pair<String, () -> Unit>?, modifier: Modifier) {
    Box(modifier.fillMaxSize().padding(32.dp), contentAlignment = Alignment.Center) {
        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Icon(icon, null, Modifier.size(56.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(title, style = MaterialTheme.typography.titleMedium, textAlign = TextAlign.Center)
            if (!text.isNullOrBlank()) {
                Text(text, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
            }
            if (action != null) Button(onClick = action.second, shapes = ButtonDefaults.shapes()) { Text(action.first) }
        }
    }
}

/** Fehlertext für die Anzeige: Meldung des Servers (schon übersetzt) oder ein allgemeiner Satz. */
@Composable
fun errorText(error: Throwable?): String = when {
    error is ApiException && error.isNetwork -> stringResource(R.string.common_error_network_text)
    error is ApiException -> error.message
    else -> error?.message ?: stringResource(R.string.common_error_unknown)
}

/**
 * Optimistisch entfernte Einträge nach einem Fehler wieder einsetzen – an ihrer alten Stelle und nur, wenn sie nicht
 * (durch ein Neuladen) schon wieder da sind. Bewusst NICHT der ganze alte Stand: Was inzwischen sonst entfernt oder
 * nachgeladen wurde, käme damit zurück bzw. ginge verloren.
 */
fun <T> List<T>.restoring(removed: List<IndexedValue<T>>, key: (T) -> Any): List<T> {
    if (removed.isEmpty()) return this
    val out = toMutableList()
    val known = out.mapTo(HashSet(), key)
    for ((index, value) in removed.sortedBy { it.index }) {
        if (known.add(key(value))) out.add(index.coerceIn(0, out.size), value)
    }
    return out
}

/** Eine Seite einer blätterbaren Liste: Einträge und Zeiger auf die nächste (null = Ende). */
data class Page<T>(val items: List<T>, val next: String?)

/**
 * Blätterbare Liste für ViewModels: lädt die erste Seite, dann bei Bedarf weitere ([loadMore], ausgelöst von
 * [LoadMoreEffect] kurz vor dem Ende). Doppelte Einträge (gleicher [key]) fallen weg; bringt eine Seite nichts Neues,
 * gilt die Liste als zu Ende – sonst lüde ein Server, der dieselbe Seite wiederholt, endlos nach.
 */
class Pager<T>(
    private val scope: CoroutineScope,
    private val key: (T) -> String,
    private val load: suspend (next: String?) -> Page<T>,
) {
    var items by mutableStateOf<List<T>>(emptyList())
        private set
    var loading by mutableStateOf(false)
        private set
    var refreshing by mutableStateOf(false)
        private set
    var error by mutableStateOf<Throwable?>(null)
        private set
    var endReached by mutableStateOf(false)
        private set

    /** Wurde schon einmal geladen (für „leer“ vs. „noch nicht geladen“)? */
    var loaded by mutableStateOf(false)
        private set

    private var next: String? = null
    private var job: Job? = null

    /**
     * Laufende Nummer des Ladevorgangs: Ein abgebrochener älterer kommt erst zurück, wenn sein Lesen der Antwort
     * (IO-Thread) fertig ist – sein `finally` nähme dem neuen sonst die Ladeanzeige weg.
     */
    private var run = 0

    /** Von vorn (auch Pull-to-Refresh: [pull] = true zeigt den Ziehen-Indikator statt der großen Ladeanzeige). */
    fun refresh(pull: Boolean = false) {
        job?.cancel()
        val token = ++run
        job = scope.launch {
            loading = !pull
            refreshing = pull
            error = null
            try {
                val page = load(null)
                items = page.items.distinctBy(key)
                next = page.next
                endReached = page.next == null
                loaded = true
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                error = e
            } finally {
                if (token == run) {
                    loading = false
                    refreshing = false
                }
            }
        }
    }

    fun loadMore() {
        if (loading || endReached || job?.isActive == true || !loaded) return
        val token = ++run
        job = scope.launch {
            loading = true
            error = null
            try {
                val page = load(next)
                val known = items.mapTo(HashSet(), key)
                val fresh = page.items.filter { key(it) !in known }
                items = items + fresh
                next = page.next
                endReached = page.next == null || fresh.isEmpty()
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                error = e
            } finally {
                if (token == run) loading = false
            }
        }
    }

    /** Einträge lokal ändern (z. B. entfernt, ohne neu zu laden). */
    fun update(transform: (List<T>) -> List<T>) {
        items = transform(items)
    }
}

/** Lädt nach, sobald weniger als [threshold] Einträge bis zum Ende sichtbar sind. */
@Composable
fun LoadMoreEffect(state: LazyListState, pager: Pager<*>, threshold: Int = 6) {
    val near by remember(state) {
        derivedStateOf {
            val info = state.layoutInfo
            val last = info.visibleItemsInfo.lastOrNull()?.index ?: return@derivedStateOf false
            info.totalItemsCount > 0 && last >= info.totalItemsCount - threshold
        }
    }
    LaunchedEffect(state, pager) {
        // Erneut auslösen, sobald eine Seite dazukam und das Ende noch immer nah ist (kurze erste Seite).
        snapshotFlow { if (near) state.layoutInfo.totalItemsCount else -1 }.distinctUntilChanged().filter { it >= 0 }.collect { pager.loadMore() }
    }
    // Scheiterte das Nachladen am Netz, geht es nach dem Wechsel/der Rückkehr des Netzes von selbst weiter.
    RetryOnReconnect { if (pager.error != null) pager.loadMore() }
}

@Composable
fun LoadMoreEffect(state: LazyGridState, pager: Pager<*>, threshold: Int = 6) {
    val near by remember(state) {
        derivedStateOf {
            val info = state.layoutInfo
            val last = info.visibleItemsInfo.lastOrNull()?.index ?: return@derivedStateOf false
            info.totalItemsCount > 0 && last >= info.totalItemsCount - threshold
        }
    }
    LaunchedEffect(state, pager) {
        // Erneut auslösen, sobald eine Seite dazukam und das Ende noch immer nah ist (kurze erste Seite).
        snapshotFlow { if (near) state.layoutInfo.totalItemsCount else -1 }.distinctUntilChanged().filter { it >= 0 }.collect { pager.loadMore() }
    }
    // Scheiterte das Nachladen am Netz, geht es nach dem Wechsel/der Rückkehr des Netzes von selbst weiter.
    RetryOnReconnect { if (pager.error != null) pager.loadMore() }
}
