package eu.threedns.meshtube.ui.watch

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ViewQuilt
import androidx.compose.material.icons.filled.Check
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilterChipDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import eu.threedns.meshtube.R
import eu.threedns.meshtube.data.api.PublicVideo
import eu.threedns.meshtube.ui.components.ErrorBox
import eu.threedns.meshtube.ui.components.LoadingFooter
import eu.threedns.meshtube.ui.components.ShortCard
import eu.threedns.meshtube.ui.components.VideoCard
import eu.threedns.meshtube.ui.components.VideoRow

/** Ein Filter-Chip der Empfehlungen: Schlüssel für den Server + Beschriftung. */
private data class RelatedChip(val key: String, val label: String)

/**
 * „Weitere Videos“ wie `RelatedVideos.svelte`: Filter-Chips, Shorts als horizontale Reihe, Videos als Karten (schmal)
 * bzw. kompakte Zeilen (breite Spalte). Föderierte Seiten haben kein „Ähnlich“ (dort fehlen Tags). [columns] = Karten
 * nebeneinander (Tablet hochkant: zwei, sonst wäre jede Karte so breit wie der Bildschirm).
 */
fun LazyListScope.relatedSection(
    vm: WatchViewModel,
    video: PublicVideo,
    loggedIn: Boolean,
    compact: Boolean,
    columns: Int,
    onOpen: (PublicVideo) -> Unit,
    onOpenShort: (PublicVideo) -> Unit,
    onChannel: (PublicVideo) -> Unit,
    onMenu: (PublicVideo) -> Unit,
) {
    item(key = "related-chips") {
        val chips = buildList {
            add(RelatedChip("alle", stringResource(R.string.watch_filter_all)))
            add(RelatedChip("kanal", stringResource(R.string.watch_filter_channel, video.channel.name)))
            if (!video.remote) add(RelatedChip("aehnlich", stringResource(R.string.watch_filter_similar)))
            add(RelatedChip("empfehlungen", stringResource(R.string.watch_filter_recommendations)))
            if (loggedIn) add(RelatedChip("angesehen", stringResource(R.string.watch_filter_watched)))
            add(RelatedChip("neu", stringResource(R.string.watch_filter_recent)))
        }
        LazyRow(
            contentPadding = PaddingValues(horizontal = 16.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier.fillMaxWidth().padding(top = 8.dp),
        ) {
            items(chips, key = { it.key }) { chip ->
                val selected = vm.relatedFilter == chip.key
                FilterChip(
                    selected = selected,
                    onClick = { vm.selectRelated(chip.key) },
                    label = { Text(chip.label, maxLines = 1) },
                    leadingIcon = if (selected) ({ Icon(Icons.Filled.Check, null, Modifier.size(FilterChipDefaults.IconSize)) }) else null,
                )
            }
        }
    }

    // Ohne Doppelte: gleiche Schlüssel brächten die Liste zum Absturz (gemischte Quellen können sich überschneiden).
    val distinct = vm.related.distinctBy { "${it.remote}:${it.id}" }
    val shorts = distinct.filter { it.isShort }
    val videos = distinct.filter { !it.isShort }

    if (shorts.isNotEmpty()) {
        item(key = "related-shorts") {
            Column(Modifier.fillMaxWidth().padding(top = 12.dp)) {
                Row(Modifier.padding(horizontal = 16.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.AutoMirrored.Outlined.ViewQuilt, null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(20.dp))
                    Text(
                        stringResource(R.string.nav_shorts),
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.padding(start = 8.dp),
                    )
                }
                LazyRow(
                    contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    items(shorts, key = { "s:${it.remote}:${it.id}" }) { s ->
                        ShortCard(s, onClick = { onOpenShort(s) }, modifier = Modifier.width(140.dp), onMenu = { onMenu(s) })
                    }
                }
            }
        }
    }

    item(key = "related-title") {
        Text(
            stringResource(R.string.watch_more_videos),
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.SemiBold,
            modifier = Modifier.padding(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 4.dp),
        )
    }

    when {
        vm.relatedError != null && videos.isEmpty() -> item(key = "related-error") {
            ErrorBox(vm.relatedError, onRetry = vm::retryRelated, modifier = Modifier.height(260.dp))
        }
        vm.relatedLoading && videos.isEmpty() -> item(key = "related-loading") { LoadingFooter() }
        videos.isEmpty() -> item(key = "related-empty") {
            Text(
                stringResource(R.string.watch_no_more_videos),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
            )
        }
        !compact && columns > 1 -> items(videos.chunked(columns), key = { row -> "v:${row[0].remote}:${row[0].id}" }) { row ->
            Row(Modifier.padding(horizontal = 12.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                row.forEach { v ->
                    VideoCard(
                        v,
                        onClick = { onOpen(v) },
                        onChannelClick = { onChannel(v) },
                        onMenu = { onMenu(v) },
                        modifier = Modifier.weight(1f).padding(vertical = 6.dp),
                    )
                }
                repeat(columns - row.size) { Spacer(Modifier.weight(1f)) }
            }
        }
        else -> items(videos, key = { "v:${it.remote}:${it.id}" }) { v ->
            if (compact) {
                VideoRow(v, onClick = { onOpen(v) }, onMenu = { onMenu(v) }, modifier = Modifier.padding(horizontal = 12.dp), thumbWidth = 160.dp)
            } else {
                VideoCard(
                    v,
                    onClick = { onOpen(v) },
                    onChannelClick = { onChannel(v) },
                    onMenu = { onMenu(v) },
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                )
            }
        }
    }
}
