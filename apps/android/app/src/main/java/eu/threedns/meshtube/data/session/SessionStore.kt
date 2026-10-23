package eu.threedns.meshtube.data.session

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.runBlocking

private val Context.sessionStore: DataStore<Preferences> by preferencesDataStore(name = "session")

/**
 * Gewählte Instanz und Anmeldung. Die App ist instanz-agnostisch: [instanceUrl] ist die Basis jeder Anfrage
 * (`https://meshtube.eu`, ohne Schrägstrich am Ende), [token] der Session-Token, den der Server mit
 * `returnToken: true` im Body liefert und überall als `Authorization: Bearer` annimmt.
 */
data class Session(
    val instanceUrl: String?,
    val token: String?,
    /** Zuletzt bekanntes eigenes Konto (JSON von /auth/me) — für einen Start ohne Netz. */
    val userJson: String?,
    /** Zuletzt bekannte Instanz-Konfiguration (JSON von /instance/config) — Name, Akzentfarbe, Anmeldewege. */
    val configJson: String?,
) {
    val hasInstance: Boolean get() = !instanceUrl.isNullOrEmpty()
    val loggedIn: Boolean get() = hasInstance && !token.isNullOrEmpty()
}

class SessionStore(private val context: Context, scope: CoroutineScope) {
    private val store = context.sessionStore

    private object Keys {
        val instanceUrl = stringPreferencesKey("instance_url")
        val token = stringPreferencesKey("token")
        val user = stringPreferencesKey("user")
        val config = stringPreferencesKey("config")
    }

    private fun Preferences.toSession() = Session(this[Keys.instanceUrl], this[Keys.token], this[Keys.user], this[Keys.config])

    init {
        // Vor dem ersten Lesen: Anmeldung der alten Capacitor-App übernehmen (einmalig, siehe LegacyMigration).
        runBlocking { LegacyMigration.run(context, this@SessionStore) }
    }

    val session: StateFlow<Session> = store.data
        .map { it.toSession() }
        // Beim Start einmal synchron lesen: Das erste Bild soll schon wissen, ob Onboarding oder Startseite kommt —
        // sonst blitzt das Onboarding kurz auf. DataStore liest eine kleine Datei, das kostet wenige Millisekunden.
        .stateIn(scope, SharingStarted.Eagerly, runBlocking { store.data.first().toSession() })

    /** Neue Instanz gewählt: Anmeldung und Zwischenstände der alten gehören nicht dazu. */
    suspend fun setInstance(url: String, configJson: String?) = store.edit {
        if (it[Keys.instanceUrl] != url) {
            it.remove(Keys.token)
            it.remove(Keys.user)
        }
        it[Keys.instanceUrl] = url
        if (configJson != null) it[Keys.config] = configJson else it.remove(Keys.config)
    }

    suspend fun setConfig(configJson: String) = store.edit { it[Keys.config] = configJson }

    suspend fun login(token: String, userJson: String?) = store.edit {
        it[Keys.token] = token
        if (userJson != null) it[Keys.user] = userJson else it.remove(Keys.user)
    }

    suspend fun setUser(userJson: String) = store.edit { it[Keys.user] = userJson }

    suspend fun logout() = store.edit {
        it.remove(Keys.token)
        it.remove(Keys.user)
    }

    /** Instanz ganz vergessen (zurück zum Onboarding). */
    suspend fun forgetInstance() = store.edit { it.clear() }

    /** Nur für [LegacyMigration]: Stand vor dem ersten Lesen setzen. */
    internal suspend fun importLegacy(instanceUrl: String, token: String?) = store.edit {
        if (it[Keys.instanceUrl] != null) return@edit
        it[Keys.instanceUrl] = instanceUrl
        if (!token.isNullOrEmpty()) it[Keys.token] = token
    }

    internal suspend fun isEmpty(): Boolean = store.data.first()[Keys.instanceUrl] == null
}
