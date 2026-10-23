package eu.threedns.meshtube.ui.components

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.unit.dp

/**
 * Form aller Popup-Menüs (⋮, Glocke, Teilen, Auswahllisten): deutlich abgerundet wie Sheets, Dialoge und der
 * Teilen-Dialog von Android – die Standardform von Material 3 (4-dp-Ecken) wirkte daneben kantig.
 */
val PopupMenuShape = RoundedCornerShape(20.dp)
