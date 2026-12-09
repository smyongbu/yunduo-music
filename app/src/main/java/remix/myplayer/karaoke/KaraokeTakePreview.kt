package remix.myplayer.karaoke

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONObject
import java.io.File
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.roundToInt
import kotlin.math.roundToLong

/** 试听共用一条播放时间轴，切换美化只更新随后输出的人声处理。 */
internal class KaraokeTakePreview(private val scope: CoroutineScope, private val reportError: () -> Unit) {
    data class Source(val id: String, val voice: File, val backing: File, val offset: Double,
                      val speed: Double, val delayMs: Int)

    private class Audition(val source: Source, mode: String, settings: KaraokeMonitor.Settings) {
        @Volatile var mode = mode
        @Volatile var settings = settings
        @Volatile var audio: AudioTrack? = null
    }

    @Volatile private var current: Audition? = null
    private var job: Job? = null
    private val playbackLock = Mutex()

    @Synchronized fun play(source: Source, mode: String, settings: KaraokeMonitor.Settings) {
        require(mode == "raw" || mode == "enhanced") { "试听版本无效" }
        val active = current
        if (active?.source?.id == source.id) {
            active.mode = mode
            return
        }
        stop()
        val audition = Audition(source, mode, settings)
        current = audition
        job = scope.launch(Dispatchers.IO) {
            try {
                playbackLock.withLock { render(audition) }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                if (current === audition) reportError()
            } finally {
                synchronized(this@KaraokeTakePreview) {
                    if (current === audition) current = null
                }
            }
        }
    }

    fun configure(settings: KaraokeMonitor.Settings) {
        current?.settings = settings
    }

    @Synchronized fun stop() {
        current = null
        job?.cancel()
        job = null
    }

    fun snapshot(): JSONObject {
        val audition = current ?: return JSONObject()
        val frames = runCatching { audition.audio?.playbackHeadPosition ?: 0 }.getOrDefault(0)
        return JSONObject().put("id", audition.source.id).put("mode", audition.mode)
            .put("position", frames.toDouble() / AudioFiles.RATE)
    }

    private suspend fun render(audition: Audition) {
        val context = currentCoroutineContext()
        val rate = AudioFiles.RATE
        val source = audition.source
        val block = rate / 50
        val voice = ByteBuffer.allocate(block * 4).order(ByteOrder.LITTLE_ENDIAN)
        val music = ByteBuffer.allocate((block * 3 + 2) * 4).order(ByteOrder.LITTLE_ENDIAN)
        val output = ByteBuffer.allocateDirect(block * 4).order(ByteOrder.nativeOrder())
        val effect = KaraokeVocalEffects()
        val voiceStart = source.delayMs * rate / 1000L
        val musicStart = (source.offset * rate).roundToLong()
        val audio = outputTrack(output.capacity())
        audition.audio = audio
        try {
            RandomAccessFile(source.voice, "r").use { vocalFile ->
                RandomAccessFile(source.backing, "r").use { musicFile ->
                    val voiceFrames = (vocalFile.length() - 44) / 4
                    val musicFrames = (musicFile.length() - 44) / 4
                    val voiceEnd = (voiceFrames - voiceStart).coerceAtLeast(0)
                    val duration = voiceFrames + 3L * rate / 4
                    val fadeFrames = rate * .08
                    vocalFile.seek(44 + minOf(voiceStart, voiceFrames) * 4)
                    audio.play()
                    for (offset in 0L until duration step block.toLong()) {
                        context.ensureActive()
                        val count = minOf(block.toLong(), duration - offset).toInt()
                        val voiceCount = (voiceEnd - offset).coerceIn(0, count.toLong()).toInt()
                        vocalFile.readFully(voice.array(), 0, voiceCount * 4)
                        voice.rewind()
                        val start = musicStart + offset * source.speed
                        val first = start.toLong()
                        val wanted = ((start + (count - 1) * source.speed).toLong() - first + 2).toInt()
                        val supplied = (musicFrames - first).coerceIn(0L, wanted.toLong()).toInt()
                        if (supplied > 0) {
                            musicFile.seek(44 + first * 4)
                            musicFile.readFully(music.array(), 0, supplied * 4)
                        }
                        fun accompaniment(frame: Int, channel: Int) =
                            if (frame < supplied) music.getShort(frame * 4 + channel * 2).toDouble() else 0.0

                        val enhanced = audition.mode == "enhanced"
                        effect.configure(audition.settings)
                        output.clear()
                        repeat(count) { index ->
                            val raw = if (index < voiceCount) (voice.short.toInt() + voice.short.toInt()) / 65536.0 else 0.0
                            val processed = effect.process(raw)
                            val singer = (if (enhanced) processed else raw) * .72 * 32768
                            val position = start - first + index * source.speed
                            val frame = position.toInt()
                            val fraction = position - frame
                            val fade = ((voiceFrames - offset - index) / fadeFrames).coerceIn(0.0, 1.0)
                            repeat(2) { channel ->
                                val a = accompaniment(frame, channel)
                                val b = accompaniment(frame + 1, channel)
                                val sample = singer + (a + (b - a) * fraction) * .42 * fade
                                output.putShort(sample.roundToInt().coerceIn(-32768, 32767).toShort())
                            }
                        }
                        output.flip()
                        while (output.hasRemaining()) {
                            context.ensureActive()
                            check(audio.write(output, output.remaining(), AudioTrack.WRITE_BLOCKING) > 0)
                        }
                    }
                    // 保留输出缓冲里的尾音，停止动作可以取消等待。
                    val until = android.os.SystemClock.elapsedRealtime() + 1000
                    while (audio.playbackHeadPosition < duration && android.os.SystemClock.elapsedRealtime() < until) {
                        delay(20)
                    }
                }
            }
        } finally {
            audition.audio = null
            runCatching { audio.pause(); audio.flush() }
            audio.release()
        }
    }

    private fun outputTrack(blockBytes: Int): AudioTrack {
        val rate = AudioFiles.RATE
        val channels = AudioFormat.CHANNEL_OUT_STEREO
        val encoding = AudioFormat.ENCODING_PCM_16BIT
        val minBytes = AudioTrack.getMinBufferSize(rate, channels, encoding)
        check(minBytes > 0) { "设备不支持录音试听" }
        val audio = AudioTrack(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
            .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build(),
            AudioFormat.Builder().setSampleRate(rate).setChannelMask(channels).setEncoding(encoding).build(),
            maxOf(minBytes, blockBytes * 2), AudioTrack.MODE_STREAM, AudioManager.AUDIO_SESSION_ID_GENERATE)
        if (audio.state == AudioTrack.STATE_INITIALIZED) return audio
        audio.release()
        error("无法打开试听音频输出")
    }
}
