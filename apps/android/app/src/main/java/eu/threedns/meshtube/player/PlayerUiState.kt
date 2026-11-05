package eu.threedns.meshtube.player

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.media3.common.C
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.common.Tracks
import androidx.media3.common.VideoSize
import androidx.media3.common.text.Cue
import androidx.media3.common.text.CueGroup
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive

/**
 * Was die Oberfläche vom Player wissen will, als Compose-Zustand: Nur solange ein Bildschirm ihn zeigt, hängt ein
 * Listener daran; die Position wird im Takt gelesen (ExoPlayer meldet sie nicht von selbst) – schnell beim Abspielen,
 * langsam in der Pause.
 */
@Stable
class PlayerUiState internal constructor(private val player: Player) {
    var isPlaying by mutableStateOf(player.isPlaying)
        private set
    var playWhenReady by mutableStateOf(player.playWhenReady)
        private set
    var playbackState by mutableIntStateOf(player.playbackState)
        private set
    var videoSize by mutableStateOf(player.videoSize)
        private set
    var cues by mutableStateOf<List<Cue>>(emptyList())
        private set
    var speed by mutableFloatStateOf(player.playbackParameters.speed)
        private set

    /** Zählt bei jeder Änderung der Spuren hoch (Qualitäten, Untertitel) – Auslöser für abgeleitete Listen. */
    var tracksVersion by mutableIntStateOf(0)
        private set
    var hasCaptions by mutableStateOf(hasTextTracks(player.currentTracks))
        private set
    var captionsOn by mutableStateOf(captionsSelected(player))
        private set

    var positionMs by mutableLongStateOf(0L)
        private set
    var bufferedMs by mutableLongStateOf(0L)
        private set
    var durationMs by mutableLongStateOf(0L)
        private set

    val buffering: Boolean get() = playbackState == Player.STATE_BUFFERING && playWhenReady
    val ended: Boolean get() = playbackState == Player.STATE_ENDED

    /** Seitenverhältnis des Bildes (0 = noch unbekannt). */
    val aspect: Float
        get() = videoSize.let { if (it.width > 0 && it.height > 0) it.width * it.pixelWidthHeightRatio / it.height else 0f }

    internal val listener = object : Player.Listener {
        override fun onIsPlayingChanged(isPlaying: Boolean) {
            this@PlayerUiState.isPlaying = isPlaying
            refreshPosition()
        }

        override fun onPlayWhenReadyChanged(playWhenReady: Boolean, reason: Int) {
            this@PlayerUiState.playWhenReady = playWhenReady
        }

        override fun onPlaybackStateChanged(playbackState: Int) {
            this@PlayerUiState.playbackState = playbackState
            refreshPosition()
        }

        override fun onVideoSizeChanged(videoSize: VideoSize) {
            this@PlayerUiState.videoSize = videoSize
        }

        override fun onCues(cueGroup: CueGroup) {
            cues = cueGroup.cues
        }

        override fun onPlaybackParametersChanged(playbackParameters: PlaybackParameters) {
            speed = playbackParameters.speed
        }

        override fun onTracksChanged(tracks: Tracks) {
            tracksVersion++
            hasCaptions = hasTextTracks(tracks)
            captionsOn = captionsSelected(player)
        }

        override fun onTrackSelectionParametersChanged(parameters: androidx.media3.common.TrackSelectionParameters) {
            captionsOn = captionsSelected(player)
        }

        override fun onPositionDiscontinuity(oldPosition: Player.PositionInfo, newPosition: Player.PositionInfo, reason: Int) {
            refreshPosition()
        }

        override fun onTimelineChanged(timeline: androidx.media3.common.Timeline, reason: Int) {
            refreshPosition()
        }
    }

    internal fun refreshPosition() {
        positionMs = player.currentPosition.coerceAtLeast(0)
        bufferedMs = player.bufferedPosition.coerceAtLeast(0)
        durationMs = player.duration.takeIf { it != C.TIME_UNSET && it > 0 } ?: 0L
    }

    internal fun resync() {
        isPlaying = player.isPlaying
        playWhenReady = player.playWhenReady
        playbackState = player.playbackState
        videoSize = player.videoSize
        speed = player.playbackParameters.speed
        hasCaptions = hasTextTracks(player.currentTracks)
        captionsOn = captionsSelected(player)
        cues = player.currentCues.cues
        refreshPosition()
    }

    private companion object {
        fun hasTextTracks(tracks: Tracks) = tracks.groups.any { it.type == C.TRACK_TYPE_TEXT }

        fun captionsSelected(player: Player) = C.TRACK_TYPE_TEXT !in player.trackSelectionParameters.disabledTrackTypes &&
            player.currentTracks.groups.any { it.type == C.TRACK_TYPE_TEXT && it.isSelected }
    }
}

/**
 * [PlayerUiState] für [player], solange der Aufrufer sichtbar ist. [trackPosition] = false: ohne Positions-Takt (wer nur
 * Format, Größe oder „spielt“ braucht – die Watch-Seite neben dem Player selbst).
 */
@Composable
fun rememberPlayerUiState(player: Player, trackPosition: Boolean = true): PlayerUiState {
    val state = remember(player) { PlayerUiState(player) }
    DisposableEffect(player) {
        state.resync()
        player.addListener(state.listener)
        onDispose { player.removeListener(state.listener) }
    }
    LaunchedEffect(player, state.isPlaying, trackPosition) {
        if (!trackPosition) return@LaunchedEffect
        while (isActive) {
            state.refreshPosition()
            delay(if (state.isPlaying) 250 else 1_000)
        }
    }
    return state
}
