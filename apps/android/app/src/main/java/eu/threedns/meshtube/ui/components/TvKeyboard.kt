package eu.threedns.meshtube.ui.components

import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.platform.LocalFocusManager
import eu.threedns.meshtube.ui.nav.LocalContainer

/*
 * Textfelder auf dem Fernseher (im Emulator nachgestellt): Android TV gibt den ersten Fokus selbst ans erste Feld, und
 * ein Compose-Textfeld behält das Steuerkreuz für sich – ↑/↓ führen nicht heraus, die Tastatur deckt den Bildschirm zu.
 */

/** Tastatur erst auf OK, nicht schon, wenn das Steuerkreuz über das Feld wandert. */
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
