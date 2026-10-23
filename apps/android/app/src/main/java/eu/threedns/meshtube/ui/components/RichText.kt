package eu.threedns.meshtube.ui.components

import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.style.TextOverflow

// PLATZHALTER des Grundgerüsts – die vollständige Fassung (Markdown, Links, Zeitstempel, #Hashtags, @Erwähnungen) folgt.

/**
 * Beschreibung/Kommentar mit Links, Zeitstempeln ([onTimestamp] in Sekunden), #Hashtags und @Erwähnungen; [markdown]
 * = Beschreibungen (Überschriften, fett, Listen …), sonst nur Inline-Elemente (Kommentare, Chat).
 */
@Composable
fun RichText(
    text: String,
    modifier: Modifier = Modifier,
    style: TextStyle = LocalTextStyle.current,
    color: Color = Color.Unspecified,
    maxLines: Int = Int.MAX_VALUE,
    markdown: Boolean = false,
    onTimestamp: ((Long) -> Unit)? = null,
) {
    Text(text, modifier, color = color, style = style, maxLines = maxLines, overflow = TextOverflow.Ellipsis)
}
