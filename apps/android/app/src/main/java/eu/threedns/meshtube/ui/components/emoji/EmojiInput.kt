package eu.threedns.meshtube.ui.components.emoji

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.PressInteraction
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.EmojiEmotions
import androidx.compose.material.icons.outlined.Keyboard
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import eu.threedns.meshtube.R

/**
 * Zustand eines Eingabefelds mit Emoji-Fach (wie bei MeshUp/WhatsApp): Das Fach liegt an der Stelle der Tastatur. Der
 * Emoji-Knopf öffnet es und blendet die Tastatur aus; Tippen ins Feld schließt es wieder (die Tastatur kommt dann von
 * selbst), Zurück schließt es zuerst.
 */
@Stable
class EmojiInputState internal constructor() {
    var panelOpen by mutableStateOf(false)

    /** An das Eingabefeld hängen: ein Tipp hinein schließt das Fach. */
    val interactionSource = MutableInteractionSource()
}

@Composable
fun rememberEmojiInputState(): EmojiInputState {
    val state = remember { EmojiInputState() }
    val keyboard = LocalSoftwareKeyboardController.current
    LaunchedEffect(state) {
        state.interactionSource.interactions.collect { if (it is PressInteraction.Release) state.panelOpen = false }
    }
    LaunchedEffect(state.panelOpen) { if (state.panelOpen) keyboard?.hide() }
    BackHandler(enabled = state.panelOpen) { state.panelOpen = false }
    return state
}

/** Knopf im Eingabefeld: Emoji-Fach auf bzw. – wenn es offen ist – zurück zur Tastatur. */
@Composable
fun EmojiToggleButton(state: EmojiInputState) {
    val keyboard = LocalSoftwareKeyboardController.current
    IconButton(onClick = {
        if (state.panelOpen) {
            state.panelOpen = false
            keyboard?.show()
        } else {
            state.panelOpen = true
        }
    }) {
        if (state.panelOpen) {
            Icon(Icons.Outlined.Keyboard, stringResource(R.string.emoji_keyboard))
        } else {
            Icon(Icons.Outlined.EmojiEmotions, stringResource(R.string.emoji_open))
        }
    }
}

/**
 * Das Fach unter dem Eingabefeld, solange offen: setzt an der Cursorposition ein bzw. löscht davor.
 * [value]/[onValue] = Inhalt des Felds. [bleed] = seitlicher Innenabstand der Eingabezeile, über den das Fach
 * hinausreicht – es geht wie die Tastatur (und wie bei MeshUp) über die volle Breite.
 */
@Composable
fun EmojiInputPanel(
    state: EmojiInputState,
    value: TextFieldValue,
    onValue: (TextFieldValue) -> Unit,
    modifier: Modifier = Modifier,
    bleed: Dp = 0.dp,
) {
    if (!state.panelOpen) return
    EmojiPanel(
        onEmoji = { onValue(EmojiShortcodes.insert(value, it)) },
        onBackspace = { onValue(EmojiShortcodes.backspace(value)) },
        modifier = modifier.layout { measurable, constraints ->
            val extra = bleed.roundToPx()
            val width = constraints.maxWidth + 2 * extra
            val placeable = measurable.measure(constraints.copy(minWidth = width, maxWidth = width))
            layout(constraints.maxWidth, placeable.height) { placeable.place(-extra, 0) }
        },
        height = 280.dp,
    )
}

/**
 * Vorschläge für ein angefangenes `:name` direkt vor dem Cursor (ab 2 Zeichen, wie im Web): Emoji und `:kürzel:`,
 * Antippen ersetzt `:name` durch das Emoji. Leer, solange nichts passt.
 */
@Composable
fun EmojiShortcodeSuggestions(value: TextFieldValue, onValue: (TextFieldValue) -> Unit, modifier: Modifier = Modifier) {
    val query = EmojiShortcodes.find(value) ?: return
    val context = LocalContext.current
    var all by remember { mutableStateOf(EmojiCatalog.loaded) }
    LaunchedEffect(Unit) { if (all == null) all = EmojiCatalog.load(context) }
    val matches = remember(all, query.query) { all?.let { EmojiCatalog.matchShortcode(it, query.query) }.orEmpty() }
    if (matches.isEmpty()) return
    Surface(
        shape = RoundedCornerShape(16.dp),
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        shadowElevation = 3.dp,
        modifier = modifier.fillMaxWidth(),
    ) {
        LazyColumn(Modifier.heightIn(max = 232.dp).padding(vertical = 4.dp)) {
            items(matches, key = { it.emoji }) { e ->
                Row(
                    Modifier
                        .fillMaxWidth()
                        .clickable {
                            EmojiRecents.add(context, e.emoji)
                            onValue(EmojiShortcodes.apply(value, query, e.emoji))
                        }
                        .padding(horizontal = 14.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(e.emoji, fontSize = 22.sp)
                    Spacer(Modifier.width(14.dp))
                    Text(
                        ":${e.code}:",
                        style = MaterialTheme.typography.bodyLarge,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
    }
}
