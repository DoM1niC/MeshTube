package eu.threedns.meshtube.ui.components

import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import eu.threedns.meshtube.ui.nav.LocalContainer

/*
 * Textfelder auf dem Fernseher (im Emulator nachgestellt): Android TV gibt den ersten Fokus selbst ans erste Feld, und
 * ein Compose-Textfeld behält das Steuerkreuz für sich – ↑/↓ führen nicht heraus, die Tastatur deckt den Bildschirm zu.
 */

/**
 * Tastatur nicht beim ersten Fokus (Android TV gibt ihn selbst ans erste Feld). Wandert das Steuerkreuz SPÄTER über das
 * Feld, hält das die Tastatur nicht zurück – für Felder, an denen man beim Blättern vorbeikommt (Chats), deshalb
 * zusätzlich [rememberTvTextEntry]/[tvTextEntry].
 */
@Composable
fun KeyboardOptions.tvSafe(): KeyboardOptions = if (LocalContainer.current.isTv) copy(showKeyboardOnFocus = false) else this

/** ↑/↓ verlassen das Feld zum nächsten Element darüber bzw. darunter (←/→ bleiben fürs Bewegen des Cursors). */
@Composable
fun Modifier.tvDpadExit(): Modifier {
    if (!LocalContainer.current.isTv) return this
    val focus = LocalFocusManager.current
    return onPreviewKeyEvent { event ->
        if (event.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
        when (event.key) {
            Key.DirectionDown -> focus.moveFocus(FocusDirection.Down)
            Key.DirectionUp -> focus.moveFocus(FocusDirection.Up)
            else -> false
        }
    }
}

/**
 * Fernseher: Das Feld bleibt „nur lesen“, bis OK gedrückt wird – [TvTextEntry.readOnly] an das Textfeld, [tvTextEntry]
 * an seinen Modifier. Gemessen im Emulator: [tvSafe] hält die Tastatur nur beim ERSTEN Fokus zurück; wandert das
 * Steuerkreuz später über das Feld (Party-Chat mitten im Party-Feld), klappt sie trotzdem auf, und ↓ landet in ihr statt
 * auf der Seite. Ein schreibgeschütztes Feld startet gar keine Eingabe. Fokus weg = wieder gesperrt (wie im Web).
 */
@Stable
class TvTextEntry internal constructor(private val tv: Boolean) {
    internal var editing by mutableStateOf(false)

    val readOnly: Boolean get() = tv && !editing
}

@Composable
fun rememberTvTextEntry(): TvTextEntry {
    val tv = LocalContainer.current.isTv
    return remember(tv) { TvTextEntry(tv) }
}

@Composable
fun Modifier.tvTextEntry(entry: TvTextEntry): Modifier {
    if (!LocalContainer.current.isTv) return this
    val keyboard = LocalSoftwareKeyboardController.current
    // Erst NACH dem Freigeben zeigen: Im selben Moment ist das Feld noch schreibgeschützt und hat keine Eingabe.
    LaunchedEffect(entry.editing) {
        if (!entry.editing) return@LaunchedEffect
        withFrameNanos { }
        keyboard?.show()
    }
    return onFocusChanged { if (!it.isFocused) entry.editing = false }
        .onPreviewKeyEvent { event ->
            if (entry.editing || event.key !in OK_KEYS) return@onPreviewKeyEvent false
            if (event.type == KeyEventType.KeyUp) entry.editing = true
            true
        }
}

private val OK_KEYS = setOf(Key.DirectionCenter, Key.Enter, Key.NumPadEnter)
