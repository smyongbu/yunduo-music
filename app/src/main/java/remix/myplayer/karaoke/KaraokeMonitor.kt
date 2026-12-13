package remix.myplayer.karaoke

import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import android.os.Build
import android.os.SystemClock
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sign

internal class KaraokeMonitor : AutoCloseable {
    data class Tone(val lowDb: Double, val highDb: Double, val thresholdDb: Double, val ratio: Double)
    data class Settings(
        val tone: Tone,
        val reverb: Double,
        val enabled: Boolean,
        val denoise: Boolean = false,
        val volume: Double = MonitorOutputGain.DEFAULT_VOLUME
    )

    private companion object {
        const val INPUT_RATE = 44100
        const val FAST_RATE = 48000
    }

    private var track: AudioTrack? = null
    private var denoiser: MonitorDenoiser? = null
    private var effects = KaraokeVocalEffects()
    private val gain = MonitorInputGain()
    private val outputGain = MonitorOutputGain()
    private val output = ByteBuffer.allocateDirect(2 * FAST_RATE / 10).order(ByteOrder.nativeOrder())
    private val resampler = MonitorResampler()
    private var lastWrite = 0L
    var route = ""
        private set
    var volumeLimit = MonitorOutputGain.limitFor(false)
        private set

    fun write(input: ShortArray, offset: Int, count: Int, settings: Settings) {
        if (!settings.enabled) {
            close()
            return
        }
        val audio = track ?: openTrack().also {
            track = it
            lastWrite = SystemClock.elapsedRealtime()
        }
        val device = if (Build.VERSION.SDK_INT >= 23) audio.routedDevice?.type else null
        val bluetooth = device == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP ||
            device == AudioDeviceInfo.TYPE_BLUETOOTH_SCO || device == AudioDeviceInfo.TYPE_BLE_HEADSET
        val wired = device == AudioDeviceInfo.TYPE_WIRED_HEADSET || device == AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
            device == AudioDeviceInfo.TYPE_USB_HEADSET || device == AudioDeviceInfo.TYPE_USB_DEVICE
        route = when (device) {
            AudioDeviceInfo.TYPE_BUILTIN_SPEAKER -> "手机扬声器"
            null -> ""
            else -> when {
                bluetooth -> "蓝牙耳机"
                wired -> "有线耳机"
                else -> "系统音频设备"
            }
        }
        effects.configure(settings)
        if (!settings.denoise) denoiser = null
        else if (denoiser == null) denoiser = MonitorDenoiser()
        val headphones = wired || bluetooth
        volumeLimit = MonitorOutputGain.limitFor(headphones)
        outputGain.configure(settings.volume, headphones)
        val voice = gain.prepare(input, offset, count, headphones)
        val filtered = denoiser?.filter(voice, count)
        // 非阻塞写可能只接收一部分。保留尾帧，不让耳返阻塞录音或无限积压。
        val convert = audio.sampleRate == FAST_RATE
        val bytes = 2 * if (convert) (count * 160 + 146) / 147 else count
        if (output.remaining() < bytes) {
            // 冷启动或切换设备积压超过 100 毫秒时，优先保留最近的声音。
            output.flip()
            output.position(output.limit() - 2 * audio.sampleRate / 50)
            output.compact()
        }
        for (i in 0 until count) {
            val processed = effects.process(filtered?.get(i) ?: (voice[i] / 32768.0))
            val sample = (outputGain.process(processed) * 32768).roundToInt().toShort()
            if (convert) resampler.append(sample, output) else output.putShort(sample)
        }
        output.flip()
        val written = audio.write(output, output.remaining(), AudioTrack.WRITE_NON_BLOCKING)
        val now = SystemClock.elapsedRealtime()
        if (written > 0) lastWrite = now
        check(written >= 0 && now - lastWrite < 500) { "耳返音轨写入失败" }
        output.compact()
    }

    private fun openTrack(): AudioTrack {
        if (Build.VERSION.SDK_INT >= 26 && AudioTrack.getNativeOutputSampleRate(AudioManager.STREAM_MUSIC) == FAST_RATE) {
            try {
                return openTrack(FAST_RATE)
            } catch (failure: Exception) {
                android.util.Log.w("K歌耳返", "尝试兼容音轨", failure)
            }
        }
        return openTrack(INPUT_RATE)
    }

    private fun openTrack(rate: Int): AudioTrack {
        val minBytes = AudioTrack.getMinBufferSize(rate, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT)
        check(minBytes > 0)
        val attributes = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
            .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC).build()
        val format = AudioFormat.Builder().setSampleRate(rate).setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
            .setEncoding(AudioFormat.ENCODING_PCM_16BIT).build()
        val capacity = if (rate == FAST_RATE) rate / 25 * 2 else minBytes
        val audio = if (Build.VERSION.SDK_INT >= 26) {
            AudioTrack.Builder().setAudioAttributes(attributes).setAudioFormat(format)
                .setBufferSizeInBytes(capacity).setPerformanceMode(AudioTrack.PERFORMANCE_MODE_LOW_LATENCY)
                .build()
        } else AudioTrack(attributes, format, capacity, AudioTrack.MODE_STREAM, AudioManager.AUDIO_SESSION_ID_GENERATE)
        try {
            check(audio.state == AudioTrack.STATE_INITIALIZED)
            if (Build.VERSION.SDK_INT >= 31) audio.setStartThresholdInFrames(rate / 50)
            audio.play()
            return audio
        } catch (failure: Exception) {
            audio.release()
            throw failure
        }
    }

    override fun close() {
        denoiser = null
        val audio = track ?: return
        track = null
        route = ""
        output.clear()
        resampler.reset()
        gain.reset()
        outputGain.reset()
        runCatching { audio.pause(); audio.flush() }
        audio.release()
        effects = KaraokeVocalEffects()
    }
}

/** 仅在 48 kHz 输出路径使用。分块之间保留插值相位，避免长时间跟唱产生漂移。 */
internal class MonitorResampler {
    private var previous = 0
    private var phase = 147

    fun append(sample: Short, target: ByteBuffer) {
        while (phase <= 160) {
            target.putShort((previous + (sample - previous) * phase / 160).toShort())
            phase += 147
        }
        phase -= 160
        previous = sample.toInt()
    }

    fun reset() {
        previous = 0
        phase = 147
    }
}

/** 仅对耳机监听补偿弱输入。峰值立即压低增益，随后缓慢恢复，避免放大突发强音。 */
internal class MonitorInputGain {
    private val voice = ShortArray(2205)
    private var peak = 0.0

    fun reset() { peak = 0.0 }

    fun prepare(input: ShortArray, offset: Int, count: Int, headphones: Boolean): ShortArray {
        for (i in 0 until count) {
            val sample = input[offset + i].toDouble()
            peak = maxOf(abs(sample), peak * .9998)
            val gain = if (headphones) min(32.0, 6500.0 / maxOf(peak, 1.0)).coerceAtLeast(1.0) else 1.0
            voice[i] = (sample * gain).roundToInt().toShort()
        }
        return voice
    }
}

/** 在降噪、压缩和混响之后调节监听音量，避免同时改变录音、评分或预设。 */
internal class MonitorOutputGain {
    companion object {
        const val DEFAULT_VOLUME = 1.75
        const val MAX_VOLUME = 3.0
        private const val SPEAKER_LIMIT = 1.25
        private const val KNEE = .60
        private const val HEADROOM = .28

        fun limitFor(headphones: Boolean) = if (headphones) MAX_VOLUME else SPEAKER_LIMIT
    }

    private val smoothing = 1 - exp(-1.0 / (AudioFiles.RATE * .018))
    private var current = 0.0
    private var target = 0.0

    fun configure(volume: Double, headphones: Boolean) {
        val limit = limitFor(headphones)
        // 设备切回扬声器时，立即把原来的耳机增益收回到扬声器上限。
        current = current.coerceAtMost(limit)
        target = volume.coerceIn(0.0, limit)
    }

    fun process(sample: Double): Double {
        current += (target - current) * smoothing
        val value = sample * current
        val excess = abs(value) - KNEE
        return if (excess <= 0) value else sign(value) * (KNEE + HEADROOM * excess / (HEADROOM + excess))
    }

    fun reset() {
        current = 0.0
        target = 0.0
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
