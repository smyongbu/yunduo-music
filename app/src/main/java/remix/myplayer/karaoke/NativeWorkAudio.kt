package remix.myplayer.karaoke

import android.media.MediaCodec
import android.media.MediaFormat
import android.os.SystemClock
import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.floor
import kotlin.math.roundToInt

internal object NativeWorkAudio {
    private const val rate = 44100
    private const val frameBytes = 4
    private const val headerBytes = 44L
    private val formats = mapOf("wav" to "audio/wav", "mp3" to "audio/mpeg", "flac" to "audio/flac")
    val extensions = formats.keys

    fun mime(fileName: String): String = formats.getValue(fileName.substringAfterLast('.'))

    private val nativeLibrary by lazy {
        try { System.loadLibrary("karaoke_work") }
        catch (error: UnsatisfiedLinkError) { throw IOException("音频处理组件无法加载，请重新安装应用", error) }
    }

    private external fun mp3(wave: String, target: String, frames: Long, tags: ByteArray)

    private external fun openPitcher(folder: String): Long
    private external fun closePitcher(handle: Long)
    private external fun retunePitcher(handle: Long, voice: ShortArray, guide: ShortArray, start: Double, speed: Double): ShortArray

    fun correct(
        voice: File, reference: File, timing: RecordingWorkAudio.Timing, target: File,
        modelFolder: File, onProgress: (processed: Double, total: Double) -> Unit
    ) {
        nativeLibrary
        val frames = (voice.length() - headerBytes) / frameBytes
        require(frames in (rate / 2L)..(rate * 600L)) { "修音支持 0.5 秒到 10 分钟的录音" }
        val referenceFrames = (reference.length() - headerBytes) / frameBytes
        require(referenceFrames > 0) { "参考人声为空" }
        val totalSeconds = frames.toDouble() / rate
        onProgress(0.0, totalSeconds)
        val block = 6 * rate
        val padding = rate / 5
        val fade = rate / 20
        var overlap = ShortArray(0)
        var start = 0L
        var changed = false
        val handle = openPitcher(modelFolder.absolutePath)
        try {
            RandomAccessFile(voice, "r").use { input ->
                RandomAccessFile(reference, "r").use { guide ->
                    RandomAccessFile(target, "rw").use { output ->
                        AudioFiles.wavHeader(output, frames)
                        while (start < frames) {
                            val finish = minOf(start + block, frames)
                            val left = maxOf(0L, start - padding)
                            val right = minOf(finish + padding, frames)
                            val dry = mono(input, left, (right - left).toInt())
                            val guideStart = timing.offset + (left.toDouble() / rate - timing.delay) * timing.rate
                            val guideEnd = timing.offset + (right.toDouble() / rate - timing.delay) * timing.rate
                            val first = (floor(guideStart * rate).toLong() - padding).coerceIn(0, referenceFrames)
                            val last = (floor(guideEnd * rate).toLong() + padding).coerceIn(first, referenceFrames)
                            val corrected = if (last - first >= rate / 5) {
                                val referenceBlock = mono(guide, first, (last - first).toInt())
                                val referenceOffset = guideStart - first.toDouble() / rate
                                retunePitcher(handle, dry, referenceBlock, referenceOffset, timing.rate)
                            } else dry
                            val startIndex = (start - left).toInt()
                            val finishIndex = (finish - left).toInt()
                            val rendered = ByteBuffer.allocate((finishIndex - startIndex) * frameBytes)
                                .order(ByteOrder.LITTLE_ENDIAN)
                            for (index in startIndex until finishIndex) {
                                val sample = index - startIndex
                                val amount = if (sample < overlap.size) sample.toDouble() / overlap.size else 1.0
                                val out = if (amount < 1) {
                                    (overlap[sample] * (1 - amount) + corrected[index] * amount).roundToInt().toShort()
                                } else corrected[index]
                                if (kotlin.math.abs(out.toInt() - dry[index]) > 2) changed = true
                                rendered.putShort(out)
                                rendered.putShort(out)
                            }
                            output.write(rendered.array())
                            overlap = corrected.copyOfRange(finishIndex, minOf(corrected.size, finishIndex + fade))
                            start = finish
                            onProgress(start.toDouble() / rate, totalSeconds)
                        }
                        output.fd.sync()
                    }
                }
            }
        } finally { closePitcher(handle) }
        check(changed) { "未检测到可修正的音高，请确认录音和原唱包含清晰的人声" }
    }

    private fun mono(file: RandomAccessFile, start: Long, count: Int): ShortArray {
        val bytes = ByteArray(count * frameBytes)
        file.seek(headerBytes + start * frameBytes)
        file.readFully(bytes)
        val pcm = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
        return ShortArray(count) { ((pcm.short.toInt() + pcm.short.toInt()) / 2).toShort() }
    }

    fun encode(wave: File, target: File, extension: String, frames: Long, tags: ByteArray) {
        val id3 = id3FromWaveTags(tags)
        when (extension) {
            "mp3" -> {
                nativeLibrary
                mp3(wave.absolutePath, target.absolutePath, frames, id3)
            }
            "flac" -> encodeFlac(wave, target, frames, id3)
            else -> error("不支持的作品格式")
        }
        check(target.length() > 44) { "编码结果为空" }
    }

    private fun encodeFlac(wave: File, target: File, frames: Long, id3: ByteArray) {
        val config = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_FLAC, rate, 2)
        config.setInteger(MediaFormat.KEY_FLAC_COMPRESSION_LEVEL, 5)
        val codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_FLAC)
        try {
            codec.configure(config, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
            codec.start()
            RandomAccessFile(wave, "r").use { input ->
                input.seek(headerBytes)
                target.outputStream().buffered().use { output ->
                    val info = MediaCodec.BufferInfo()
                    val buffer = ByteArray(32768)
                    var left = frames * frameBytes
                    var submittedEnd = false
                    var writtenHeader = false
                    var done = false
                    var lastProgress = SystemClock.elapsedRealtime()
                    while (!done) {
                        if (!submittedEnd) {
                            val slot = codec.dequeueInputBuffer(1000)
                            if (slot >= 0) {
                                val pcm = checkNotNull(codec.getInputBuffer(slot))
                                pcm.clear()
                                val count = minOf(buffer.size, pcm.remaining(), left.coerceAtMost(Int.MAX_VALUE.toLong()).toInt())
                                    .let { it - it % frameBytes }
                                check(count > 0 || left == 0L) { "FLAC 输入缓冲不足" }
                                input.readFully(buffer, 0, count)
                                pcm.put(buffer, 0, count)
                                val pts = (frames - left / frameBytes) * 1_000_000 / rate
                                left -= count
                                submittedEnd = count == 0
                                codec.queueInputBuffer(slot, 0, count, pts, if (submittedEnd) MediaCodec.BUFFER_FLAG_END_OF_STREAM else 0)
                                lastProgress = SystemClock.elapsedRealtime()
                            }
                        }
                        val slot = codec.dequeueOutputBuffer(info, 1000)
                        if (slot >= 0) {
                            val data = checkNotNull(codec.getOutputBuffer(slot)).duplicate()
                            data.position(info.offset)
                            data.limit(info.offset + info.size)
                            if (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG != 0) {
                                if (!writtenHeader) writeFlacHeader(output, data, frames, id3)
                                writtenHeader = true
                            } else if (data.hasRemaining()) {
                                if (!writtenHeader) {
                                    writeFlacHeader(output, checkNotNull(codec.outputFormat.getByteBuffer("csd-0")), frames, id3)
                                    writtenHeader = true
                                }
                                while (data.hasRemaining()) {
                                    val size = minOf(data.remaining(), buffer.size)
                                    data.get(buffer, 0, size)
                                    output.write(buffer, 0, size)
                                }
                            }
                            done = info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0
                            codec.releaseOutputBuffer(slot, false)
                            lastProgress = SystemClock.elapsedRealtime()
                        }
                        check(SystemClock.elapsedRealtime() - lastProgress < 15000) { "FLAC 编码超时" }
                    }
                    check(writtenHeader) { "FLAC 编码缺少流信息" }
                }
            }
        } finally { codec.release() }
    }

    private fun id3FromWaveTags(tags: ByteArray): ByteArray {
        val source = ByteBuffer.wrap(tags).order(ByteOrder.LITTLE_ENDIAN)
        val key = ByteArray(4)
        while (source.remaining() >= 8) {
            source.get(key)
            val size = source.int
            require(size in 0..source.remaining()) { "作品标签长度无效" }
            if (String(key, Charsets.US_ASCII) == "id3 ") {
                return ByteArray(size).also { source.get(it) }
            }
            source.position(source.position() + size + size % 2)
        }
        return ByteArray(0)
    }

    private fun writeFlacHeader(out: OutputStream, config: ByteBuffer, frames: Long, id3: ByteArray) {
        val header = ByteArray(config.remaining()).also { config.duplicate().get(it) }
        val streamInfo = when {
            header.size >= 42 && String(header, 0, 4, Charsets.US_ASCII) == "fLaC" -> header.copyOfRange(8, 42)
            header.size == 34 -> header
            else -> error("无法读取 FLAC 流信息")
        }
        val packed = ByteBuffer.wrap(streamInfo)
        packed.putLong(10, (packed.getLong(10) and (-1L shl 36)) or frames)
        val comments = mutableListOf<ByteArray>()
        var cover: ByteArray? = null
        fun sync(offset: Int): Int = (0..3).fold(0) { value, i -> (value shl 7) or (id3[offset + i].toInt() and 127) }
        var at = 10
        while (at + 10 <= id3.size) {
            val name = String(id3, at, 4, Charsets.US_ASCII)
            val size = sync(at + 4)
            val start = at + 10
            if (size <= 1 || size > id3.size - start) break
            if (id3[start] == 3.toByte()) {
                val field = when (name) {
                    "TIT2" -> "TITLE"
                    "TPE1" -> "ARTIST"
                    "TALB" -> "ALBUM"
                    "TCON" -> "GENRE"
                    "USLT" -> "LYRICS"
                    else -> null
                }
                if (field != null) {
                    val skip = if (name == "USLT") 5 else 1
                    if (size > skip) comments += ("$field=" + String(id3, start + skip, size - skip, Charsets.UTF_8)).toByteArray()
                }
                if (name == "TXXX") {
                    val value = String(id3, start + 1, size - 1, Charsets.UTF_8)
                    val prefix = "UNSYNCEDLYRICS\u0000"
                    if (value.startsWith(prefix) && value.length > prefix.length) {
                        comments += ("UNSYNCEDLYRICS=" + value.removePrefix(prefix)).toByteArray()
                    }
                }
                if (name == "APIC" && size > 14 && String(id3, start + 1, 10, Charsets.US_ASCII) == "image/jpeg") {
                    cover = id3.copyOfRange(start + 14, start + size)
                }
            }
            at = start + size
        }
        val vendor = "Karaoke".toByteArray()
        val commentBlock = ByteBuffer.allocate(8 + vendor.size + comments.sumOf { it.size + 4 })
            .order(ByteOrder.LITTLE_ENDIAN).putInt(vendor.size).put(vendor).putInt(comments.size)
        comments.forEach { commentBlock.putInt(it.size).put(it) }
        fun metadata(type: Int, data: ByteArray, last: Boolean) {
            out.write(if (last) type or 128 else type)
            out.write(data.size shr 16)
            out.write(data.size shr 8)
            out.write(data.size)
            out.write(data)
        }
        out.write("fLaC".toByteArray())
        metadata(0, streamInfo, false)
        metadata(4, commentBlock.array(), cover == null)
        cover?.let {
            val mime = "image/jpeg".toByteArray()
            val picture = ByteBuffer.allocate(32 + mime.size + it.size).putInt(3).putInt(mime.size).put(mime)
                .putInt(0).putInt(384).putInt(384).putInt(24).putInt(0).putInt(it.size).put(it)
            metadata(6, picture.array(), true)
        }
    }
}
