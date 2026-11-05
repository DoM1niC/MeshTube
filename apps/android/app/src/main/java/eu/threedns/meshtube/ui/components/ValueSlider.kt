package eu.threedns.meshtube.ui.components

import androidx.compose.material3.Slider
import androidx.compose.material3.SliderColors
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.SliderState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier

/**
 * Slider, dessen Wert von außen kommt (Lautstärke am Fernseher, Position, Bitrate). Material 3 1.5 hat die Form
 * `Slider(value = …)` abgekündigt; hier steckt ein eigener [SliderState] dahinter, der dem Wert folgt, solange niemand
 * zieht – während des Ziehens gilt, was der Nutzer einstellt.
 */
@Composable
fun ValueSlider(
    value: Float,
    onValueChange: (Float) -> Unit,
    modifier: Modifier = Modifier,
    valueRange: ClosedFloatingPointRange<Float> = 0f..1f,
    onValueChangeFinished: () -> Unit = {},
    colors: SliderColors = SliderDefaults.colors(),
) {
    val target = value.coerceIn(valueRange)
    val state = remember(valueRange) { SliderState(target, 0, valueRange) }
    SideEffect { if (!state.isDragging && state.value != target) state.value = target }
    Slider(
        state = state,
        onValueChange = {
            state.value = it
            onValueChange(it)
        },
        modifier = modifier,
        onValueChangeFinished = onValueChangeFinished,
        colors = colors,
    )
}
