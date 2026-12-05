package eu.threedns.meshtube.push

import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.util.Log
import androidx.core.content.edit
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.ProcessLifecycleOwner
import eu.threedns.meshtube.data.account.AccountManager
import eu.threedns.meshtube.data.api.ApiException
import eu.threedns.meshtube.data.api.MeshTubeApi
import eu.threedns.meshtube.data.settings.SettingsRepository
import eu.threedns.meshtube.push.PushRoute.Via
import eu.threedns.meshtube.util.Strings
import eu.threedns.meshtube.util.bestEffort
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.unifiedpush.android.connector.UnifiedPush

/**
 * Push-Benachrichtigungen vom Server. Zwei Wege, Rangfolge siehe [PushRoute]: UnifiedPush (ein Verteiler wie ntfy hält
 * die Verbindung, die App meldet sich nur an) hat immer Vorrang; Firebase Cloud Messaging springt nur ohne Verteiler
 * bzw. bei einem streikenden Verteiler ein und nur mit nutzbaren Google-Play-Diensten – sonst wird Firebase nicht
 * einmal gestartet. Die
 * Adresse (UnifiedPush-Endpoint bzw. FCM-Token) geht nach jeder Anmeldung und bei jedem Start an den Server
 * (`POST /push/subscriptions`, dort ein Upsert), vor dem Abmelden wird sie dort entfernt – sonst bekäme das Gerät
 * weiter die Nachrichten des alten Kontos. Gäste bekommen nichts (der Server kennt sie nicht).
 *
 * Die Adresse liegt in eigenen Preferences ([PREFS]): Sie muss einen Neustart überstehen, damit „Abmelden“ sie auch dann
 * noch beim Server austragen kann, wenn der Verteiler gerade nicht antwortet.
 */
class PushManager(
    private val context: Context,
    private val api: MeshTubeApi,
    private val account: AccountManager,
    private val settings: SettingsRepository,
    private val scope: CoroutineScope,
) {
    enum class Status {
        /** Push in den Einstellungen aus. */
        OFF,

        /** Niemand angemeldet – der Server hat kein Konto, an das er schicken könnte. */
        SIGNED_OUT,

        /** Weder ein UnifiedPush-Verteiler noch FCM. */
        NO_DISTRIBUTOR,

        /** Mehrere Verteiler installiert, noch keiner gewählt. */
        CHOOSE_DISTRIBUTOR,
        REGISTERING,
        ACTIVE,
        FAILED,
    }

    /** Stand der Einrichtung, der Weg und – bei FAILED – die Meldung (schon übersetzt, vom Server oder vom Verteiler). */
    data class State(val status: Status, val via: Via = Via.NONE, val error: String? = null)

    private val _state = MutableStateFlow(State(Status.OFF))
    val state: StateFlow<State> = _state.asStateFlow()

    private val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private val fcm = FcmClient(context)

    /** Anmeldungen am Server nacheinander (Start, neuer Endpoint und Login kommen gern kurz hintereinander). */
    private val serverLock = Mutex()

    /** Die Anmeldung beim Verteiler schlug fehl – FCM springt ein, bis der Verteiler wieder eine Adresse liefert. */
    @Volatile
    private var unifiedPushFailed = false

    /** Zuletzt erfolgreich am Server angemeldet: „Instanz|Nutzer|Adresse“ – dieselbe Anmeldung nicht doppelt in kurzer Zeit. */
    @Volatile
    private var registeredKey: String? = null
    private var registeredAt = 0L

    /** Was die Wegwahl zuletzt gesehen hat: installierte Verteiler und ob FCM ginge (siehe [recheck]). */
    @Volatile
    private var lastSeen: Pair<List<String>, Boolean>? = null

    /** Zuletzt gemeldete Sprache „Nutzer:Sprache“ (siehe [reportLocale]). */
    private var localeSent: String? = null

    private val endpoint: String? get() = prefs.getString(KEY_ENDPOINT, null)
    private val endpointKind: String? get() = prefs.getString(KEY_KIND, null)

    /** Beim Start der App (MeshTubeApp.onCreate). */
    fun start() {
        PushNotifier.ensureChannels(context)
        account.beforeLogout = { unregisterAtServer() }
        scope.launch {
            combine(
                settings.settings.map { it.push }.distinctUntilChanged(),
                account.user.map { it?.id }.distinctUntilChanged(),
                account.loginEvents,
            ) { _, _, _ -> }.collect { sync() }
        }
        // ntfy erst jetzt installiert (oder entfernt), Play-Dienste dazugekommen bzw. abgeschaltet: beim Zurückkommen in
        // die App neu wählen – nicht erst beim nächsten Start.
        ProcessLifecycleOwner.get().lifecycle.addObserver(object : DefaultLifecycleObserver {
            override fun onStart(owner: LifecycleOwner) {
                scope.launch { recheck() }
            }
        })
        // Sprache der Oberfläche für Push und Mails an den Server melden; die Kanalnamen folgen ihr ebenfalls.
        scope.launch {
            combine(Strings.locale, account.user) { _, user -> user }.collect { user ->
                PushNotifier.ensureChannels(context)
                reportLocale(user?.id, user?.locale)
            }
        }
    }

    // ---------------------------------------------------------------- Registrierung

    /**
     * Weg wählen und (neu) anmelden – beim Start, nach jeder Anmeldung, nach Änderungen. [retryUnifiedPush]: beim Verteiler
     * erneut anmelden (nicht direkt nach einem Fehlschlag, sonst ginge das endlos im Kreis).
     */
    fun sync(retryUnifiedPush: Boolean = true) {
        if (!settings.settings.value.push) {
            disable()
            return
        }
        if (!account.loggedIn) {
            // Die Adresse beim Verteiler bleibt (sie gehört zum Gerät, nicht zum Konto); der Server bekommt sie erst nach
            // der nächsten Anmeldung.
            _state.value = State(Status.SIGNED_OUT)
            return
        }
        val current = currentDistributor()
        val all = distributors()
        val fcmOk = fcm.available()
        lastSeen = all.sorted() to fcmOk
        when (PushRoute.choose(current != null || all.isNotEmpty(), unifiedPushFailed, fcmOk)) {
            Via.UNIFIED_PUSH -> when {
                current != null -> if (retryUnifiedPush) registerUnifiedPush() else _state.value = State(Status.FAILED, Via.UNIFIED_PUSH)
                all.size == 1 -> choose(all.single())
                else -> _state.value = State(Status.CHOOSE_DISTRIBUTOR, Via.UNIFIED_PUSH)
            }
            Via.FCM -> {
                startFcm()
                // Verteiler installiert, aber die Anmeldung schlug fehl: leise weiter versuchen; klappt es, hat er Vorrang.
                if (current != null && retryUnifiedPush) bestEffort { UnifiedPush.register(context, INSTANCE, MESSAGE_FOR_DISTRIBUTOR) }
            }
            Via.NONE -> {
                _state.value = State(Status.NO_DISTRIBUTOR)
                // Eine Adresse von früher erreicht das Gerät nicht mehr (Play-Dienste weg oder abgeschaltet, Verteiler
                // deinstalliert): beim Server austragen, sonst schickte er weiter ins Leere.
                if (endpoint != null || prefs.getString(KEY_SERVER_ENDPOINT, null) != null) {
                    scope.launch {
                        unregisterAtServer()
                        saveEndpoint(null, null)
                    }
                }
            }
        }
    }

    /**
     * Zurück in der App: Hat sich seit der letzten Wahl etwas geändert (Verteiler installiert/entfernt, Play-Dienste)? Dann
     * neu wählen. Ein neu installierter Verteiler bekommt eine frische Chance, auch wenn der alte abgelehnt hatte. Hing die
     * Einrichtung noch (etwa weil ntfy nach der Installation erst einmal geöffnet werden musste), wird sie neu angestoßen.
     */
    private suspend fun recheck() {
        if (!settings.settings.value.push || !account.loggedIn) return
        val before = lastSeen ?: return
        val seen = withContext(Dispatchers.IO) { distributors().sorted() to fcm.available() }
        val pending = _state.value.status == Status.REGISTERING || _state.value.status == Status.FAILED
        if (seen == before && !pending) return
        if (seen.first != before.first) unifiedPushFailed = false
        sync()
    }

    /** Von Hand erneut versuchen (Tippen auf „fehlgeschlagen“). */
    fun retry() {
        unifiedPushFailed = false
        registeredKey = null
        sync()
    }

    /** Installierte Verteiler (Paketnamen), z. B. ntfy – ohne die App selbst (sie bringt keinen eigenen mit). */
    fun distributors(): List<String> = runCatching { UnifiedPush.getDistributors(context) }.getOrDefault(emptyList())
        .filter { it != context.packageName }

    /** Name eines Verteilers für die Anzeige. */
    @Suppress("DEPRECATION") // ApplicationInfoFlags erst ab Android 13
    fun distributorLabel(pkg: String): String = runCatching {
        val pm = context.packageManager
        pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)).toString()
    }.getOrDefault(pkg)

    /**
     * Wurde [pkg] seit der Installation (oder nach „Beenden erzwingen“) nie geöffnet? Dann stellt Android ihm keine
     * Anmeldung zu – die Einrichtung hinge ohne Antwort. Die Einstellungen bieten dann „ntfy öffnen“ an.
     */
    fun distributorStopped(pkg: String): Boolean = runCatching {
        context.packageManager.getApplicationInfo(pkg, 0).flags and ApplicationInfo.FLAG_STOPPED != 0
    }.getOrDefault(false)

    /** Startbildschirm des Verteilers (zum einmaligen Öffnen); null, wenn er keinen hat. */
    fun distributorLaunchIntent(pkg: String): Intent? = context.packageManager.getLaunchIntentForPackage(pkg)

    /** Gerade genutzter Verteiler. */
    fun currentDistributor(): String? = runCatching { UnifiedPush.getAckDistributor(context) ?: UnifiedPush.getSavedDistributor(context) }
        .getOrNull()
        ?.takeIf { it != context.packageName }

    /** FCM eingerichtet und nutzbare Play-Dienste da? Fragt den PackageManager – nicht auf dem Haupt-Thread im Takt aufrufen. */
    fun fcmAvailable(): Boolean = fcm.available()

    /** Verteiler wählen (Auswahl in den Einstellungen). */
    fun choose(pkg: String) {
        unifiedPushFailed = false
        bestEffort { UnifiedPush.saveDistributor(context, pkg) }
        registerUnifiedPush()
    }

    private fun registerUnifiedPush() {
        val known = endpoint.takeIf { endpointKind == KIND_UNIFIED_PUSH }
        _state.value = State(if (known != null && registeredKey != null) Status.ACTIVE else Status.REGISTERING, Via.UNIFIED_PUSH)
        // Ein FCM-Token wird nicht mehr gebraucht, sobald der Verteiler eine Adresse liefert (onNewEndpoint); eine schon
        // bekannte Adresse geht gleich an den Server – der Verteiler meldet sich nicht bei jedem Start erneut.
        if (known != null) scope.launch { registerAtServer(known, KIND_UNIFIED_PUSH, Via.UNIFIED_PUSH) }
        runCatching { UnifiedPush.register(context, INSTANCE, MESSAGE_FOR_DISTRIBUTOR) }
            .onFailure {
                Log.w(TAG, "Anmeldung beim Verteiler", it)
                onRegistrationFailed(it.message ?: it.javaClass.simpleName)
            }
    }

    private fun startFcm() {
        val known = endpoint.takeIf { endpointKind == KIND_FCM }
        _state.value = State(if (known != null && registeredKey != null) Status.ACTIVE else Status.REGISTERING, Via.FCM)
        scope.launch {
            try {
                val token = fcm.token()
                if (!FcmConfig.validToken(token)) throw IllegalStateException("Token unbrauchbar")
                // Inzwischen ausgeschaltet oder abgemeldet? Dann nichts mehr anmelden.
                if (!settings.settings.value.push || !account.loggedIn) return@launch
                saveEndpoint(token, KIND_FCM)
                registerAtServer(token, KIND_FCM, Via.FCM)
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.w(TAG, "FCM-Token nicht erhalten: ${e.message}")
                if (_state.value.via == Via.FCM) _state.value = State(Status.FAILED, Via.FCM, e.message)
            }
        }
    }

    /** Push aus: beim Server austragen, beim Verteiler abmelden, ein FCM-Token löschen. */
    private fun disable() {
        _state.value = State(Status.OFF)
        scope.launch {
            unregisterAtServer()
            if (currentDistributor() != null) bestEffort { UnifiedPush.unregister(context, INSTANCE) }
            if (endpointKind == KIND_FCM) fcm.delete()
            saveEndpoint(null, null)
        }
    }

    /**
     * Adresse beim Server anmelden. War vorher eine andere angemeldet (Wechsel ntfy ↔ FCM, neuer Endpoint), wird die alte
     * zuerst ausgetragen – sonst schickte der Server doppelt bzw. ins Leere.
     */
    private suspend fun registerAtServer(address: String, kind: String, via: Via) = serverLock.withLock {
        if (!account.loggedIn || !settings.settings.value.push) return@withLock
        val user = account.user.value?.id ?: return@withLock
        val key = "${api.client.instanceUrl}|$user|$address"
        if (key == registeredKey && System.currentTimeMillis() - registeredAt < REREGISTER_MS) {
            _state.value = State(Status.ACTIVE, via)
            return@withLock
        }
        val previous = prefs.getString(KEY_SERVER_ENDPOINT, null)
        if (previous != null && previous != address) bestEffort { api.unregisterPush(previous) }
        try {
            api.registerPush(kind, address)
            prefs.edit { putString(KEY_SERVER_ENDPOINT, address) }
            registeredKey = key
            registeredAt = System.currentTimeMillis()
            _state.value = State(Status.ACTIVE, via)
            Log.i(TAG, "Push am Server angemeldet ($kind)")
        } catch (e: ApiException) {
            Log.w(TAG, "Anmeldung am Server: ${e.code} ${e.message}")
            _state.value = State(Status.FAILED, via, e.message)
        }
    }

    /** Vor dem Abmelden (AccountManager.beforeLogout) bzw. beim Ausschalten: die Adresse beim Server austragen. */
    private suspend fun unregisterAtServer() = serverLock.withLock {
        val address = prefs.getString(KEY_SERVER_ENDPOINT, null) ?: endpoint ?: return@withLock
        if (account.loggedIn) {
            runCatching { api.unregisterPush(address) }.onFailure { Log.w(TAG, "Austragen am Server: ${it.message}") }
        }
        prefs.edit { remove(KEY_SERVER_ENDPOINT) }
        registeredKey = null
    }

    private fun saveEndpoint(address: String?, kind: String?) {
        prefs.edit {
            if (address == null) remove(KEY_ENDPOINT).remove(KEY_KIND) else putString(KEY_ENDPOINT, address).putString(KEY_KIND, kind)
        }
    }

    // ---------------------------------------------------------------- Ereignisse vom Verteiler (UnifiedPush)

    fun onNewEndpoint(url: String) {
        if (!url.startsWith("https://") && !url.startsWith("http://")) {
            onRegistrationFailed("invalid endpoint")
            return
        }
        unifiedPushFailed = false
        if (!settings.settings.value.push) return
        val hadFcm = endpointKind == KIND_FCM
        saveEndpoint(url, KIND_UNIFIED_PUSH)
        scope.launch {
            registerAtServer(url, KIND_UNIFIED_PUSH, Via.UNIFIED_PUSH)
            // Der Verteiler hat Vorrang: Ein FCM-Token wird nicht mehr gebraucht.
            if (hadFcm) fcm.delete()
        }
    }

    fun onUnregistered() {
        if (endpointKind == KIND_UNIFIED_PUSH) {
            scope.launch {
                unregisterAtServer()
                // Nur, wenn es noch die Adresse des Verteilers ist: sync() unten kann inzwischen FCM angemeldet haben
                // (Token liegt meist schon vor, das Austragen wartet aufs Netz) – dessen Adresse darf nicht mit weg.
                if (endpointKind == KIND_UNIFIED_PUSH) saveEndpoint(null, null)
            }
        }
        if (!settings.settings.value.push) return
        unifiedPushFailed = true
        sync(retryUnifiedPush = false)
    }

    fun onRegistrationFailed(reason: String) {
        Log.w(TAG, "Verteiler lehnt ab: $reason")
        unifiedPushFailed = true
        // Mit FCM als Ausweg weiter; sonst „fehlgeschlagen“ (erneut beim nächsten Start oder per Tippen).
        sync(retryUnifiedPush = false)
    }

    // ---------------------------------------------------------------- Ereignisse von FCM

    /** Neues Token von FCM (auch nach einer Erneuerung durch Google). */
    fun onFcmToken(token: String) {
        scope.launch {
            // Nur wenn gerade FCM der Weg ist: Mit einem funktionierenden Verteiler bleibt das Token ungenutzt.
            val wanted = settings.settings.value.push && account.loggedIn &&
                withContext(Dispatchers.IO) {
                    val unifiedPush = currentDistributor() != null || distributors().isNotEmpty()
                    PushRoute.choose(unifiedPush, unifiedPushFailed, fcm.available()) == Via.FCM
                }
            if (!wanted) return@launch
            if (!FcmConfig.validToken(token)) return@launch
            saveEndpoint(token, KIND_FCM)
            registerAtServer(token, KIND_FCM, Via.FCM)
        }
    }

    // ---------------------------------------------------------------- Sprache

    /**
     * Sprache für Push-Nachrichten und Mails (`PATCH /users/me/locale`): Der Server übersetzt sie in die gemerkte Sprache
     * des Empfängers. Nur wenn sie abweicht und nur einmal je Nutzer und Sprache (MainActivity lädt das Konto beim Öffnen
     * neu, danach stimmt es).
     */
    private suspend fun reportLocale(userId: String?, serverLocale: String?) {
        if (userId == null || !account.loggedIn) return
        val lang = Strings.serverLanguage
        if (serverLocale == lang) return
        val key = "$userId:$lang"
        if (key == localeSent) return
        localeSent = key
        runCatching { api.setLocale(lang) }.onFailure { localeSent = null }
    }

    companion object {
        private const val TAG = "MeshTubePush"
        private const val PREFS = "push"
        private const val KEY_ENDPOINT = "endpoint"
        private const val KEY_KIND = "kind"

        /** Beim Server angemeldete Adresse (für das Austragen beim Abmelden). */
        private const val KEY_SERVER_ENDPOINT = "server_endpoint"
        private const val KIND_UNIFIED_PUSH = "unifiedpush"
        private const val KIND_FCM = "fcm"

        /** Wie bei der alten App (UnifiedPush.register(context) = „default“): Der Verteiler behält dieselbe Adresse. */
        const val INSTANCE = "default"
        private const val MESSAGE_FOR_DISTRIBUTOR = "MeshTube"

        /** Dieselbe Anmeldung frühestens nach so langer Zeit erneut schicken (Start + Endpoint kurz hintereinander). */
        private const val REREGISTER_MS = 60_000L

        const val NTFY_PACKAGE = "io.heckel.ntfy"
    }
}
