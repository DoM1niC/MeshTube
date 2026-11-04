package eu.threedns.meshtube.data.api

import kotlinx.serialization.EncodeDefault
import kotlinx.serialization.Serializable

/*
 * Konto, Instanz, Upload und Livechat – Feld für Feld wie packages/shared/src/index.ts.
 */

@Serializable
data class LegalItem(val text: String = "", val url: String = "")

@Serializable
data class LegalInfo(
    val imprint: LegalItem = LegalItem(),
    val privacy: LegalItem = LegalItem(),
    val terms: LegalItem = LegalItem(),
    val contact: LegalItem = LegalItem(),
)

@Serializable
data class AuthMethods(val local: Boolean = true, val oidc: Boolean = false)

/** GET /instance/config – was die Instanz kann und wie sie aussieht. */
@Serializable
data class InstanceConfig(
    val instanceName: String = "MeshTube",
    val instanceDescription: String = "",
    /** „#rrggbb“ – Akzentfarbe der Instanz (Admin → Einstellungen). */
    val accentColor: String = "#e11d48",
    val registrationMode: String = "open",
    val auth: AuthMethods = AuthMethods(),
    val livestreaming: Boolean = false,
    /** 'hide' | 'blur' | 'warn' | 'show' – Warnschirm für sensible Inhalte, solange das Konto nichts anderes sagt. */
    val sensitiveDefaultPolicy: String = "warn",
    /** '' = Medien von der Instanz selbst, sonst eigene Medien-Domain (dorthin geht der Bearer ebenfalls). */
    val mediaBaseUrl: String = "",
    val shortMaxSeconds: Int? = null,
    val legal: LegalInfo = LegalInfo(),
) {
    val registrationOpen: Boolean get() = registrationMode == "open"

    /** Akzentfarbe als ARGB (fällt bei Unsinn auf das MeshTube-Rot zurück). */
    val accentArgb: Int
        get() = runCatching { android.graphics.Color.parseColor(accentColor) }.getOrDefault(0xFFE11D48.toInt())
}

@Serializable
data class SensitivePrefs(val default: String? = null, val violent: String? = null, val sexual: String? = null)

/** Das eigene Konto (GET /auth/me). */
@Serializable
data class PublicUser(
    val id: String,
    val email: String = "",
    val username: String? = null,
    val displayName: String,
    val avatarUrl: String? = null,
    /** 'admin' | 'moderator' | 'user' */
    val role: String = "user",
    /** 'local' | 'oidc' */
    val authProvider: String = "local",
    val sensitivePrefs: SensitivePrefs? = null,
    val locale: String? = null,
) {
    val isAdmin: Boolean get() = role == "admin"
    val isModerator: Boolean get() = role == "admin" || role == "moderator"
    val isLocal: Boolean get() = authProvider == "local"
}

@Serializable
data class AuthResponse(val user: PublicUser, val sessionToken: String)

@Serializable
data class LoginBody(
    val identifier: String,
    val password: String,
    /** Immer senden: Ohne liefert der Server nur das Cookie, die App braucht den Token im Body. */
    @EncodeDefault val returnToken: Boolean = true,
)

@Serializable
data class RegisterBody(
    val email: String,
    val username: String? = null,
    val password: String,
    val displayName: String,
    @EncodeDefault val returnToken: Boolean = true,
)

@Serializable
data class EmailBody(val email: String)

@Serializable
data class PasswordResetResult(val ok: Boolean = true, val mailAvailable: Boolean = false)

/** POST /auth/app/exchange – Code aus dem SSO-Rücksprung gegen eine Sitzung (PKCE-artig, verifier bleibt in der App). */
@Serializable
data class AppExchangeBody(val code: String, val verifier: String)

/** POST /auth/web-session – einmaliger Link, der den Browser (Custom Tab) mit derselben Person anmeldet. */
@Serializable
data class WebSessionBody(val next: String? = null)

@Serializable
data class WebSessionLink(val url: String)

@Serializable
data class DisplayNameBody(val displayName: String)

@Serializable
data class PasswordChangeBody(val currentPassword: String, val newPassword: String)

@Serializable
data class LocaleBody(val locale: String)

@Serializable
data class LocaleResult(val locale: String? = null)

@Serializable
data class SensitivePrefsResult(val sensitivePrefs: SensitivePrefs? = null)

@Serializable
data class ImageUrl(val url: String)

// ---------------------------------------------------------------- Anmeldung per Zahlencode

@Serializable
data class DeviceStartBody(val deviceName: String? = null)

@Serializable
data class DeviceStart(
    val deviceCode: String,
    /** „1234-5678“ */
    val userCode: String,
    val verificationUrl: String,
    val verificationUrlComplete: String,
    val expiresIn: Int = 600,
    val interval: Int = 5,
)

@Serializable
data class DeviceTokenBody(val deviceCode: String)

@Serializable
data class DevicePending(val status: String = "pending")

@Serializable
data class DeviceLoginInfo(val userCode: String, val deviceName: String = "", val expiresAt: Long = 0)

@Serializable
data class CastScreenRef(val id: String, val name: String = "")

@Serializable
data class CastLinkCode(val code: String, val screen: CastScreenRef)

// ---------------------------------------------------------------- Privatsphäre

@Serializable
data class HiddenFeed(val categories: List<CategoryRef> = emptyList(), val tags: List<String> = emptyList())

@Serializable
data class HiddenFeedBody(val kind: String, val value: String)

@Serializable
data class BlockedChannel(val kind: String, val id: String, val handle: String, val name: String, val avatarUrl: String? = null)

@Serializable
data class BlockChannelBody(val channelId: String? = null, val remoteActorId: String? = null)

@Serializable
data class PushEndpointBody(val endpoint: String)

@Serializable
data class PushStatus(val active: Boolean = false)

// ---------------------------------------------------------------- Upload

@Serializable
data class Quota(
    val quotaBytes: Long = -1,
    val dailyQuotaBytes: Long = -1,
    val usedBytes: Long = 0,
    val dailyUsedBytes: Long = 0,
    val maxUploadBytes: Long = 0,
)

@Serializable
data class CreateVideoBody(
    val channelId: String,
    val filename: String,
    val title: String? = null,
    val shortPreference: String? = null,
    val sensitiveType: String? = null,
)

/** PATCH /videos/:id – nur gesetzte Felder werden geändert. */
@Serializable
data class UpdateVideoBody(
    val title: String? = null,
    val description: String? = null,
    val visibility: String? = null,
    val tags: List<String>? = null,
    val publishedAt: Long? = null,
    val categoryId: String? = null,
    val shortPreference: String? = null,
    val sensitiveType: String? = null,
    val downloadEnabled: Boolean? = null,
)

@Serializable
data class ImportBody(val channelId: String, val url: String)

@Serializable
data class TranscodeProgress(val status: String, val progress: Double = 0.0)

// ---------------------------------------------------------------- Live

@Serializable
data class LiveStatus(
    val status: String = "offline",
    val viewers: Long = 0,
    val locked: Boolean = false,
    /** Gnadenfrist (siehe [LiveStream.reconnecting]); fehlt das Feld (ältere Server), false. */
    val reconnecting: Boolean = false,
)

@Serializable
data class UnlockBody(val password: String)

@Serializable
data class Emote(val code: String, val url: String)

// ---------------------------------------------------------------- Livechat (WebSocket)

@Serializable
data class ChatMessage(
    val id: String,
    val userId: String,
    val displayName: String,
    val color: String = "#888888",
    /** 'streamer' | 'moderator' | 'admin' | 'user' | 'guest' */
    val role: String = "user",
    val text: String,
    val createdAt: Long = 0,
    val reactions: Map<String, Int> = emptyMap(),
    val myReaction: String? = null,
)

@Serializable
data class ChatMember(
    val userId: String,
    val displayName: String,
    val color: String = "#888888",
    val role: String = "user",
    val avatarUrl: String? = null,
)

@Serializable
data class ChatWhisper(
    val id: String,
    val fromUserId: String,
    val fromDisplayName: String,
    val fromColor: String = "#888888",
    val toUserId: String,
    val toDisplayName: String,
    val text: String,
    val createdAt: Long = 0,
)
