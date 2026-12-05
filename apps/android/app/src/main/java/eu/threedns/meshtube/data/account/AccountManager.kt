package eu.threedns.meshtube.data.account

import android.content.Context
import android.util.Base64
import android.util.Log
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.ApiException
import eu.threedns.meshtube.data.api.AuthResponse
import eu.threedns.meshtube.data.api.InstanceConfig
import eu.threedns.meshtube.data.api.MeshTubeApi
import eu.threedns.meshtube.data.api.PublicUser
import eu.threedns.meshtube.data.api.RegisterBody
import eu.threedns.meshtube.data.session.SessionStore
import eu.threedns.meshtube.util.Strings
import eu.threedns.meshtube.util.bestEffort
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.launch
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.security.MessageDigest
import java.security.SecureRandom

/**
 * Wer ist angemeldet, bei welcher Instanz, und was kann sie? Alles Konto-Bezogene läuft hier durch: Instanz wählen,
 * anmelden (Passwort, SSO, Zahlencode), abmelden, Konto neu laden. Andere Teile (Push, Startseite) hängen sich an
 * [user] bzw. [loginEvents].
 */
class AccountManager(
    private val context: Context,
    private val session: SessionStore,
    private val api: MeshTubeApi,
    private val scope: CoroutineScope,
) {
    /** Instanz-Konfiguration (zwischengespeichert, beim Start und nach dem Wechsel frisch geladen). */
    val config: StateFlow<InstanceConfig?> = session.session
        .map { it.configJson }
        .distinctUntilChanged()
        .map { json -> json?.let { runCatching { api.client.json.decodeFromString(InstanceConfig.serializer(), it) }.getOrNull() } }
        .stateIn(scope, SharingStarted.Eagerly, parseConfig(session.session.value.configJson))

    /** Eigenes Konto; null = nicht angemeldet. */
    val user: StateFlow<PublicUser?> = session.session
        .map { if (it.token.isNullOrEmpty()) null else it.userJson }
        .distinctUntilChanged()
        .map { json -> json?.let { runCatching { api.client.json.decodeFromString(PublicUser.serializer(), it) }.getOrNull() } }
        .stateIn(scope, SharingStarted.Eagerly, initialUser())

    val loggedIn: Boolean get() = session.session.value.loggedIn

    /** Wechselt nach jeder erfolgreichen Anmeldung (Push meldet sich daran neu an). */
    private val _loginCount = MutableStateFlow(0)
    val loginEvents: StateFlow<Int> = _loginCount.asStateFlow()

    /** Läuft gerade ein Abmelden, Push räumt seine Registrierung davor ab ([PushHook]). */
    @Volatile
    var beforeLogout: suspend () -> Unit = {}

    /**
     * Verifier des laufenden SSO-Starts (bleibt in der App; der Browser sieht nur die Challenge). In den Preferences,
     * weil Android den Prozess beenden darf, während der Browser vorn ist.
     */
    private var oidcVerifier: String?
        get() = context.getSharedPreferences(OIDC_PREFS, Context.MODE_PRIVATE).getString("verifier", null)
        set(value) {
            context.getSharedPreferences(OIDC_PREFS, Context.MODE_PRIVATE).edit().apply {
                if (value == null) remove("verifier") else putString("verifier", value)
            }.apply()
        }

    init {
        scope.launch {
            api.client.unauthorized.collect {
                // Eine Anfrage mit Token kam als 401 zurück: noch einmal ausdrücklich nachfragen, bevor abgemeldet wird
                // (eine einzelne Route kann 401 auch aus anderem Grund liefern).
                runCatching { api.meRaw() }.onFailure { e ->
                    if (e is ApiException && e.isUnauthorized) {
                        Log.i(TAG, "Sitzung abgelaufen – abgemeldet")
                        session.logout()
                    }
                }
            }
        }
    }

    private fun parseConfig(json: String?): InstanceConfig? =
        json?.let { runCatching { api.client.json.decodeFromString(InstanceConfig.serializer(), it) }.getOrNull() }

    private fun initialUser(): PublicUser? {
        val s = session.session.value
        if (s.token.isNullOrEmpty()) return null
        return s.userJson?.let { runCatching { api.client.json.decodeFromString(PublicUser.serializer(), it) }.getOrNull() }
    }

    /**
     * Instanz prüfen und übernehmen: „meshtube.eu“ → „https://meshtube.eu“. Erst `/instance/config` (muss `auth`
     * enthalten, sonst ist es keine MeshTube-Instanz), dann merken. Die alte Anmeldung gilt nur für die alte Instanz.
     */
    suspend fun selectInstance(input: String): Result<InstanceConfig> = runCatching {
        val url = normalizeInstanceUrl(input) ?: throw ApiException(0, "BAD_URL", Strings.get(R.string.onboarding_error_url))
        val previous = session.session.value
        // Vorläufig setzen, damit die Anfrage an die neue Adresse geht; schlägt sie fehl, zurück.
        session.setInstance(url, null)
        try {
            val raw = api.instanceConfigRaw()
            val obj = api.client.json.parseToJsonElement(raw)
            if (obj !is kotlinx.serialization.json.JsonObject || !obj.containsKey("auth")) {
                throw ApiException(200, "NOT_MESHTUBE", Strings.get(R.string.onboarding_error_not_meshtube))
            }
            val config = api.client.decode(InstanceConfig.serializer(), raw)
            session.setConfig(raw)
            config
        } catch (e: Exception) {
            if (previous.instanceUrl != null && previous.instanceUrl != url) {
                session.setInstance(previous.instanceUrl, previous.configJson)
                if (previous.token != null) session.login(previous.token, previous.userJson)
            } else if (previous.instanceUrl == null) {
                session.forgetInstance()
            }
            throw e
        }
    }

    /** Konfiguration und eigenes Konto frisch laden (beim Start, nach Rückkehr in die App). Ohne Netz: still. */
    suspend fun refresh() {
        if (!session.session.value.hasInstance) return
        bestEffort { session.setConfig(api.instanceConfigRaw()) }
        if (session.session.value.token == null) return
        runCatching { session.setUser(api.meRaw()) }.onFailure { e ->
            if (e is ApiException && e.isUnauthorized) session.logout()
        }
    }

    suspend fun login(identifier: String, password: String): PublicUser = complete(api.login(identifier, password))

    suspend fun register(body: RegisterBody): PublicUser = complete(api.register(body))

    /** Sitzung übernehmen (Passwort, SSO-Austausch, Zahlencode). */
    suspend fun complete(auth: AuthResponse): PublicUser {
        val userJson = api.client.json.encodeToString(PublicUser.serializer(), auth.user)
        session.login(auth.sessionToken, userJson)
        _loginCount.value++
        // Sprache für Push und Mails an den Server melden (nur wenn sie abweicht).
        val lang = Strings.serverLanguage
        if (auth.user.locale != lang) scope.launch(Dispatchers.IO) { bestEffort { api.setLocale(lang) } }
        return auth.user
    }

    /**
     * Token aus `meshtube://auth/callback?token=` (alter SSO-Weg des Servers): gegen /auth/me prüfen. Klappt das nicht,
     * gilt wieder die vorige Sitzung – ein untergeschobenes, ungültiges Token darf niemanden abmelden.
     */
    private suspend fun adoptToken(token: String): PublicUser {
        val previous = session.session.value
        session.login(token, null)
        val raw = try {
            api.meRaw()
        } catch (e: Exception) {
            val oldToken = previous.token
            if (oldToken != null) session.login(oldToken, previous.userJson) else session.logout()
            throw e
        }
        session.setUser(raw)
        _loginCount.value++
        return api.client.decode(PublicUser.serializer(), raw)
    }

    /**
     * Adresse für die SSO-Anmeldung im Browser. Wie PKCE: Die App erzeugt ein Geheimnis ([oidcVerifier]), der Server
     * sieht nur dessen SHA-256. Der Rücksprung `meshtube://auth/callback?code=…` nützt einer fremden App, die das Schema
     * abfängt, deshalb nichts – den Code löst nur ein, wer den Verifier kennt.
     */
    fun startOidc(): String {
        val bytes = ByteArray(32).also { SecureRandom().nextBytes(it) }
        val verifier = Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)
        oidcVerifier = verifier
        val challenge = Base64.encodeToString(
            MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.US_ASCII)),
            Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP,
        )
        return api.oidcLoginUrl(challenge)
    }

    /**
     * Rücksprung aus dem Browser: `?code=` (neu, mit Verifier), `?token=` (alter Weg des Servers) oder `?error=` (Code
     * wie oidc_failed, banned, email_collision …).
     */
    suspend fun finishOidc(code: String?, token: String?, error: String? = null): PublicUser {
        if (!error.isNullOrEmpty()) {
            oidcVerifier = null
            val text = when (error) {
                "banned" -> R.string.auth_error_sso_banned
                "oidc_no_email" -> R.string.auth_error_sso_no_email
                "email_collision" -> R.string.auth_error_sso_email_collision
                "auth_method_disabled" -> R.string.auth_error_sso_disabled
                "oidc_expired" -> R.string.auth_error_sso_restart
                else -> R.string.auth_error_sso_failed
            }
            throw ApiException(400, error.uppercase(), Strings.get(text))
        }
        if (!code.isNullOrEmpty()) {
            val verifier = oidcVerifier ?: throw ApiException(400, "NO_VERIFIER", Strings.get(R.string.auth_error_sso_restart))
            oidcVerifier = null
            return complete(api.exchangeAppCode(code, verifier))
        }
        // `?token=` NUR, wenn diese App gerade selbst eine SSO-Anmeldung begonnen hat: Den Link kann jede Webseite und
        // jede App auslösen – sonst schöbe sie ihr Token unter (stille Anmeldung in einem fremden Konto) oder meldete mit
        // einem ungültigen ab. Die App schickt immer eine Challenge, der Server antwortet also mit `?code=`; der alte Weg
        // bleibt nur für Server, die das noch nicht können.
        if (!token.isNullOrEmpty() && oidcVerifier != null) {
            oidcVerifier = null
            return adoptToken(token)
        }
        throw ApiException(400, "NO_CODE", Strings.get(R.string.auth_error_sso_restart))
    }

    /** Abmelden: Push-Registrierung zuerst abräumen (sie bliebe sonst beim Konto), dann die Sitzung beenden. */
    suspend fun logout() {
        bestEffort { beforeLogout() }
        bestEffort { api.logout() }
        session.logout()
    }

    /** Instanz wechseln: abmelden und zurück zum Onboarding. */
    suspend fun forgetInstance() {
        if (loggedIn) logout()
        session.forgetInstance()
    }

    /**
     * Seite der Instanz im Browser öffnen, angemeldet als derselbe Nutzer (Studio, Verwaltung): Der Server gibt einen
     * einmaligen Link aus, der die Browser-Sitzung setzt und auf [path] weiterleitet. Ohne Anmeldung oder auf alten
     * Servern ohne diesen Endpunkt die normale Seite.
     */
    suspend fun browserUrl(path: String): String {
        val plain = api.client.pageUrl(path)
        if (!loggedIn) return plain
        return runCatching { api.webSession(path).url }.getOrDefault(plain)
    }

    companion object {
        private const val TAG = "MeshTube"
        private const val OIDC_PREFS = "oidc"

        /** „meshtube.eu“, „https://meshtube.eu/“, „http://10.4.0.2:3000“ → Basis ohne Pfad und Schrägstrich. */
        fun normalizeInstanceUrl(input: String): String? {
            var s = input.trim()
            if (s.isEmpty()) return null
            if (!s.contains("://")) s = "https://$s"
            val url = s.toHttpUrlOrNull() ?: return null
            if (url.scheme != "https" && url.scheme != "http") return null
            val port = if ((url.scheme == "https" && url.port == 443) || (url.scheme == "http" && url.port == 80)) "" else ":${url.port}"
            return "${url.scheme}://${url.host}$port"
        }

        /** Liegt die Instanz im lokalen Netz (Android 17 fragt dann nach der Erlaubnis „Geräte im lokalen Netzwerk“)? */
        fun isLocalNetwork(url: String): Boolean {
            val host = url.toHttpUrlOrNull()?.host ?: return false
            if (host == "localhost" || host.endsWith(".local") || host.endsWith(".lan") || host.endsWith(".home.arpa")) return true
            val parts = host.split('.').mapNotNull { it.toIntOrNull() }
            if (parts.size != 4) return false
            return parts[0] == 10 || parts[0] == 127 || (parts[0] == 192 && parts[1] == 168) ||
                (parts[0] == 172 && parts[1] in 16..31) || (parts[0] == 169 && parts[1] == 254)
        }
    }
}
