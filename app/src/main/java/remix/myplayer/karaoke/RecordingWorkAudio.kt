package remix.myplayer.karaoke

import java.io.File
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.roundToLong

/** 从录音选段流式生成作品，使用与录音试听相同的伴奏时间轴。 */
internal object RecordingWorkAudio {
    private const val sampleRate = 44100
    private const val frameBytes = 4
    private const val headerBytes = 44L
    private const val blockFrames = 4096

    // 与 web/app/vocal-filter.js 保持一致。跨数据块保留包络，左右声道共用增益。
    private class VocalFilter {
        private val pole = kotlin.math.exp(-2 * Math.PI * 65 / sampleRate)
        private val release = kotlin.math.exp(-1.0 / (.100 * sampleRate))
        private val attack = 1 - kotlin.math.exp(-1.0 / (.001 * sampleRate))
        private val low = DoubleArray(2)
        private var peak = 0.0
        private var gain = .16

        fun process(pcm: ByteBuffer, frames: Int) {
            val high = DoubleArray(2)
            repeat(frames) { frame ->
                peak *= release
                for (c in 0..1) {
                    high[c] = pcm.getShort(frame * frameBytes + c * 2) / 32768.0 - low[c]
                    low[c] += (1 - pole) * high[c]
                    peak = maxOf(peak, kotlin.math.abs(high[c]))
                }
                val t = ((peak - .004) / .016).coerceIn(0.0, 1.0)
                val target = .16 + .84 * t * t * (3 - 2 * t)
                gain += (target - gain) * attack
                for (c in 0..1) {
                    val value = (high[c] * gain * 32768).roundToLong().coerceIn(-32768,32767)
                    pcm.putShort(frame * frameBytes + c * 2, value.toShort())
                }
            }
        }
    }

    data class Timing(val offset:Double, val rate:Double, val delay:Double)
    data class Trim(val start:Double, val end:Double)

    data class PlaybackClock(val position: Double, val rate: Double, val nanoTime: Long) {
        fun startOfCapture(start: Double, firstSampleNanos: Long, count: Int): CaptureStart {
            val firstPosition = position + (firstSampleNanos - nanoTime) / 1e9 * rate
            val skip = ceil((start - firstPosition) * sampleRate / rate).toInt().coerceIn(0, count)
            return CaptureStart(skip, firstPosition + skip.toDouble() / sampleRate * rate)
        }
    }

    data class CaptureStart(val skip: Int, val position: Double)

    fun write(voice: File, backing: File?, timing: Timing, trim: Trim?, tags: ByteArray, target: File, denoise: Boolean = false, gain: Double = 1.0): Long {
        require(gain in 0.0..2.0) { "人声音量无效" }
        val filter = if (denoise) VocalFilter() else null
        val voiceFrames = (voice.length() - headerBytes) / frameBytes
        val start = if (trim != null) (trim.start * sampleRate).roundToLong()
            else if (backing != null) minOf((timing.delay * sampleRate).roundToLong(), voiceFrames - 1)
            else 0L
        val end = trim?.let { minOf(voiceFrames, (it.end * sampleRate).roundToLong()) } ?: voiceFrames
        require(start in 0 until end) { "选段超出录音范围" }
        val rate = timing.rate
        val backingAtStart = timing.offset * sampleRate
        val frames = end - start
        RandomAccessFile(voice,"r").use { input ->
            val music = backing?.let { RandomAccessFile(it,"r") }
            try {
                RandomAccessFile(target,"rw").use { output ->
                    AudioFiles.wavHeader(output,frames)
                    input.seek(headerBytes + start * frameBytes)
                    val raw = ByteBuffer.allocate(blockFrames * frameBytes).order(ByteOrder.LITTLE_ENDIAN)
                    val mix = ByteBuffer.allocate(blockFrames * frameBytes).order(ByteOrder.LITTLE_ENDIAN)
                    val samples = ByteBuffer.allocate((blockFrames * 3 + 2) * frameBytes).order(ByteOrder.LITTLE_ENDIAN)
                    val musicFrames = backing?.let { (it.length() - headerBytes) / frameBytes } ?: 0L
                    var frame = start
                    while (frame < end) {
                        val count = minOf(blockFrames.toLong(),end-frame).toInt()
                        input.readFully(raw.array(),0,count * frameBytes)
                        filter?.process(raw, count)
                        if (gain != 1.0) repeat(count * 2) { i ->
                            val sample = (raw.getShort(i * 2) * gain).roundToLong().coerceIn(-32768,32767)
                            raw.putShort(i * 2, sample.toShort())
                        }
                        if (music == null) {
                            output.write(raw.array(),0,count * frameBytes)
                        } else {
                            val position = backingAtStart + (frame - timing.delay * sampleRate) * rate
                            val first = floor(position).toLong().coerceIn(0,musicFrames)
                            val last = (floor(position + (count - 1) * rate).toLong() + 2).coerceIn(first,musicFrames)
                            music.seek(headerBytes + first * frameBytes)
                            music.readFully(samples.array(),0,((last-first) * frameBytes).toInt())
                            mix.clear()
                            repeat(count) { index ->
                                val at = position + index * rate
                                val left = floor(at).toLong()
                                for (channel in 0..1) {
                                    fun sample(i:Long):Double = if (i in first until last)
                                        samples.getShort(((i-first) * frameBytes).toInt() + channel * 2).toDouble() else 0.0
                                    val before = sample(left)
                                    val bed = if (at < 0) 0.0 else before + (sample(left + 1) - before) * (at - left)
                                    val vocal = raw.getShort(index * frameBytes + channel * 2)
                                    val value = (vocal * .85 + bed * .45).roundToLong().coerceIn(-32768,32767)
                                    mix.putShort(value.toShort())
                                }
                            }
                            output.write(mix.array(),0,count * frameBytes)
                        }
                        frame += count
                    }
                    output.write(tags)
                    output.seek(4)
                    output.writeInt(Integer.reverseBytes((output.length()-8).toInt()))
                    output.fd.sync()
                }
            } finally {
                music?.close()
            }
        }
        return frames
    }
}
