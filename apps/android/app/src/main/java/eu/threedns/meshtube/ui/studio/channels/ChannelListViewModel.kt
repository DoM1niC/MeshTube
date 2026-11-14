package eu.threedns.meshtube.ui.studio.channels

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.PublicChannel
import eu.threedns.meshtube.util.Strings
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.launch

/** Eigene Kanäle (Inhaber und Bearbeiter) samt Zählern, dazu die Kanal-Importe und das Import-Formular. */
class ChannelListViewModel(private val container: AppContainer) : ViewModel() {
    var channels by mutableStateOf<List<PublicChannel>?>(null)
        private set
    var error by mutableStateOf<Throwable?>(null)
        private set
    var refreshing by mutableStateOf(false)
        private set

    /** Abonnenten/Videos je Kanal-ID: `/channels/mine` liefert keine Zähler, die Kanalseite schon. */
    var counts by mutableStateOf<Map<String, PublicChannel>>(emptyMap())
        private set

    var imports by mutableStateOf<List<ChannelImportJob>>(emptyList())
        private set
    var deleting by mutableStateOf<String?>(null)
        private set

    // Import-Formular (wie /upload → „Ganzen Kanal importieren“ im Web)
    var importUrl by mutableStateOf("")
    var importKind by mutableStateOf("all")
    var importUnlimited by mutableStateOf(false)
    var importMax by mutableStateOf("20")
    var importKeepInSync by mutableStateOf(false)
    var importing by mutableStateOf(false)
        private set
    var importError by mutableStateOf<String?>(null)
        private set

    private val _messages = MutableSharedFlow<String>(extraBufferCapacity = 4)
    val messages = _messages.asSharedFlow()

    val validImportUrl: Boolean
        get() = importUrl.trim().let { (it.startsWith("https://") || it.startsWith("http://")) && it.length > 10 }

    val validImportMax: Boolean get() = importUnlimited || (importMax.toIntOrNull() ?: 0) >= 1

    /** Bei jedem Erscheinen des Bildschirms: Nach dem Anlegen, Umbenennen oder Löschen im Editor stimmt die Liste sonst nicht mehr. */
    fun load(pull: Boolean = false) {
        if (pull) refreshing = true
        error = null
        viewModelScope.launch {
            runCatching { container.myChannels.reload() }
                .onSuccess { list ->
                    channels = list
                    loadCounts(list)
                }
                // Steht schon eine Liste da, bleibt sie – der Fehler kommt dann als Meldung statt als Fehlerseite.
                .onFailure { if (channels == null) error = it else _messages.tryEmit(messageOf(it)) }
            refreshing = false
        }
        loadImports()
    }

    private fun loadCounts(list: List<PublicChannel>) {
        viewModelScope.launch {
            // Einzeln und parallel – es sind wenige Kanäle (Grenze der Instanz), und ein Fehler soll die übrigen nicht aufhalten.
            val loaded = list.map { channel -> async { runCatching { container.api.channel(channel.handle) }.getOrNull() } }.awaitAll()
            counts = loaded.filterNotNull().associateBy { it.id }
        }
    }

    fun loadImports() {
        viewModelScope.launch {
            runCatching { container.api.myChannelImports() }.onSuccess { imports = it }
        }
    }

    /** Läuft noch ein Import? Dann fragt der Bildschirm regelmäßig nach. */
    val importsOpen: Boolean get() = imports.any { it.open }

    fun startImport(onStarted: () -> Unit) {
        if (importing || !validImportUrl || !validImportMax) return
        importing = true
        importError = null
        viewModelScope.launch {
            val body = ChannelImportBody(
                url = importUrl.trim(),
                maxVideos = if (importUnlimited) 0 else importMax.toInt(),
                keepInSync = importKeepInSync,
                contentKind = importKind,
            )
            runCatching { container.api.startChannelImport(body) }
                .onSuccess {
                    importUrl = ""
                    _messages.tryEmit(Strings.get(R.string.studio_channels_import_started))
                    onStarted()
                    loadImports()
                }
                .onFailure {
                    importError = messageOf(it)
                    // Das Blatt kann schon zu sein – dann stünde der Fehler nirgends.
                    _messages.tryEmit(messageOf(it))
                }
            importing = false
        }
    }

    fun delete(channel: PublicChannel) {
        if (deleting != null) return
        deleting = channel.id
        viewModelScope.launch {
            runCatching { container.api.deleteChannel(channel.id) }
                .onSuccess {
                    channels = channels?.filterNot { it.id == channel.id }
                    container.myChannels.refresh()
                    _messages.tryEmit(Strings.get(R.string.studio_channels_deleted))
                }
                .onFailure { _messages.tryEmit(messageOf(it)) }
            deleting = null
        }
    }
}
