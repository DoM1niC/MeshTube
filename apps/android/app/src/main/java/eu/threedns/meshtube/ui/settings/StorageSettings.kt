package eu.threedns.meshtube.ui.settings

import android.content.Context
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Image
import androidx.compose.material.icons.outlined.Inventory2
import androidx.compose.material.icons.outlined.SystemUpdate
import androidx.compose.material.icons.outlined.VideoLibrary
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil3.SingletonImageLoader
import eu.threedns.meshtube.AppContainer
import eu.threedns.meshtube.R
import eu.threedns.meshtube.player.MediaCache
import eu.threedns.meshtube.ui.components.Format
import eu.threedns.meshtube.ui.components.SettingsGroup
import eu.threedns.meshtube.ui.nav.LocalContainer
import eu.threedns.meshtube.update.UpdateState
import eu.threedns.meshtube.util.Strings
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

/** Größen der Zwischenspeicher (Bytes); null = noch nicht gemessen. */
private data class CacheSizes(val images: Long, val videos: Long, val other: Long, val updates: Long)

/** Ordner, die MeshTube im Cache selbst verwaltet: Bilder (Coil) und geladene App-Updates. */
private const val UPDATES_DIR = "updates"

private fun File.sizeRecursive(): Long = if (isFile) length() else listFiles()?.sumOf { it.sizeRecursive() } ?: 0L

/** Alles im Cache außer Bildern und Updates – Reste von Bibliotheken (WebView-Reste, Player, Firebase …). */
private fun otherCacheFiles(context: Context, imageDir: File?): List<File> =
    context.cacheDir.listFiles().orEmpty().filter {
        // Video- und API-Zwischenspeicher führen eigene Verzeichnisse mit Index – nie einfach den Ordner löschen
        // (der Video-Cache stünde danach mit kaputtem Index da, der API-Cache mit offenen Dateien).
        it.name != UPDATES_DIR && it.name != MediaCache.DIR && it.name != AppContainer.API_CACHE_DIR && it.absoluteFile != imageDir?.absoluteFile
    }


/** Speicher: Bild-Zwischenspeicher, weitere Zwischenspeicher, geladene App-Updates – Größe anzeigen und leeren. */
@Composable
internal fun StoragePage(snackbar: SnackbarHostState) {
    val container = LocalContainer.current
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val updateState by container.updater.state.collectAsStateWithLifecycle()
    var refresh by remember { mutableIntStateOf(0) }
    val sizes by produceState<CacheSizes?>(null, refresh) {
        value = withContext(Dispatchers.IO) {
            val loader = SingletonImageLoader.get(context)
            val imageDir = loader.diskCache?.directory?.toFile()
            CacheSizes(
                images = loader.diskCache?.size ?: 0L,
                videos = MediaCache.size(context),
                other = otherCacheFiles(context, imageDir).sumOf { it.sizeRecursive() } + runCatching { container.apiCache.size() }.getOrDefault(0L),
                updates = File(context.cacheDir, UPDATES_DIR).sizeRecursive(),
            )
        }
    }
    val updateBusy = updateState is UpdateState.Downloading || updateState is UpdateState.Installing

    fun clear(block: (Context) -> Unit) {
        scope.launch {
            withContext(Dispatchers.IO) { runCatching { block(context) } }
            refresh++
            snackbar.showSnackbar(Strings.get(R.string.settings_storage_cleared))
        }
    }

    fun sizeText(bytes: Long?): String = bytes?.let { Format.bytes(it) } ?: Strings.get(R.string.settings_storage_measuring)

    SettingsGroup(stringResource(R.string.settings_storage_caches), footer = stringResource(R.string.settings_storage_hint)) {
        ClickRow(Icons.Outlined.Image, stringResource(R.string.settings_storage_images), sizeText(sizes?.images), enabled = (sizes?.images ?: 0L) > 0) {
            clear { ctx ->
                val loader = SingletonImageLoader.get(ctx)
                loader.memoryCache?.clear()
                loader.diskCache?.clear()
            }
        }
        ClickRow(Icons.Outlined.VideoLibrary, stringResource(R.string.settings_storage_videos), sizeText(sizes?.videos), enabled = (sizes?.videos ?: 0L) > 0) {
            clear { ctx -> MediaCache.clear(ctx) }
        }
        ClickRow(Icons.Outlined.Inventory2, stringResource(R.string.settings_storage_other), sizeText(sizes?.other), enabled = (sizes?.other ?: 0L) > 0) {
            clear { ctx ->
                val imageDir = SingletonImageLoader.get(ctx).diskCache?.directory?.toFile()
                otherCacheFiles(ctx, imageDir).forEach { it.deleteRecursively() }
                container.apiCache.evictAll()
            }
        }
        ClickRow(
            Icons.Outlined.SystemUpdate,
            stringResource(R.string.settings_storage_updates),
            if (updateBusy) stringResource(R.string.settings_storage_updates_busy) else sizeText(sizes?.updates),
            // Während ein Update lädt oder installiert wird, gehört die Datei dem Updater.
            enabled = !updateBusy && (sizes?.updates ?: 0L) > 0,
        ) {
            clear { ctx -> File(ctx.cacheDir, UPDATES_DIR).listFiles()?.forEach { it.deleteRecursively() } }
        }
    }
}
