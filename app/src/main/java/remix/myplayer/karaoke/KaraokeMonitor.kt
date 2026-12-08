package remix.myplayer.karaoke

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sign

internal class KaraokeMonitor : AutoCloseable {
    data class Tone(val lowDb: Double, val highDb: Double, val thresholdDb: Double, val ratio: Double)
    data class Settings(val tone: Tone, val reverb: Double, val enabled: Boolean)

    private companion object {
        const val RATE = 44100
    }

    private val lowAlpha = 1 - exp(-2 * Math.PI * 300 / RATE)
    private val highAlpha = 1 - exp(-2 * Math.PI * 3000 / RATE)
    private val room = DoubleArray(RATE / 8)
    private var roomIndex = 0
    private var low = 0.0
    private var lower = 0.0
    private var track: AudioTrack? = null
    private val output = ByteBuffer.allocateDirect(2205 * 2).order(ByteOrder.nativeOrder())

    fun write(input: ShortArray, count: Int, settings: Settings) {
        if (!settings.enabled) {
            close()
            return
        }
        val audio = track ?: openTrack().also { track = it } ?: return
        val lowGain = 10.0.pow(settings.tone.lowDb / 20)
        val highGain = 10.0.pow(settings.tone.highDb / 20)
        val threshold = 10.0.pow(settings.tone.thresholdDb / 20)
        output.clear()
        for (i in 0 until count) {
            val sample = input[i] / 32768.0
            low += (sample - low) * lowAlpha
            lower += (sample - lower) * highAlpha
            val filtered = low * lowGain + (lower - low) + (sample - lower) * highGain
            val amplitude = abs(filtered)
            val compressed = if (amplitude > threshold) {
                sign(filtered) * threshold * (amplitude / threshold).pow(1 / settings.tone.ratio)
            } else filtered
            val reflected = room[roomIndex] * .64 + room[(roomIndex + 1933) % room.size] * .36
            room[roomIndex] = compressed + reflected * .32
            roomIndex = (roomIndex + 1) % room.size
            output.putShort(((compressed + reflected * settings.reverb * .65) * .65 * 32768)
                .roundToInt().coerceIn(-32768, 32767).toShort())
        }
        output.flip()
        if (audio.write(output, output.remaining(), AudioTrack.WRITE_NON_BLOCKING) < 0) close()
    }

    private fun openTrack(): AudioTrack? {
        val minBytes = AudioTrack.getMinBufferSize(RATE, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT)
        if (minBytes <= 0) return null
        val attributes = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
            .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build()
        val format = AudioFormat.Builder().setSampleRate(RATE).setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
            .setEncoding(AudioFormat.ENCODING_PCM_16BIT).build()
        val audio = AudioTrack(attributes, format, maxOf(minBytes, 4410), AudioTrack.MODE_STREAM, AudioManager.AUDIO_SESSION_ID_GENERATE)
        if (audio.state != AudioTrack.STATE_INITIALIZED) {
            audio.release()
            return null
        }
        audio.play()
        return audio
    }

    override fun close() {
        val audio = track ?: return
        track = null
        runCatching { audio.stop() }
        audio.release()
        room.fill(0.0)
        roomIndex = 0
        low = 0.0
        lower = 0.0
    }
}
