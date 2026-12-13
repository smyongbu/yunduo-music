package remix.myplayer.service.playback

import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.SystemClock
import androidx.media3.common.MediaItem
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import java.io.File
import timber.log.Timber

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
    private val clock = KaraokeGuideClock()
    private var settleUntil = 0L
    private var masterVolume = backing.volume
    private var backingGain = 1f

    fun setBackingGain(value: Float) {
        backingGain = value.coerceIn(0f, 1f)
        applyBackingVolume()
    }

    private fun applyBackingVolume() {
        val isAccompaniment = files.containsKey(backing.currentMediaItem?.mediaId)
        backing.volume = if (isAccompaniment) masterVolume * backingGain else masterVolume
    }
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
        applyBackingVolume()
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
        guide.volume = gain * masterVolume
        if (activeFile != file) {
            activeFile = file
            guide.setMediaItem(MediaItem.fromUri(Uri.fromFile(file)), backing.currentPosition)
            guide.prepare()
            resetCorrection()
        } else if (forceSeek) {
            guide.seekTo(backing.currentPosition)
            resetCorrection()
        }

        if (guide.playWhenReady != backing.isPlaying) {
            guide.playWhenReady = backing.isPlaying
            resetCorrection()
        }
        if (guide.isPlaying && backing.isPlaying && SystemClock.elapsedRealtime() >= settleUntil) {
            val difference = backing.currentPosition - guide.currentPosition
            val previous = clock.factor
            if (clock.update(difference) != previous) {
                Timber.tag("K歌原唱").d("原唱位置差 %d 毫秒，速度系数 %.2f", difference, clock.factor)
            }
        }
        val base = backing.playbackParameters
        val adjusted = base.withSpeed(base.speed * clock.factor)
        if (guide.playbackParameters != adjusted) {
            guide.playbackParameters = adjusted
        }
        if (backing.isPlaying) handler.postDelayed(checkPosition, 500)
    }

    private fun resetCorrection() {
        clock.reset()
        settleUntil = SystemClock.elapsedRealtime() + 750
    }

    fun setMasterVolume(value: Float) {
        masterVolume = value.coerceIn(0f, 1f)
        applyBackingVolume()
        player?.volume = gain * masterVolume
    }

    fun release() {
        backing.removeListener(this)
        handler.removeCallbacks(checkPosition)
        player?.release()
        player = null
    }
}
