package eu.threedns.meshtube.ui.components

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/*
 * Einstellungen im Stil von Material 3 (wie die Android-Einstellungen): Zeilen in Gruppen, jede Zeile auf eigener Fläche
 * mit 2 dp Abstand, die Gruppe außen stark gerundet, innen nur leicht; darüber ein Titel in der Akzentfarbe, darunter
 * auf Wunsch ein Hinweis. Außerhalb einer [SettingsGroup] zeichnen die Zeilen keine Fläche (schlichte Liste).
 */

/** Außen: so rund ist eine Gruppe; innen: so rund sind die Ecken zwischen ihren Zeilen. */
private val GroupRadius = 20.dp
private val ItemRadius = 4.dp
private val ItemShape = RoundedCornerShape(ItemRadius)

/** Abstand der Gruppe zum Bildschirmrand und Einzug von Titel und Hinweis (bündig mit dem Inhalt der Zeilen). */
private val GroupInset = 16.dp
private val TextInset = 32.dp

private val LocalInSettingsGroup = staticCompositionLocalOf { false }

/** Fläche einer Zeile in einer Gruppe (außerhalb: nichts). Klicks setzt die Zeile dahinter, damit die Welle mit abgerundet ist. */
@Composable
fun settingsItemSurface(): Modifier =
    if (LocalInSettingsGroup.current) {
        Modifier
            .fillMaxWidth()
            .clip(ItemShape)
            .background(MaterialTheme.colorScheme.surfaceContainerHigh)
    } else {
        Modifier.fillMaxWidth()
    }

/** Einzug der Zeilen: in der Gruppe 16 dp (die Gruppe selbst ist schon eingerückt), sonst 20 dp wie bisher. */
@Composable
fun rowInset() = if (LocalInSettingsGroup.current) 16.dp else 20.dp

/**
 * Fläche für Einträge einer Gruppe, die nicht in einer [SettingsGroup] stehen können – etwa einzelne Einträge einer
 * LazyColumn: [index] von [count], außen stark gerundet, dazwischen 2 dp Abstand. Darin gilt die Zeile als „in der
 * Gruppe“ ([SettingsSegment]).
 */
@Composable
fun SettingsSegment(index: Int, count: Int, content: @Composable ColumnScope.() -> Unit) {
    val top = if (index == 0) GroupRadius else ItemRadius
    val bottom = if (index == count - 1) GroupRadius else ItemRadius
    Column(
        Modifier
            .padding(start = GroupInset, end = GroupInset, bottom = if (index == count - 1) 0.dp else 2.dp)
            .fillMaxWidth()
            .clip(RoundedCornerShape(topStart = top, topEnd = top, bottomStart = bottom, bottomEnd = bottom)),
    ) {
        CompositionLocalProvider(LocalInSettingsGroup provides true) { content() }
    }
}

/**
 * Gruppe von Einstellungen mit optionalem [title] darüber und [footer] darunter. Ohne Titel hält sie Abstand zur
 * vorigen Gruppe (außer [padTop] = false, etwa direkt unter einem eigenen Titel). [inset]: Abstand zum Rand – 0 in
 * einer Spalte, die selbst schon eingerückt ist. Die Zeilen ([SettingsRow], [SettingsSwitch], [SettingsNote], [SettingsItem]) bekommen ihre Fläche selbst.
 */
@Composable
fun SettingsGroup(
    title: String? = null,
    modifier: Modifier = Modifier,
    footer: String? = null,
    padTop: Boolean = true,
    inset: Dp = GroupInset,
    content: @Composable ColumnScope.() -> Unit,
) {
    Column(modifier.fillMaxWidth()) {
        if (title != null) SettingsGroupTitle(title) else if (padTop) Spacer(Modifier.height(16.dp))
        CompositionLocalProvider(LocalInSettingsGroup provides true) {
            Column(
                Modifier
                    .padding(horizontal = inset)
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(GroupRadius)),
                verticalArrangement = Arrangement.spacedBy(2.dp),
                content = content,
            )
        }
        if (footer != null) {
            Text(
                footer,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(start = TextInset, end = TextInset, top = 8.dp),
            )
        }
    }
}

/** Titel über einer Gruppe, bündig mit dem Inhalt der Zeilen. */
@Composable
fun SettingsGroupTitle(text: String) {
    Text(
        text,
        style = MaterialTheme.typography.labelLarge,
        color = MaterialTheme.colorScheme.primary,
        modifier = Modifier.padding(start = TextInset, end = TextInset, top = 24.dp, bottom = 8.dp),
    )
}

/** Eigener Inhalt auf der Fläche einer Zeile (etwa eine Karte oder eine Auswahl), mit dem üblichen Innenabstand. */
@Composable
fun SettingsItem(modifier: Modifier = Modifier, padded: Boolean = true, content: @Composable ColumnScope.() -> Unit) {
    Column(
        settingsItemSurface()
            .then(modifier)
            .then(if (padded) Modifier.padding(horizontal = rowInset(), vertical = 14.dp) else Modifier),
        content = content,
    )
}

/**
 * Zeile mit Symbol (oder ohne), Titel und Untertitel; [onClick] macht sie antippbar, [trailing] steht rechts (etwa ein
 * Wert oder ein Knopf). [iconTint] färbt das Symbol (Standard: gedämpft).
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun SettingsRow(
    title: String,
    subtitle: String? = null,
    icon: ImageVector? = null,
    modifier: Modifier = Modifier,
    iconTint: Color = MaterialTheme.colorScheme.onSurfaceVariant,
    titleColor: Color = Color.Unspecified,
    subtitleColor: Color = MaterialTheme.colorScheme.onSurfaceVariant,
    enabled: Boolean = true,
    onLongClick: (() -> Unit)? = null,
    onClick: (() -> Unit)? = null,
    trailing: (@Composable RowScope.() -> Unit)? = null,
) {
    val inset = rowInset()
    Row(
        settingsItemSurface()
            .then(modifier)
            .then(
                if (onClick != null || onLongClick != null) {
                    Modifier.combinedClickable(enabled = enabled, onLongClick = onLongClick, onClick = { onClick?.invoke() })
                } else {
                    Modifier
                },
            )
            .padding(start = inset, end = if (trailing != null) inset - 4.dp else inset, top = 14.dp, bottom = 14.dp)
            .then(if (enabled) Modifier else Modifier.alpha(0.5f)),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (icon != null) {
            Icon(icon, null, tint = iconTint)
            Spacer(Modifier.width(if (LocalInSettingsGroup.current) 16.dp else 28.dp))
        }
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodyLarge, color = titleColor)
            if (!subtitle.isNullOrEmpty()) Text(subtitle, style = MaterialTheme.typography.bodyMedium, color = subtitleColor)
        }
        if (trailing != null) {
            Spacer(Modifier.width(12.dp))
            trailing()
        }
    }
}

/** Schalter-Zeile: die ganze Zeile schaltet um. */
@Composable
fun SettingsSwitch(
    title: String,
    subtitle: String?,
    checked: Boolean,
    icon: ImageVector? = null,
    enabled: Boolean = true,
    onChange: (Boolean) -> Unit,
) {
    SettingsRow(
        title = title,
        subtitle = subtitle,
        icon = icon,
        enabled = enabled,
        onClick = { onChange(!checked) },
    ) {
        Switch(checked = checked, enabled = enabled, onCheckedChange = onChange)
    }
}

/** Hinweis oder Stand als eigene Zeile der Gruppe (eingerückt wie der Text der Zeilen mit Symbol, falls [indent]). */
@Composable
fun SettingsNote(text: String, color: Color = MaterialTheme.colorScheme.onSurfaceVariant, indent: Boolean = true) {
    val inGroup = LocalInSettingsGroup.current
    Text(
        text,
        style = MaterialTheme.typography.bodyMedium,
        color = color,
        modifier = settingsItemSurface().padding(
            start = when {
                !indent -> rowInset()
                inGroup -> 56.dp
                else -> 72.dp
            },
            end = rowInset(),
            top = if (inGroup) 12.dp else 0.dp,
            bottom = if (inGroup) 12.dp else 8.dp,
        ),
    )
}

/**
 * Kategorie auf der Startseite der Einstellungen: Symbol auf farbiger Scheibe ([colors]: Fläche und Symbol), Titel und
 * Kurzbeschreibung.
 */
@Composable
fun SettingsCategory(icon: ImageVector, title: String, subtitle: String, colors: Pair<Color, Color>, onClick: () -> Unit) {
    Row(
        settingsItemSurface()
            .clickable(onClick = onClick)
            .padding(horizontal = rowInset(), vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            Modifier
                .size(40.dp)
                .background(colors.first, CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            Icon(icon, null, Modifier.size(22.dp), tint = colors.second)
        }
        Spacer(Modifier.width(16.dp))
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(subtitle, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
    }
}
