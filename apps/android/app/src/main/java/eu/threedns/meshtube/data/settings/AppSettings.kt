package eu.threedns.meshtube.data.settings

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.intPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.Json

private val Context.settingsStore: DataStore<Preferences> by preferencesDataStore(name = "settings")

/** Design: dem System folgen, immer hell, immer dunkel. */
object ThemeMode {
    const val SYSTEM = 0
    const val LIGHT = 1
    const val DARK = 2
}

/** Höchste Auflösung, bis zu der der Player wählt; [AUTO] = so gut es die Leitung hergibt. */
object VideoQuality {
    const val AUTO = 0
    val OPTIONS = listOf(AUTO, 1080, 720, 480, 360)
}

/**
 * Einstellungen der App, die nur auf diesem Gerät gelten (wie bei MeshUp in einer eigenen DataStore-Datei). Was der
 * Server pro Konto speichert (Warnschirm, Benachrichtigungsarten, Sprache), liegt NICHT hier, sondern kommt über die API.
 */
data class AppSettings(
    // Darstellung
    val theme: Int = ThemeMode.SYSTEM,
    /** Farben vom System (Material You, ab Android 12) – wahlweise; Standard sind die MeshTube-Farben (Akzent der Instanz). */
    val dynamicColor: Boolean = false,
    /** Eigene Akzentfarbe (ARGB), 0 = Farbe der Instanz. */
    val accentColor: Int = 0,
    // Wiedergabe
    /** Nach dem Ende das nächste Video starten (Warteschlange → Kanal → Empfehlung). */
    val autoplayNext: Boolean = true,
    /** Höchste Qualität im WLAN bzw. im Mobilnetz ([VideoQuality]). */
    val qualityWifi: Int = VideoQuality.AUTO,
    val qualityMobile: Int = VideoQuality.AUTO,
    /** Ton läuft weiter, wenn die App verlassen oder der Bildschirm ausgeschaltet wird. */
    val backgroundPlayback: Boolean = true,
    /** Beim Verlassen der App während der Wiedergabe in Bild-im-Bild wechseln. */
    val autoPip: Boolean = true,
    /** An der gemerkten Stelle weiterschauen. */
    val resumePlayback: Boolean = true,
    /** Offline-Videos nur über ein nicht getaktetes Netz (WLAN) laden. */
    val offlineWifiOnly: Boolean = true,
    /** Untertitel standardmäßig einblenden, sofern das Video welche hat. */
    val captions: Boolean = false,
    /** Shorts starten stumm (zuletzt gewählter Zustand im Shorts-Feed). */
    val shortsMuted: Boolean = false,
    // Daten
    /** Animierte Vorschauen in Listen (kosten Daten). */
    val animatedPreviews: Boolean = true,
    /** Gemerkte Suchen vorschlagen. */
    val searchHistory: Boolean = true,
    // Benachrichtigungen
    /** Push-Benachrichtigungen vom Server (UnifiedPush oder FCM). */
    val push: Boolean = true,
)

class SettingsRepository(private val context: Context, scope: CoroutineScope) {
    private val store = context.settingsStore

    private object Keys {
        val theme = intPreferencesKey("theme")
        val dynamicColor = booleanPreferencesKey("dynamic_color")
        val accentColor = intPreferencesKey("accent_color")
        val autoplayNext = booleanPreferencesKey("autoplay_next")
        val qualityWifi = intPreferencesKey("quality_wifi")
        val qualityMobile = intPreferencesKey("quality_mobile")
        val backgroundPlayback = booleanPreferencesKey("background_playback")
        val autoPip = booleanPreferencesKey("auto_pip")
        val resumePlayback = booleanPreferencesKey("resume_playback")
        val offlineWifiOnly = booleanPreferencesKey("offline_wifi_only")
        val captions = booleanPreferencesKey("captions")
        val shortsMuted = booleanPreferencesKey("shorts_muted")
        val animatedPreviews = booleanPreferencesKey("animated_previews")
        val searchHistory = booleanPreferencesKey("search_history")
        val push = booleanPreferencesKey("push")
        val recentSearches = stringPreferencesKey("recent_searches")
    }

    private fun Preferences.toSettings() = AppSettings(
        theme = this[Keys.theme] ?: ThemeMode.SYSTEM,
        dynamicColor = this[Keys.dynamicColor] ?: false,
        accentColor = this[Keys.accentColor] ?: 0,
        autoplayNext = this[Keys.autoplayNext] ?: true,
        qualityWifi = this[Keys.qualityWifi] ?: VideoQuality.AUTO,
        qualityMobile = this[Keys.qualityMobile] ?: VideoQuality.AUTO,
        backgroundPlayback = this[Keys.backgroundPlayback] ?: true,
        autoPip = this[Keys.autoPip] ?: true,
        resumePlayback = this[Keys.resumePlayback] ?: true,
        offlineWifiOnly = this[Keys.offlineWifiOnly] ?: true,
        captions = this[Keys.captions] ?: false,
        shortsMuted = this[Keys.shortsMuted] ?: false,
        animatedPreviews = this[Keys.animatedPreviews] ?: true,
        searchHistory = this[Keys.searchHistory] ?: true,
        push = this[Keys.push] ?: true,
    )

    /** Beim Start einmal synchron gelesen: Das erste Bild soll schon im richtigen Design erscheinen (kein Aufblitzen). */
    val settings: StateFlow<AppSettings> = store.data
        .map { it.toSettings() }
        .stateIn(scope, SharingStarted.Eagerly, runBlocking { store.data.first().toSettings() })

    private val listSerializer = ListSerializer(String.serializer())

    /** Zuletzt gesuchte Begriffe, neueste zuerst (höchstens [MAX_RECENT]). */
    val recentSearches: StateFlow<List<String>> = store.data
        .map { prefs -> prefs[Keys.recentSearches]?.let { runCatching { Json.decodeFromString(listSerializer, it) }.getOrNull() }.orEmpty() }
        .stateIn(scope, SharingStarted.Eagerly, emptyList())

    suspend fun setTheme(mode: Int) = store.edit { it[Keys.theme] = mode }
    suspend fun setDynamicColor(on: Boolean) = store.edit { it[Keys.dynamicColor] = on }
    suspend fun setAccentColor(argb: Int) = store.edit { it[Keys.accentColor] = argb }
    suspend fun setAutoplayNext(on: Boolean) = store.edit { it[Keys.autoplayNext] = on }
    suspend fun setQualityWifi(height: Int) = store.edit { it[Keys.qualityWifi] = height }
    suspend fun setQualityMobile(height: Int) = store.edit { it[Keys.qualityMobile] = height }
    suspend fun setBackgroundPlayback(on: Boolean) = store.edit { it[Keys.backgroundPlayback] = on }
    suspend fun setAutoPip(on: Boolean) = store.edit { it[Keys.autoPip] = on }
    suspend fun setResumePlayback(on: Boolean) = store.edit { it[Keys.resumePlayback] = on }
    suspend fun setOfflineWifiOnly(on: Boolean) = store.edit { it[Keys.offlineWifiOnly] = on }
    suspend fun setCaptions(on: Boolean) = store.edit { it[Keys.captions] = on }
    suspend fun setShortsMuted(on: Boolean) = store.edit { it[Keys.shortsMuted] = on }
    suspend fun setAnimatedPreviews(on: Boolean) = store.edit { it[Keys.animatedPreviews] = on }
    suspend fun setPush(on: Boolean) = store.edit { it[Keys.push] = on }

    suspend fun setSearchHistory(on: Boolean) = store.edit {
        it[Keys.searchHistory] = on
        if (!on) it.remove(Keys.recentSearches)
    }

    /** Erfolgreiche Suche merken (vorne, ohne Dubletten), sofern „Suchverlauf“ an ist. */
    suspend fun addRecentSearch(query: String) {
        val q = query.trim().take(100)
        if (q.isEmpty() || !settings.value.searchHistory) return
        store.edit { prefs ->
            val list = prefs[Keys.recentSearches]?.let { runCatching { Json.decodeFromString(listSerializer, it) }.getOrNull() }.orEmpty()
            val next = (listOf(q) + list.filterNot { it.equals(q, ignoreCase = true) }).take(MAX_RECENT)
            prefs[Keys.recentSearches] = Json.encodeToString(listSerializer, next)
        }
    }

    suspend fun removeRecentSearch(query: String) = store.edit { prefs ->
        val list = prefs[Keys.recentSearches]?.let { runCatching { Json.decodeFromString(listSerializer, it) }.getOrNull() }.orEmpty()
        prefs[Keys.recentSearches] = Json.encodeToString(listSerializer, list.filterNot { it == query })
    }

    suspend fun clearRecentSearches() = store.edit { it.remove(Keys.recentSearches) }

    companion object {
        const val MAX_RECENT = 12
    }
}
