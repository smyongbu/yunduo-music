package remix.myplayer.service.playback

import android.content.Context
import android.net.Uri
import android.os.Handler
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import java.io.File
import kotlin.math.abs

/** 原唱与伴奏独立调音量，以正在播放的伴奏为时间基准。 */
internal class KaraokeGuide(
    private val context: Context,
    private val backing: ExoPlayer,
) : Player.Listener {
    private val handler = Handler(backing.applicationLooper)
    private var files = emptyMap<String, File>()
    private var activeFile: File? = null
    private var player: ExoPlayer? = null
    private val checkPosition = Runnable { sync() }
    var gain: Float = 0f
        set(value) {
            field = value.coerceIn(0f, 1f)
            sync()
        }

    init {
        backing.addListener(this)
    }

    fun replaceFiles(newFiles: Map<String, File>, initialGain: Float) {
        files = newFiles
        gain = initialGain
    }

    override fun onEvents(player: Player, events: Player.Events) {
        if (events.containsAny(
                Player.EVENT_MEDIA_ITEM_TRANSITION, Player.EVENT_POSITION_DISCONTINUITY,
                Player.EVENT_IS_PLAYING_CHANGED, Player.EVENT_PLAYBACK_PARAMETERS_CHANGED,
            )
        ) sync(forceSeek = events.contains(Player.EVENT_POSITION_DISCONTINUITY))
    }

    private fun sync(forceSeek: Boolean = false) {
        handler.removeCallbacks(checkPosition)
        val file = files[backing.currentMediaItem?.mediaId]
        if (file == null || gain == 0f) {
            player?.release()
            player = null
            activeFile = null
            return
        }
        val guide = player ?: ExoPlayer.Builder(context).build().also {
            it.setAudioAttributes(backing.audioAttributes, false)
            player = it
        }
        if (guide.playbackParameters != backing.playbackParameters) {
            guide.playbackParameters = backing.playbackParameters
        }
        guide.volume = gain * backing.volume
        if (activeFile != file) {
            activeFile = file
            guide.setMediaItem(MediaItem.fromUri(Uri.fromFile(file)), backing.currentPosition)
            guide.prepare()
        } else if (forceSeek || (guide.playbackState == Player.STATE_READY &&
                abs(guide.currentPosition - backing.currentPosition) > 70)) {
            guide.seekTo(backing.currentPosition)
        }
        guide.playWhenReady = backing.isPlaying
        if (backing.isPlaying) handler.postDelayed(checkPosition, 250)
    }

    fun updateBackingVolume() {
        player?.volume = gain * backing.volume
    }

    fun release() {
        backing.removeListener(this)
        handler.removeCallbacks(checkPosition)
        player?.release()
        player = null
    }
}
