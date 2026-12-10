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

    fun write(voice: File, backing: File?, timing: Timing, trim: Trim?, tags: ByteArray, target: File): Long {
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
