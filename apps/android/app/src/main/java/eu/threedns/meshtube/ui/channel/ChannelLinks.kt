package eu.threedns.meshtube.ui.channel

import androidx.annotation.StringRes
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Chat
import androidx.compose.material.icons.automirrored.outlined.Send
import androidx.compose.material.icons.outlined.Code
import androidx.compose.material.icons.outlined.Email
import androidx.compose.material.icons.outlined.Groups
import androidx.compose.material.icons.outlined.Language
import androidx.compose.material.icons.outlined.Link
import androidx.compose.material.icons.outlined.MusicNote
import androidx.compose.material.icons.outlined.PhotoCamera
import androidx.compose.material.icons.outlined.Public
import androidx.compose.material.icons.outlined.SmartDisplay
import androidx.compose.material.icons.outlined.Work
import androidx.compose.ui.graphics.vector.ImageVector
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.ChannelLink

/**
 * Links eines Kanals („Über“) wie `#lib/channelLinks.ts` im Web: sicheres Ziel, kurze Anzeige, Plattformname und Symbol.
 * Marken heißen in jeder Sprache gleich (Ressourcen ohne Übersetzung), Allgemeines (Webseite, E-Mail, Sonstiges) nicht.
 */
object ChannelLinks {
    private val HTTP = Regex("^https?://", RegexOption.IGNORE_CASE)

    /**
     * Ziel eines Links: E-Mail → `mailto:`, Matrix-Adressen (`@name:server`, `#raum:server`) → matrix.to, alles andere
     * http(s) – ohne Schema wird `https://` vorangestellt, ein anderes Schema (javascript:, intent:, file:) wird so
     * zum harmlosen Pfad einer https-Adresse und kann nichts ausführen.
     */
    fun href(link: ChannelLink): String {
        val raw = link.url.trim()
        if (link.platform == "email") return if (raw.startsWith("mailto:", ignoreCase = true)) raw else "mailto:$raw"
        if (HTTP.containsMatchIn(raw)) return raw
        if (link.platform == "matrix" && (raw.startsWith("@") || raw.startsWith("#")) && ':' in raw) return "https://matrix.to/#/$raw"
        return "https://" + raw.trimStart('/')
    }

    /** Anzeige: ohne Schema und Schrägstrich am Ende („example.com/kanal“). */
    fun display(link: ChannelLink): String = link.url.trim()
        .replace(HTTP, "")
        .replace(Regex("^mailto:", RegexOption.IGNORE_CASE), "")
        .trimEnd('/')

    /** Name der Plattform als Text-Ressource (bei „other“ mit eigenem Label gilt stattdessen das Label). */
    @StringRes
    fun labelRes(platform: String): Int = when (platform) {
        "website" -> R.string.channel_link_website
        "email" -> R.string.channel_link_email
        "mastodon" -> R.string.channel_link_mastodon
        "matrix" -> R.string.channel_link_matrix
        "peertube" -> R.string.channel_link_peertube
        "x" -> R.string.channel_link_x
        "facebook" -> R.string.channel_link_facebook
        "instagram" -> R.string.channel_link_instagram
        "youtube" -> R.string.channel_link_youtube
        "tiktok" -> R.string.channel_link_tiktok
        "github" -> R.string.channel_link_github
        "telegram" -> R.string.channel_link_telegram
        "discord" -> R.string.channel_link_discord
        "signal" -> R.string.channel_link_signal
        "linkedin" -> R.string.channel_link_linkedin
        else -> R.string.channel_link_other
    }

    /** Symbol je Plattform (ohne Markenlogos – Material kennt keine; daher die Art der Plattform). */
    fun icon(platform: String): ImageVector = when (platform) {
        "website" -> Icons.Outlined.Language
        "email" -> Icons.Outlined.Email
        "mastodon", "peertube" -> Icons.Outlined.Public
        "matrix", "discord", "signal" -> Icons.AutoMirrored.Outlined.Chat
        "telegram" -> Icons.AutoMirrored.Outlined.Send
        "youtube" -> Icons.Outlined.SmartDisplay
        "github" -> Icons.Outlined.Code
        "instagram" -> Icons.Outlined.PhotoCamera
        "tiktok" -> Icons.Outlined.MusicNote
        "linkedin" -> Icons.Outlined.Work
        "x", "facebook" -> Icons.Outlined.Groups
        else -> Icons.Outlined.Link
    }
}
