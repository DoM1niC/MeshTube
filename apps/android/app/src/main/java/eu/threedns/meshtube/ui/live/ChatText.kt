package eu.threedns.meshtube.ui.live

import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.foundation.text.appendInlineContent
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.Placeholder
import androidx.compose.ui.text.PlaceholderVerticalAlign
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.em
import coil3.compose.AsyncImage
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.ui.nav.LocalContainer
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * Emotes der Instanz (`:code:` → Bild), einmal je Instanz geladen und für alle Chats geteilt. Fehlt das Netz, bleibt
 * der Chat ohne Emotes lesbar (die Codes stehen dann als Text da).
 */
object EmoteCache {
    private val mutex = Mutex()
    private var instance: String? = null
    private var emotes: Map<String, String> = emptyMap()

    /** Geladen – auch wenn die Instanz keine Emotes hat (sonst fragte jeder Aufruf erneut). */
    private var loaded = false

    suspend fun load(container: AppContainer): Map<String, String> = mutex.withLock {
        val current = container.apiClient.instanceUrl
        if (instance != current) {
            // Andere Instanz: deren Emotes gelten hier nicht, auch wenn das Laden gleich scheitert.
            instance = current
            emotes = emptyMap()
            loaded = false
        }
        if (!loaded) {
            runCatching { container.api.emotes() }.onSuccess { list ->
                emotes = list.associate { it.code to (container.apiClient.resolve(it.url) ?: it.url) }
                loaded = true
            }
        }
        emotes
    }
}

/** Emotes als Compose-Zustand (leer, bis sie geladen sind – dann zeichnet der Chat neu). */
@Composable
fun rememberEmotes(): Map<String, String> {
    val container = LocalContainer.current
    val emotes by produceState(emptyMap<String, String>(), container) { value = EmoteCache.load(container) }
    return emotes
}

/**
 * Chattext mit Links (antippbar, öffnen den Browser), hervorgehobenen @Erwähnungen und Emotes als Bilder in der Zeile.
 * [prefix] steht davor (Name des Absenders in seiner Farbe), [italic] für /me-Aktionen.
 */
@Composable
fun ChatText(
    text: String,
    emotes: Map<String, String>,
    modifier: Modifier = Modifier,
    prefix: AnnotatedString? = null,
    italic: Boolean = false,
    color: Color = Color.Unspecified,
) {
    val accent = MaterialTheme.colorScheme.primary
    val tokens = remember(text, emotes.keys) { ChatTextParser.parse(text, emotes.keys) }
    val annotated = remember(tokens, prefix, italic, accent) {
        buildAnnotatedString {
            if (prefix != null) append(prefix)
            withStyle(SpanStyle(fontStyle = if (italic) FontStyle.Italic else FontStyle.Normal)) {
                tokens.forEach { token ->
                    when (token) {
                        is ChatToken.Plain -> append(token.text)
                        is ChatToken.Mention -> withStyle(SpanStyle(color = accent, fontWeight = FontWeight.Medium)) { append("@${token.name}") }
                        is ChatToken.Link -> withLink(
                            LinkAnnotation.Url(
                                token.url,
                                TextLinkStyles(SpanStyle(color = accent, textDecoration = TextDecoration.Underline)),
                            ),
                        ) { append(token.url) }
                        is ChatToken.Emote -> appendInlineContent("emote:${token.code}", ":${token.code}:")
                    }
                }
            }
        }
    }
    val inline = remember(tokens, emotes) {
        tokens.filterIsInstance<ChatToken.Emote>().distinct().associate { token ->
            "emote:${token.code}" to InlineTextContent(Placeholder(1.6.em, 1.6.em, PlaceholderVerticalAlign.TextCenter)) {
                AsyncImage(emotes[token.code], contentDescription = ":${token.code}:", contentScale = ContentScale.Fit)
            }
        }
    }
    Text(annotated, modifier, color = color, style = LocalTextStyle.current, inlineContent = inline)
}
