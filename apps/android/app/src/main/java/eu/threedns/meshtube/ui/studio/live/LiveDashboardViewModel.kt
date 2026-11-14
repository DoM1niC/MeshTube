package eu.threedns.meshtube.ui.studio.live

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.ApiException
import eu.threedns.meshtube.data.api.PublicChannel
import eu.threedns.meshtube.ui.live.LiveChatClient
import eu.threedns.meshtube.ui.live.broadcast.BroadcastSession
import eu.threedns.meshtube.ui.studio.channels.AudienceMember
import eu.threedns.meshtube.ui.studio.channels.LiveCollaborator
import eu.threedns.meshtube.ui.studio.channels.channelById
import eu.threedns.meshtube.ui.studio.channels.inviteLiveCollaborator
import eu.threedns.meshtube.ui.studio.channels.liveCollaborators
import eu.threedns.meshtube.ui.studio.channels.messageOf
import eu.threedns.meshtube.ui.studio.channels.normalizeHandleInput
import eu.threedns.meshtube.ui.studio.channels.removeLiveCollaborator
import eu.threedns.meshtube.upload.UploadRules
import eu.threedns.meshtube.util.Strings
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.drop
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

/** Höchstzahl der Tags eines Streams (wie `updateLiveStreamSchema`). */
internal const val LIVE_MAX_TAGS = 10

/** Mindestlänge des Stream-Passworts (wie `liveStreamPasswordSchema`). */
internal const val LIVE_PASSWORD_MIN = 4

/** Zugriffsschutz je Stream – gilt ZUSÄTZLICH zur Kanal-Sichtbarkeit, kann nur verschärfen. */
internal val LIVE_ACCESS_MODES = listOf("inherit", "registered", "circle", "password")

/** Slow-Mode-Stufen in Sekunden (wie im Web-Chat). */
internal val SLOW_MODE_STEPS = listOf(0, 3, 10, 30, 60, 120)

/**
 * Formularstand der Stream-Details. Gespeichert wird er erst mit „Speichern“ – das Dashboard lädt Status und Zuschauer
 * laufend nach, und das darf keine angefangene Eingabe überschreiben (deshalb ein eigener Stand neben [StudioLiveStream]).
 */
data class LiveForm(
    val title: String,
    val description: String,
    val category: String,
    val tags: List<String>,
    val recordVod: Boolean,
    val clearChatOnEnd: Boolean,
    val hlsFallback: Boolean,
    val access: String,
) {
    companion object {
        fun of(s: StudioLiveStream) = LiveForm(
            title = s.title,
            description = s.description,
            category = s.category,
            tags = s.tags,
            recordVod = s.recordVod,
            clearChatOnEnd = s.clearChatOnEnd,
            hlsFallback = s.hlsFallback,
            access = s.access,
        )
    }
}

/**
 * Live-Dashboard eines Kanals (wie /studio/live/[channelId] im Web): Stream-Stand, Formular, Key, Statistik, Messung,
 * Kreis, Mit-Streamer, Moderatoren und der Chat des Streams. Lebt im ViewModelStore des Nav-Eintrags – ein Drehen des
 * Geräts verliert weder Eingaben noch den gerade erzeugten Key; das Polling steuert der Bildschirm (nur sichtbar).
 */
class LiveDashboardViewModel(private val container: AppContainer, val channelId: String) : ViewModel() {
    private val api = container.api

    var stream by mutableStateOf<StudioLiveStream?>(null)
        private set

    /** Name und Bild des Kanals für den Kopf (der Stream kennt nur den Handle). */
    var channel by mutableStateOf<PublicChannel?>(null)
        private set
    var loadError by mutableStateOf<Throwable?>(null)
        private set

    // ------------------------------------------------------------ Formular

    var form by mutableStateOf<LiveForm?>(null)
        private set
    private var savedForm by mutableStateOf<LiveForm?>(null)

    /** Neues Stream-Passwort (leer = unverändert). */
    var newPassword by mutableStateOf("")
        private set

    /** Vorhandenes Passwort beim Speichern löschen. */
    var removePassword by mutableStateOf(false)
        private set
    var tagInput by mutableStateOf("")
        private set
    var tagSuggestions by mutableStateOf<List<String>>(emptyList())
        private set
    var saving by mutableStateOf(false)
        private set
    private var tagJob: Job? = null

    /** Ungespeichert: auch ein angefangener Tag oder ein eingetipptes Passwort zählen (gingen sonst stillschweigend verloren). */
    val dirty: Boolean get() = form != savedForm || newPassword.isNotEmpty() || removePassword || tagInput.isNotBlank()

    val titleBlank: Boolean get() = form?.title?.isBlank() == true
    val passwordTooShort: Boolean get() = newPassword.isNotEmpty() && newPassword.length < LIVE_PASSWORD_MIN

    /**
     * Passwortschutz ohne Passwort sperrte den Stream für alle aus – der Server lehnt das ab (PASSWORD_REQUIRED), die
     * App sagt es schon vorher am Feld.
     */
    val passwordMissing: Boolean
        get() = form?.access == "password" && newPassword.isBlank() && (stream?.hasPassword != true || removePassword)

    val canSave: Boolean get() = dirty && !saving && !titleBlank && !passwordTooShort && !passwordMissing

    // ------------------------------------------------------------ Key, Gäste-Chat

    /** Frisch erzeugter Klartext-Key – nur in diesem Bildschirm, nur bis er verlassen wird (der Server zeigt ihn nie wieder). */
    var freshKey by mutableStateOf<String?>(null)
        private set
    var keyBusy by mutableStateOf(false)
        private set
    var guestChatBusy by mutableStateOf(false)
        private set

    // ------------------------------------------------------------ Statistik und Messung

    var stats by mutableStateOf<LiveStudioStats?>(null)
        private set

    /** Eingehende Bitrate aus zwei Zählerständen; null = noch keine zwei Messungen. */
    var ingestKbps by mutableStateOf<Double?>(null)
        private set
    private var prevBytes = -1L
    private var prevAt = -1L
    var health by mutableStateOf<LiveIngestHealth?>(null)
        private set

    /** „Stream beenden“ läuft. */
    var ending by mutableStateOf(false)
        private set

    // ------------------------------------------------------------ Multistreaming

    /** Weiterleitungsziele; null = (noch) nicht geladen. */
    var destinations by mutableStateOf<LiveDestinationList?>(null)
        private set

    /** Der Server kennt Multistreaming nicht (ältere Version, 404) – der Abschnitt bleibt weg. */
    var destinationsUnsupported by mutableStateOf(false)
        private set

    /** Ziel, an dem gerade etwas gespeichert wird (Schalter, Löschen) – dessen Bedienung ist so lange aus. */
    var destinationBusy by mutableStateOf<String?>(null)
        private set

    // ------------------------------------------------------------ Kreis, Mit-Streamer, Moderation

    var members by mutableStateOf<List<AudienceMember>?>(null)
        private set
    var memberQuery by mutableStateOf("")
        private set
    var memberResults by mutableStateOf<List<AudienceMember>>(emptyList())
        private set
    var memberSearching by mutableStateOf(false)
        private set
    private var memberJob: Job? = null

    var collaborators by mutableStateOf<List<LiveCollaborator>?>(null)
        private set
    var collabHandle by mutableStateOf("")
    var inviting by mutableStateOf(false)
        private set

    var moderators by mutableStateOf<List<LiveChatModerator>?>(null)
        private set
    var restrictions by mutableStateOf<List<LiveChatRestriction>>(emptyList())
        private set
    var modHandle by mutableStateOf("")
    var addingModerator by mutableStateOf(false)
        private set
    var slowModeBusy by mutableStateOf(false)
        private set

    /** Chat des Streams (entsteht, sobald die Stream-ID bekannt ist); verbunden nur, solange der Bildschirm sichtbar ist. */
    var chat by mutableStateOf<LiveChatClient?>(null)
        private set

    private val _messages = MutableSharedFlow<String>(extraBufferCapacity = 8)

    /** Kurze Rückmeldungen (gespeichert, Fehler …) für die Snackbar. */
    val messages: SharedFlow<String> = _messages.asSharedFlow()

    private fun say(text: String) {
        _messages.tryEmit(text)
    }

    init {
        load()
    }

    fun load() {
        loadError = null
        viewModelScope.launch {
            try {
                apply(api.studioLiveStream(channelId), resetForm = form == null)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // Steht schon ein Stand da, bleibt er – der Fehler kommt dann als Meldung statt als Fehlerseite.
                if (stream == null) loadError = e else say(messageOf(e))
            }
        }
        if (channel == null) viewModelScope.launch { channel = runCatching { api.channelById(channelId) }.getOrNull() }
    }

    /** Neuer Serverstand; das Formular nur beim ersten Laden (bzw. nach dem Speichern, siehe [save]) übernehmen. */
    private fun apply(next: StudioLiveStream, resetForm: Boolean) {
        val first = stream == null
        stream = next
        if (resetForm) {
            form = LiveForm.of(next)
            savedForm = form
        }
        if (chat?.streamId != next.id) {
            chat?.stop()
            // Der Streamer ist angemeldet – ein Wiedergabe-Ticket braucht nur ein Gast.
            chat = LiveChatClient(container, next.id, viewModelScope) { null }
        }
        if (first) {
            viewModelScope.launch { loadModeration() }
            viewModelScope.launch { refreshCollaborators() }
            viewModelScope.launch { members = runCatching { api.liveAudienceMembers(channelId) }.getOrNull() ?: members }
        }
    }

    // ------------------------------------------------------------ Formular

    fun update(change: LiveForm.() -> LiveForm) {
        form = form?.change()
    }

    fun onPasswordInput(value: String) {
        newPassword = value.take(128)
        // Wer ein neues Passwort tippt, will keins löschen (wie im Web).
        if (value.isNotEmpty()) removePassword = false
    }

    fun markPasswordRemoved() {
        removePassword = true
        newPassword = ""
    }

    /** „Entfernen“ zurücknehmen – das gespeicherte Passwort bleibt. */
    fun keepPassword() {
        removePassword = false
    }

    fun onTagInput(value: String) {
        tagInput = value
        tagJob?.cancel()
        val q = UploadRules.normalizeTag(value)
        if (q.isEmpty()) {
            tagSuggestions = emptyList()
            return
        }
        tagJob = viewModelScope.launch {
            delay(SEARCH_DEBOUNCE_MS)
            val have = form?.tags.orEmpty()
            tagSuggestions = runCatching { api.tagSuggest(q) }.getOrDefault(emptyList()).filter { it !in have }.take(8)
        }
    }

    fun addTag(raw: String) {
        val tag = UploadRules.normalizeTag(raw)
        tagInput = ""
        tagSuggestions = emptyList()
        tagJob?.cancel()
        update { if (tag.isEmpty() || tag in tags || tags.size >= LIVE_MAX_TAGS) this else copy(tags = tags + tag) }
    }

    fun removeTag(tag: String) = update { copy(tags = tags - tag) }

    fun save() {
        // Ein angefangener Tag im Feld zählt mit (wie beim Upload).
        if (tagInput.isNotBlank()) addTag(tagInput)
        if (!canSave) return
        val sent = form ?: return
        val body = buildJsonObject {
            put("title", sent.title.trim())
            put("description", sent.description)
            put("category", sent.category.trim())
            putJsonArray("tags") { sent.tags.forEach { add(it) } }
            put("recordVod", sent.recordVod)
            put("clearChatOnEnd", sent.clearChatOnEnd)
            put("hlsFallback", sent.hlsFallback)
            put("access", sent.access)
            // Drei Zustände: fehlt = unverändert, null = löschen, Text = neu setzen.
            when {
                removePassword -> put("password", JsonNull)
                newPassword.isNotBlank() -> put("password", newPassword)
            }
        }
        saving = true
        viewModelScope.launch {
            try {
                val fresh = api.patchStudioLiveStream(channelId, body)
                stream = fresh
                val saved = LiveForm.of(fresh)
                // Nur übernehmen, was nicht schon wieder geändert wurde, während die Anfrage lief.
                if (form == sent) form = saved
                savedForm = saved
                newPassword = ""
                removePassword = false
                say(Strings.get(R.string.studio_live_saved))
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                say(messageOf(e))
            } finally {
                saving = false
            }
        }
    }

    // ------------------------------------------------------------ Key, Gäste-Chat

    fun generateKey() {
        if (keyBusy) return
        keyBusy = true
        viewModelScope.launch {
            try {
                freshKey = api.rotateStreamKey(channelId).key
                stream = stream?.copy(hasKey = true)
                say(Strings.get(R.string.studio_live_key_created))
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                say(Strings.get(R.string.studio_live_key_failed) + " " + messageOf(e))
            } finally {
                keyBusy = false
            }
        }
    }

    /**
     * Gäste-Chat schaltet SOFORT (eigener PATCH, nicht über „Speichern“): In einer Spam-Welle zählt jede Sekunde, und
     * ungespeicherte Formularfelder bleiben dabei unberührt – deshalb wird hier nur [stream] ersetzt, nie [form].
     */
    fun toggleGuestChat() {
        val current = stream ?: return
        if (guestChatBusy) return
        guestChatBusy = true
        val next = !current.anonymousChat
        viewModelScope.launch {
            try {
                stream = api.patchStudioLiveStream(channelId, buildJsonObject { put("anonymousChat", next) })
                say(Strings.get(if (next) R.string.studio_live_guest_chat_on else R.string.studio_live_guest_chat_off))
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                say(messageOf(e))
            } finally {
                guestChatBusy = false
            }
        }
    }

    // ------------------------------------------------------------ Statistik und Messung (vom Bildschirm getaktet)

    suspend fun pollStats() {
        val next = try {
            api.studioLiveStats(channelId)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            return // MediaMTX oder Instanz kurz nicht erreichbar – beim nächsten Takt wieder
        }
        // Überholte Antwort (Anfragen können sich überholen) ganz verwerfen – sie vergiftete sonst die Bitrate-Rechnung.
        if (prevAt >= 0 && next.sampledAt <= prevAt) return
        // Zwei Messungen kurz hintereinander (der Takt startet neu, sobald der Stream live geht): Über ein Fenster von
        // Millisekunden käme 0 oder ein Ausreißer heraus – das Fenster weiterlaufen lassen.
        var tooClose = false
        if (prevAt >= 0) {
            val deltaBytes = next.bytesReceived - prevBytes
            val deltaSec = (next.sampledAt - prevAt) / 1000.0
            // Negatives Delta = MediaMTX-Pfad neu gestartet: Messung neu aufsetzen statt eine 0 zu zeigen.
            if (deltaBytes >= 0 && deltaSec < MIN_BITRATE_WINDOW_S) tooClose = true
            else if (deltaSec > 0 && deltaBytes >= 0) ingestKbps = deltaBytes * 8 / deltaSec / 1000
        }
        if (!tooClose) {
            prevBytes = next.bytesReceived
            prevAt = next.sampledAt
        }
        stats = next
        if (next.status != "live") ingestKbps = null
        // Ins Stream-Objekt nur bei echter Änderung: Jede Neuzuweisung setzt alles neu zusammen, was daran hängt.
        val current = stream ?: return
        val reconnecting = next.reconnecting && next.status == "live"
        if (next.status != current.status || next.viewers != current.viewers || next.startedAt != current.startedAt ||
            reconnecting != current.reconnecting
        ) {
            stream = current.copy(status = next.status, viewers = next.viewers, startedAt = next.startedAt, reconnecting = reconnecting)
        }
    }

    suspend fun pollHealth() {
        health = try {
            api.studioLiveHealth(channelId)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            return
        }
    }

    // ------------------------------------------------------------ Stream beenden

    /**
     * Sofort beenden (auch einen OBS-Stream): Der Server trennt den Sender und beendet ohne Gnadenfrist. Sendet DIESES
     * Gerät gerade (die Sende-Seite liegt im Verlauf darunter), endet es zuerst dort – sonst verbände der Publisher nach
     * dem Trennen von selbst neu, und der Stream liefe weiter.
     */
    fun endStream() {
        if (ending) return
        if (BroadcastSession.isActiveFor(channelId)) BroadcastSession.requestStop()
        ending = true
        viewModelScope.launch {
            try {
                // Nur den Stream ersetzen, nie das Formular (dort kann eine ungespeicherte Eingabe stehen).
                stream = api.endStudioLiveStream(channelId)
                ingestKbps = null
                say(Strings.get(R.string.studio_live_end_done))
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                say(messageOf(e))
            } finally {
                ending = false
            }
        }
    }

    // ------------------------------------------------------------ Multistreaming (vom Bildschirm getaktet)

    /** Ziele samt Zustand nachladen (alle ~5 s, solange live und sichtbar). Fehler still – beim nächsten Takt wieder. */
    suspend fun refreshDestinations() {
        if (destinationsUnsupported) return
        try {
            val next = api.liveDestinations(channelId)
            if (next != destinations) destinations = next
        } catch (e: CancellationException) {
            throw e
        } catch (e: ApiException) {
            if (e.isNotFound) destinationsUnsupported = true
        } catch (_: Exception) {
            // Instanz kurz nicht erreichbar – der letzte Stand bleibt.
        }
    }

    /** Neues Ziel. [onResult] bekommt null bei Erfolg, sonst die Fehlermeldung (für den offenen Dialog). */
    fun addDestination(name: String, url: String, streamKey: String, onResult: (String?) -> Unit) {
        viewModelScope.launch {
            try {
                destinations = api.createLiveDestination(channelId, name.trim(), url.trim(), streamKey.trim().ifEmpty { null })
                say(Strings.get(R.string.studio_live_restream_added))
                onResult(null)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                onResult(messageOf(e))
            }
        }
    }

    /**
     * Ziel bearbeiten: Name und URL; [newKey] leer = Schlüssel unverändert, [removeKey] = gespeicherten löschen.
     * [onResult] wie bei [addDestination].
     */
    fun updateDestination(id: String, name: String, url: String, newKey: String, removeKey: Boolean, onResult: (String?) -> Unit) {
        val body = buildJsonObject {
            put("name", name.trim())
            put("url", url.trim())
            when {
                removeKey -> put("streamKey", JsonNull)
                newKey.isNotBlank() -> put("streamKey", newKey.trim())
            }
        }
        viewModelScope.launch {
            try {
                destinations = api.patchLiveDestination(channelId, id, body)
                say(Strings.get(R.string.studio_live_saved))
                onResult(null)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                onResult(messageOf(e))
            }
        }
    }

    /** Ein/Aus wirkt sofort – auch mitten im Stream (MediaMTX trennt den eigenen Sender dabei nicht). */
    fun toggleDestination(destination: LiveDestination) {
        if (destinationBusy != null) return
        destinationBusy = destination.id
        viewModelScope.launch {
            try {
                destinations = api.patchLiveDestination(channelId, destination.id, buildJsonObject { put("enabled", !destination.enabled) })
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                say(messageOf(e))
            } finally {
                destinationBusy = null
            }
        }
    }

    fun deleteDestination(destination: LiveDestination) {
        if (destinationBusy != null) return
        destinationBusy = destination.id
        viewModelScope.launch {
            try {
                destinations = api.deleteLiveDestination(channelId, destination.id)
                say(Strings.get(R.string.studio_live_restream_deleted))
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                say(messageOf(e))
            } finally {
                destinationBusy = null
            }
        }
    }

    // ------------------------------------------------------------ Kreis des Streams

    /** Suche entprellt – jede Taste eine Abfrage wäre bei einer Nutzerliste teuer. */
    fun onMemberQuery(value: String) {
        memberQuery = value.take(100)
        memberJob?.cancel()
        val q = value.trim()
        if (q.isEmpty()) {
            memberResults = emptyList()
            memberSearching = false
            return
        }
        memberSearching = true
        memberJob = viewModelScope.launch {
            delay(SEARCH_DEBOUNCE_MS)
            val have = members.orEmpty().map { it.id }.toSet()
            memberResults = runCatching { api.searchLiveAudience(channelId, q) }.getOrDefault(emptyList()).filter { it.id !in have }
            memberSearching = false
        }
    }

    fun addMember(user: AudienceMember) {
        viewModelScope.launch {
            runCatching { api.addLiveAudienceMember(channelId, user.id) }
                .onSuccess {
                    members = (members.orEmpty() + user).distinctBy { it.id }.sortedBy { it.displayName.lowercase(Strings.locale.value) }
                    onMemberQuery("")
                }
                .onFailure { say(messageOf(it)) }
        }
    }

    fun removeMember(user: AudienceMember) {
        viewModelScope.launch {
            runCatching { api.removeLiveAudienceMember(channelId, user.id) }
                .onSuccess { members = members?.filterNot { it.id == user.id } }
                .onFailure { say(messageOf(it)) }
        }
    }

    // ------------------------------------------------------------ Mit-Streamer

    /**
     * Die Zusage passiert auf einem ANDEREN Gerät – ohne Nachladen stünde hier dauerhaft „Wartet auf Zusage“. Der
     * Bildschirm ruft das deshalb alle 15 s auf, solange er sichtbar ist (wie das Web).
     */
    suspend fun refreshCollaborators() {
        collaborators = try {
            api.liveCollaborators(channelId)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            return
        }
    }

    fun inviteCollaborator() {
        val handle = normalizeHandleInput(collabHandle)
        if (handle.isEmpty() || inviting) return
        inviting = true
        viewModelScope.launch {
            runCatching { api.inviteLiveCollaborator(channelId, handle) }
                .onSuccess {
                    collaborators = it
                    collabHandle = ""
                    say(Strings.get(R.string.studio_live_costream_invited))
                }
                .onFailure { say(messageOf(it)) }
            inviting = false
        }
    }

    fun removeCollaborator(collab: LiveCollaborator) {
        viewModelScope.launch {
            runCatching { api.removeLiveCollaborator(channelId, collab.channel.id) }
                .onSuccess { collaborators = collaborators?.filterNot { it.channel.id == collab.channel.id } }
                .onFailure { say(messageOf(it)) }
        }
    }

    // ------------------------------------------------------------ Moderation

    private suspend fun loadModeration() {
        val streamId = stream?.id ?: return
        runCatching { api.chatModerators(channelId) }.onSuccess { moderators = it }
        runCatching { api.chatRestrictions(streamId) }.onSuccess { restrictions = it }
    }

    fun refreshModeration() {
        viewModelScope.launch { loadModeration() }
    }

    fun addModerator() {
        val handle = normalizeHandleInput(modHandle)
        if (handle.isEmpty() || addingModerator) return
        addingModerator = true
        viewModelScope.launch {
            runCatching { api.addChatModerator(channelId, handle) }
                .onSuccess {
                    modHandle = ""
                    say(Strings.get(R.string.studio_live_mod_added))
                    loadModeration()
                }
                .onFailure { say(messageOf(it)) }
            addingModerator = false
        }
    }

    fun removeModerator(mod: LiveChatModerator) {
        viewModelScope.launch {
            runCatching { api.removeChatModerator(channelId, mod.userId) }
                .onSuccess {
                    moderators = moderators?.filterNot { it.userId == mod.userId }
                    say(Strings.get(R.string.studio_live_mod_removed))
                }
                .onFailure { say(messageOf(it)) }
        }
    }

    fun liftRestriction(restriction: LiveChatRestriction) {
        val streamId = stream?.id ?: return
        viewModelScope.launch {
            runCatching { api.chatUnban(streamId, restriction.userId) }
                .onSuccess {
                    restrictions = restrictions.filterNot { it.id == restriction.id }
                    say(Strings.get(R.string.studio_live_restriction_lifted))
                }
                .onFailure { say(messageOf(it)) }
        }
    }

    /** Per REST statt über den Socket: wirkt auch, wenn der Chat gerade neu verbindet; den neuen Wert verteilt der Server. */
    fun setSlowMode(seconds: Int) {
        val streamId = stream?.id ?: return
        if (slowModeBusy) return
        slowModeBusy = true
        viewModelScope.launch {
            runCatching { api.chatSlowMode(streamId, seconds) }.onFailure { say(messageOf(it)) }
            slowModeBusy = false
        }
    }

    fun clearChat() {
        val streamId = stream?.id ?: return
        viewModelScope.launch {
            runCatching { api.chatClear(streamId) }
                .onSuccess { say(Strings.get(R.string.studio_live_chat_cleared)) }
                .onFailure { say(messageOf(it)) }
        }
    }

    override fun onCleared() {
        chat?.stop()
    }

    private companion object {
        const val SEARCH_DEBOUNCE_MS = 250L
        const val MIN_BITRATE_WINDOW_S = 1.0
    }
}

/**
 * Kanalwahl ohne `channelId`: eigene Kanäle, auf denen man senden kann (Sync-Kanäle nicht – dort veröffentlicht der
 * Sync-Lauf, nicht der Nutzer). Ob das KONTO streamen darf, weiß nur der Server; das fragt die Auswahl einmal am ersten
 * Kanal ab, damit der Hinweis schon hier steht und nicht erst nach dem Antippen.
 */
class LiveChannelPickerViewModel(private val container: AppContainer) : ViewModel() {
    var channels by mutableStateOf<List<PublicChannel>?>(null)
        private set

    /** Hat das Konto überhaupt Kanäle (auch Sync-Kanäle)? Entscheidet den Text, wenn [channels] leer ist. */
    var hasAnyChannel by mutableStateOf(false)
        private set
    var canStream by mutableStateOf<Boolean?>(null)
        private set
    var error by mutableStateOf<Throwable?>(null)
        private set

    init {
        load()
        // Kanal angelegt oder Sync geändert, während die Auswahl im Stapel lag: mit dem neuen Stand neu rechnen.
        viewModelScope.launch { container.myChannels.list.filterNotNull().drop(1).collect { load() } }
    }

    fun load() {
        error = null
        viewModelScope.launch {
            try {
                val all = container.myChannels.get()
                hasAnyChannel = all.isNotEmpty()
                val usable = all.filter { it.synced != true }
                channels = usable
                if (usable.size > 1) {
                    canStream = runCatching { container.api.studioLiveStream(usable.first().id).canStream }.getOrNull()
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                error = e
            }
        }
    }
}
