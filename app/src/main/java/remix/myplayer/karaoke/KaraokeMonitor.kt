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
    data class Settings(val tone: Tone, val reverb: Double, val enabled: Boolean, val denoise: Boolean = false)

    private companion object {
        const val RATE = 44100
    }

    private var track: AudioTrack? = null
    private var denoiser: MonitorDenoiser? = null
    private var effects = KaraokeVocalEffects()
    private val output = ByteBuffer.allocateDirect(2205 * 2).order(ByteOrder.nativeOrder())

    fun write(input: ShortArray, count: Int, settings: Settings) {
        if (!settings.enabled) {
            close()
            return
        }
        val audio = track ?: openTrack().also { track = it } ?: return
        effects.configure(settings)
        if (!settings.denoise) denoiser = null
        else if (denoiser == null) denoiser = MonitorDenoiser()
        val filtered = denoiser?.filter(input, count)
        output.clear()
        for (i in 0 until count) {
            output.putShort((effects.process(filtered?.get(i) ?: (input[i] / 32768.0)) * .65 * 32768)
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
        denoiser = null
        val audio = track ?: return
        track = null
        runCatching { audio.stop() }
        audio.release()
        effects = KaraokeVocalEffects()
    }
}

internal class KaraokeVocalEffects {
    private val lowAlpha = 1 - exp(-2 * Math.PI * 300 / AudioFiles.RATE)
    private val highAlpha = 1 - exp(-2 * Math.PI * 3000 / AudioFiles.RATE)
    private val room = DoubleArray(AudioFiles.RATE / 8)
    private var roomIndex = 0
    private var low = 0.0
    private var lower = 0.0
    private var lowGain = 1.0
    private var highGain = 1.0
    private var threshold = 1.0
    private var exponent = 1.0
    private var reverb = 0.0

    fun configure(settings: KaraokeMonitor.Settings) {
        lowGain = 10.0.pow(settings.tone.lowDb / 20)
        highGain = 10.0.pow(settings.tone.highDb / 20)
        threshold = 10.0.pow(settings.tone.thresholdDb / 20)
        exponent = 1 / settings.tone.ratio
        reverb = settings.reverb
    }

    fun process(sample: Double): Double {
        low += (sample - low) * lowAlpha
        lower += (sample - lower) * highAlpha
        val filtered = low * lowGain + (lower - low) + (sample - lower) * highGain
        val amplitude = abs(filtered)
        val compressed = if (amplitude > threshold) {
            sign(filtered) * threshold * (amplitude / threshold).pow(exponent)
        } else filtered
        val reflected = room[roomIndex] * .64 + room[(roomIndex + 1933) % room.size] * .36
        room[roomIndex] = compressed + reflected * .32
        roomIndex = (roomIndex + 1) % room.size
        return compressed + reflected * reverb * .65
    }
}
