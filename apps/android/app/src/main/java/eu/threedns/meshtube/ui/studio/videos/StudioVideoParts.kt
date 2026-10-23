package eu.threedns.meshtube.ui.studio.videos

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ChatBubbleOutline
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.Groups
import androidx.compose.material.icons.outlined.Link
import androidx.compose.material.icons.outlined.Lock
import androidx.compose.material.icons.outlined.Public
import androidx.compose.material.icons.outlined.Schedule
import androidx.compose.material.icons.outlined.Tag
import androidx.compose.material.icons.outlined.ThumbUp
import androidx.compose.material.icons.outlined.Visibility
import androidx.compose.material3.AssistChip
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.InputChip
import androidx.compose.material3.InputChipDefaults
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil3.compose.AsyncImage
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.PublicVideo
import eu.threedns.meshtube.data.api.Quota
import eu.threedns.meshtube.ui.components.DurationBadge
import eu.threedns.meshtube.ui.components.Format
import eu.threedns.meshtube.ui.components.resolveUrl
import eu.threedns.meshtube.ui.components.thumbVariant
import eu.threedns.meshtube.ui.components.tvDpadExit
import eu.threedns.meshtube.ui.components.tvSafe
import eu.threedns.meshtube.ui.theme.MeshTubeTheme
import kotlin.math.roundToInt

/*
 * Bausteine, die Studio-Liste und Video-Editor teilen: Vorschaubild mit Verarbeitungsstand, Status- und
 * Sichtbarkeitsangaben, Kontingent, Tag-Eingabe und die Karten, in denen das Formular steht.
 */

/** Höchstens so viele Tags je Video (Server: `tags.max(10)`). */
const val MAX_TAGS = 10

/** Tag so, wie der Server ihn speichert: klein, ohne #, höchstens 30 Zeichen (tagNameSchema). */
fun normalizeTag(raw: String): String = raw.trim().trimStart('#').trim().lowercase().take(30)

/** Runner-Fortschritt als ganze Prozent (der Server liefert 0–100, teils mit Nachkommastellen). */
fun progressPercent(value: Double?): Int = (value ?: 0.0).roundToInt().coerceIn(0, 100)

/**
 * Vorschaubild für Studio-Zeilen – ohne Warnschirm (es sind die eigenen Videos), mit dem Verarbeitungsstand darüber:
 * Dauer, wenn fertig; Fortschritt bei Warteschlange/Verarbeitung; Fehlersymbol, wenn die Verarbeitung scheiterte.
 */
@Composable
fun StudioThumbnail(video: PublicVideo, modifier: Modifier = Modifier, corner: Dp = 10.dp, widthHint: Int = 320) {
    val colors = MeshTubeTheme.colors
    Box(
        modifier
            .aspectRatio(16f / 9f)
            .clip(RoundedCornerShape(corner))
            .background(colors.placeholder),
    ) {
        AsyncImage(
            model = thumbVariant(resolveUrl(video.thumbnailUrl), widthHint),
            contentDescription = null,
            contentScale = ContentScale.Crop,
            modifier = Modifier.fillMaxSize(),
        )
        when {
            video.inProgress -> Box(Modifier.matchParentSize().background(colors.scrim), contentAlignment = Alignment.Center) {
                if (video.status == "processing") {
                    val percent = progressPercent(video.processingProgress)
                    CircularProgressIndicator(
                        progress = { percent / 100f },
                        modifier = Modifier.size(34.dp),
                        color = Color.White,
                        trackColor = Color.White.copy(alpha = 0.3f),
                        strokeWidth = 3.dp,
                    )
                    Text("$percent", color = Color.White, fontSize = 10.sp, fontWeight = FontWeight.Bold)
                } else {
                    Icon(Icons.Outlined.Schedule, stringResource(R.string.studio_videos_status_queued), tint = Color.White, modifier = Modifier.size(26.dp))
                }
            }
            video.status == "failed" -> Box(Modifier.matchParentSize().background(colors.scrim), contentAlignment = Alignment.Center) {
                Icon(Icons.Outlined.ErrorOutline, stringResource(R.string.studio_videos_status_failed), tint = Color.White, modifier = Modifier.size(28.dp))
            }
            else -> {
                val duration = video.durationSeconds
                if (duration != null && duration > 0) DurationBadge(Format.duration(duration), Modifier.align(Alignment.BottomEnd).padding(4.dp))
            }
        }
        if (video.isShort) {
            Text(
                stringResource(R.string.studio_videos_kind_short),
                color = Color.White,
                fontSize = 10.sp,
                fontWeight = FontWeight.Bold,
                modifier = Modifier
                    .align(Alignment.TopStart)
                    .padding(4.dp)
                    .background(colors.scrim, RoundedCornerShape(4.dp))
                    .padding(horizontal = 4.dp, vertical = 1.dp),
            )
        }
    }
}

/** Kleine Pille für einen Zustand (Verarbeitung, Fehler, Sichtbarkeit). */
@Composable
fun StudioPill(text: String, icon: ImageVector?, container: Color, content: Color, modifier: Modifier = Modifier) {
    Surface(shape = CircleShape, color = container, contentColor = content, modifier = modifier) {
        Row(Modifier.padding(horizontal = 8.dp, vertical = 3.dp), verticalAlignment = Alignment.CenterVertically) {
            if (icon != null) {
                Icon(icon, null, Modifier.size(14.dp))
                Spacer(Modifier.width(4.dp))
            }
            Text(text, style = MaterialTheme.typography.labelMedium, maxLines = 1)
        }
    }
}

/** Status nur, solange das Video nicht fertig ist – „Bereit“ ist der Normalfall und stünde sonst in jeder Zeile. */
@Composable
fun StatusPill(video: PublicVideo) {
    val scheme = MaterialTheme.colorScheme
    when (video.status) {
        "queued" -> StudioPill(stringResource(R.string.studio_videos_status_queued), null, scheme.tertiaryContainer, scheme.onTertiaryContainer)
        "processing" -> StudioPill(
            stringResource(R.string.studio_videos_status_processing_percent, progressPercent(video.processingProgress)),
            null,
            scheme.primaryContainer,
            scheme.onPrimaryContainer,
        )
        "failed" -> StudioPill(stringResource(R.string.studio_videos_status_failed), Icons.Outlined.ErrorOutline, scheme.errorContainer, scheme.onErrorContainer)
        "uploading" -> StudioPill(stringResource(R.string.studio_videos_status_uploading), null, scheme.surfaceContainerHighest, scheme.onSurfaceVariant)
    }
}

fun visibilityIcon(visibility: String): ImageVector = when (visibility) {
    "unlisted" -> Icons.Outlined.Link
    "private" -> Icons.Outlined.Lock
    "circle" -> Icons.Outlined.Groups
    else -> Icons.Outlined.Public
}

@Composable
fun visibilityLabel(visibility: String): String = stringResource(
    when (visibility) {
        "unlisted" -> R.string.studio_videos_visibility_unlisted
        "private" -> R.string.studio_videos_visibility_private
        "circle" -> R.string.studio_videos_visibility_circle
        else -> R.string.studio_videos_visibility_public
    },
)

/** Sichtbarkeit als Pille; geplante Videos zeigen stattdessen den Zeitpunkt (bis dahin sind sie wie privat). */
@Composable
fun VisibilityPill(video: PublicVideo) {
    val scheme = MaterialTheme.colorScheme
    val at = video.publishedAt
    if (video.scheduled() && at != null) {
        StudioPill(
            stringResource(R.string.studio_videos_scheduled_for, Format.dateTime(at)),
            Icons.Outlined.Schedule,
            scheme.tertiaryContainer,
            scheme.onTertiaryContainer,
        )
    } else {
        StudioPill(visibilityLabel(video.visibility), visibilityIcon(video.visibility), scheme.surfaceContainerHighest, scheme.onSurfaceVariant)
    }
}

/** Aufrufe · Likes · Kommentare mit kleinen Symbolen. */
@Composable
fun VideoStatsLine(video: PublicVideo, modifier: Modifier = Modifier) {
    val color = MaterialTheme.colorScheme.onSurfaceVariant
    Row(modifier, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        StatItem(Icons.Outlined.Visibility, Format.compact(video.views), stringResource(R.string.studio_videos_stat_views), color)
        StatItem(Icons.Outlined.ThumbUp, Format.compact(video.likes), stringResource(R.string.studio_videos_stat_likes), color)
        StatItem(Icons.Outlined.ChatBubbleOutline, Format.compact(video.commentsCount), stringResource(R.string.studio_videos_stat_comments), color)
    }
}

@Composable
private fun StatItem(icon: ImageVector, value: String, description: String, color: Color) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Icon(icon, description, Modifier.size(14.dp), tint = color)
        Spacer(Modifier.width(4.dp))
        Text(value, style = MaterialTheme.typography.labelMedium, color = color)
    }
}

/**
 * Speicher-Kontingent wie `QuotaUsage.svelte` im Studio: belegt (von gesamt) mit Prozent, Warnfarbe ab 80 % bzw.
 * 95 %, darunter der heutige Upload, falls die Instanz ein Tageslimit hat. -1 = unbegrenzt.
 */
@Composable
fun StudioQuotaCard(quota: Quota, modifier: Modifier = Modifier) {
    val scheme = MaterialTheme.colorScheme
    val limited = quota.quotaBytes >= 0
    val ratio = if (limited) (quota.usedBytes.toFloat() / quota.quotaBytes.coerceAtLeast(1)).coerceIn(0f, 1f) else 0f
    val accent = when {
        ratio >= 0.95f -> scheme.error
        ratio >= 0.8f -> scheme.tertiary
        else -> scheme.primary
    }
    Surface(shape = RoundedCornerShape(20.dp), color = scheme.surfaceContainerHigh, modifier = modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(verticalAlignment = Alignment.Bottom) {
                Column(Modifier.weight(1f)) {
                    Text(stringResource(R.string.studio_videos_quota_title), style = MaterialTheme.typography.labelLarge, color = scheme.onSurfaceVariant)
                    Text(
                        if (limited) {
                            stringResource(R.string.studio_videos_quota_used_of, Format.bytes(quota.usedBytes.coerceAtLeast(0)), Format.bytes(quota.quotaBytes))
                        } else {
                            Format.bytes(quota.usedBytes.coerceAtLeast(0))
                        },
                        style = MaterialTheme.typography.titleMedium,
                    )
                }
                Text(
                    if (limited) "${(ratio * 100).roundToInt()} %" else stringResource(R.string.studio_videos_quota_unlimited),
                    style = MaterialTheme.typography.labelLarge,
                    fontWeight = FontWeight.SemiBold,
                    color = if (limited) accent else scheme.onSurfaceVariant,
                )
            }
            if (limited) {
                LinearProgressIndicator(
                    // Ab dem ersten Byte ein sichtbarer Splitter – sonst sieht „fast leer“ aus wie „kaputt“.
                    progress = { if (quota.usedBytes > 0) ratio.coerceAtLeast(0.015f) else 0f },
                    modifier = Modifier.fillMaxWidth().height(8.dp),
                    color = accent,
                    trackColor = scheme.surfaceContainerHighest,
                    drawStopIndicator = {},
                )
            }
            if (quota.dailyQuotaBytes >= 0) {
                Text(
                    stringResource(R.string.studio_videos_quota_today, Format.bytes(quota.dailyUsedBytes.coerceAtLeast(0)), Format.bytes(quota.dailyQuotaBytes)),
                    style = MaterialTheme.typography.bodySmall,
                    color = scheme.onSurfaceVariant,
                )
            }
        }
    }
}

/**
 * Tags als Chips mit Eingabe und Vorschlägen der Instanz (`/tags/suggest`). Komma, Leerzeichen oder „Fertig“ schließen
 * einen Tag ab – wie die Tag-Eingabe im Web.
 */
@Composable
fun TagEditor(
    tags: List<String>,
    input: String,
    suggestions: List<String>,
    onInput: (String) -> Unit,
    onAdd: (String) -> Unit,
    onRemove: (String) -> Unit,
    enabled: Boolean = true,
) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        OutlinedTextField(
            value = input,
            onValueChange = { value ->
                if (value.endsWith(",") || value.endsWith(" ")) onAdd(value.dropLast(1)) else onInput(value)
            },
            modifier = Modifier.fillMaxWidth().tvDpadExit(),
            enabled = enabled && tags.size < MAX_TAGS,
            singleLine = true,
            label = { Text(stringResource(R.string.studio_videos_field_tags)) },
            placeholder = { Text(stringResource(R.string.studio_videos_tags_placeholder)) },
            leadingIcon = { Icon(Icons.Outlined.Tag, null) },
            supportingText = { Text(stringResource(R.string.studio_videos_tags_count, tags.size, MAX_TAGS)) },
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done, autoCorrectEnabled = false).tvSafe(),
            keyboardActions = KeyboardActions(onDone = { onAdd(input) }),
        )
        if (suggestions.isNotEmpty()) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                suggestions.forEach { tag -> AssistChip(onClick = { onAdd(tag) }, label = { Text("#$tag") }) }
            }
        }
        if (tags.isNotEmpty()) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                tags.forEach { tag ->
                    InputChip(
                        selected = false,
                        onClick = { onRemove(tag) },
                        enabled = enabled,
                        label = { Text("#$tag") },
                        trailingIcon = {
                            Icon(Icons.Outlined.Close, stringResource(R.string.studio_videos_tag_remove, tag), Modifier.size(InputChipDefaults.IconSize))
                        },
                    )
                }
            }
        }
    }
}

/** Karte eines Formularabschnitts (Titel, optionaler Hinweis, Inhalt). */
@Composable
fun EditorSection(
    title: String,
    modifier: Modifier = Modifier,
    icon: ImageVector? = null,
    hint: String? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    Surface(shape = RoundedCornerShape(24.dp), color = MaterialTheme.colorScheme.surfaceContainerLow, modifier = modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                if (icon != null) {
                    Icon(icon, null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(22.dp))
                    Spacer(Modifier.width(10.dp))
                }
                Text(title, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            if (hint != null) Text(hint, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            content()
        }
    }
}

/** Hinweistext unter einem Feld. */
@Composable
fun FieldHint(text: String, color: Color = MaterialTheme.colorScheme.onSurfaceVariant) {
    Text(text, style = MaterialTheme.typography.bodySmall, color = color)
}

/** Grenze für die automatische Short-Erkennung als „60 s“ bzw. „3 min“ (wie `shortLimitText` im Web). */
fun shortLimitText(seconds: Int): String =
    if (seconds >= 60 && seconds % 60 == 0) "${seconds / 60} min" else "$seconds s"
