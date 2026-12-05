package eu.threedns.meshtube.data

import eu.threedns.meshtube.data.account.AccountManager
import eu.threedns.meshtube.data.api.MeshTubeApi
import eu.threedns.meshtube.data.api.PublicChannel
import eu.threedns.meshtube.util.bestEffort
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch

/**
 * Kanäle, die das Konto bearbeiten darf (`GET /channels/mine`) – EIN Stand für die ganze App wie `myChannels.svelte`
 * im Web. Vorher fragten 14 Stellen einzeln: jedes Öffnen des Kartenmenüs („Bearbeiten“ kam erst nach der Antwort,
 * offline nie), jede Kanalseite, jedes Kommentar-Blatt.
 *
 * Geladen beim Anmelden, verworfen beim Abmelden. [list] für die Oberfläche (sofort, ohne Anfrage), [get] für Code,
 * der die Liste braucht (lädt nur, wenn noch keine da ist), [reload] für das Studio und alles, was Kanäle ändert –
 * holt frisch und aktualisiert dabei den gemeinsamen Stand.
 */
class MyChannels(private val api: MeshTubeApi, account: AccountManager, private val scope: CoroutineScope) {
    private val _list = MutableStateFlow<List<PublicChannel>?>(null)

    /** null = (noch) nicht geladen bzw. nicht angemeldet. */
    val list: StateFlow<List<PublicChannel>?> = _list.asStateFlow()

    private var loading: Deferred<List<PublicChannel>>? = null
    private var generation = 0

    init {
        scope.launch {
            account.user.map { it?.id }.distinctUntilChanged().collect { id ->
                generation++
                loading = null
                _list.value = null
                if (id != null) refresh()
            }
        }
    }

    /** Im Hintergrund neu laden (Fehler bleiben still – der alte Stand gilt weiter). */
    fun refresh() {
        scope.launch { bestEffort { reload() } }
    }

    /** Die Liste – aus dem Stand, sonst geladen. Wirft bei Netzfehlern, wenn noch keine da ist. */
    suspend fun get(): List<PublicChannel> = _list.value ?: reload()

    /**
     * Frisch vom Server. Gleichzeitige Aufrufe teilen sich EINE Anfrage; sie läuft im Scope der App, damit ein
     * abgebrochener Aufrufer (Bildschirm verlassen) die anderen Wartenden nicht mitreißt.
     */
    suspend fun reload(): List<PublicChannel> {
        val running = loading ?: run {
            val gen = generation
            scope.async {
                try {
                    api.myChannels().also { if (gen == generation) _list.value = it }
                } finally {
                    loading = null
                }
            // Main.immediate: Scheitert es vor dem ersten Warten, ist es schon fertig – dann nicht als „läuft“ merken.
            }.also { if (!it.isCompleted) loading = it }
        }
        return running.await()
    }

    /** Darf das Konto diesen Kanal bearbeiten? null = Stand noch unbekannt. */
    fun canEdit(channelId: String): Boolean? = _list.value?.any { it.id == channelId }

    /** Ist das Konto INHABER des Kanals (nicht nur Bearbeiter)? */
    suspend fun owns(channelId: String): Boolean = get().any { it.id == channelId && it.isOwner == true }
}
