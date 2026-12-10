package remix.myplayer.karaoke

import org.json.JSONArray
import org.json.JSONObject
import remix.myplayer.lyric.LyricLine
import remix.myplayer.lyric.PerWordLyricLine
import remix.myplayer.lyric.Word
import java.io.File
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.abs
import kotlin.math.roundToLong

internal class KaraokeLyricDecoder(model: File, tokens: File, decoder: File? = null) : AutoCloseable {
    private val handle = create(model.path, tokens.path, decoder?.path).also { check(it != 0L) { "无法加载歌词识别模型" } }

    fun recognize(samples: FloatArray): JSONObject =
        JSONObject(checkNotNull(decode(handle, samples)) { "歌词识别没有返回结果" }.decodeToString())

    override fun close() { destroy(handle) }

    private external fun create(model: String, tokens: String, decoder: String?): Long
    private external fun decode(handle: Long, samples: FloatArray): ByteArray?
    private external fun destroy(handle: Long)

    companion object { init { System.loadLibrary("karaoke_separation") } }
}

internal object KaraokeLyrics {
    const val CACHE = "sensevoice-lyrics-v1.json"
    private const val INPUT_RATE = AudioFiles.RATE
    private const val ASR_RATE = 16000
    private val credits = Regex("^[^：:]{1,12}[：:]")

    fun recognize(vocals: File, model: File, tokens: File, whisperDecoder: File? = null, update: (Double) -> Unit): JSONArray {
        val words = mutableListOf<Word>()
        RandomAccessFile(vocals, "r").use { wav ->
            val frames = (wav.length() - 44) / 4
            require(frames > 0) { "原唱音轨为空" }
            val block = 8L * INPUT_RATE
            val margin = if (whisperDecoder == null) INPUT_RATE * 3L / 4 else 0L
            KaraokeLyricDecoder(model, tokens, whisperDecoder).use { decoder ->
                for (start in 0L until frames step block) {
                    update(start.toDouble() / frames)
                    val end = minOf(start + block, frames)
                    val from = maxOf(0, start - margin)
                    val to = minOf(frames, end + margin)
                    val samples = readMono(wav, from, (to - from).toInt())
                    if (samples.none { abs(it) >= 0.003f }) continue
                    val result = decoder.recognize(samples)
                    if (whisperDecoder != null) {
                        val text = result.optString("text").trim()
                        if (text.isNotEmpty()) words += Word(from * 1000 / INPUT_RATE, text)
                        continue
                    }
                    val times = result.optJSONArray("timestamps") ?: continue
                    val pieces = result.optJSONArray("tokens") ?: continue
                    for (index in 0 until minOf(times.length(), pieces.length())) {
                        val seconds = times.optDouble(index)
                        val text = pieces.optString(index).replace('▁', ' ')
                        if (!seconds.isFinite() || seconds < 0 || text.isBlank() || text.startsWith("<|")) continue
                        val frame = from + (seconds * INPUT_RATE).roundToLong()
                        if (frame in start until end) words += Word(frame * 1000 / INPUT_RATE, text)
                    }
                }
            }
        }
        return JSONArray(words.sortedBy(Word::time).map { JSONObject().put("time", it.time).put("text", it.content) })
    }

    private fun readMono(wav: RandomAccessFile, start: Long, frames: Int): FloatArray {
        val pcm = ByteArray(frames * 4)
        wav.seek(44 + start * 4)
        wav.readFully(pcm)
        val bytes = ByteBuffer.wrap(pcm).order(ByteOrder.LITTLE_ENDIAN)
        val samples = FloatArray((frames.toLong() * ASR_RATE / INPUT_RATE).toInt())
        // 区间平均可在降采样时滤掉部分高频，不增大临时内存。
        for (i in samples.indices) {
            val count = ((i + 1) * INPUT_RATE.toLong() / ASR_RATE - i * INPUT_RATE.toLong() / ASR_RATE).toInt()
            var sum = 0
            repeat(count) { sum += bytes.short + bytes.short }
            samples[i] = sum / (65536f * count)
        }
        return samples
    }

    fun merge(file: File, original: List<LyricLine>, offset: Long): List<LyricLine> {
        val source = runCatching { JSONArray(file.readText()) }.getOrNull() ?: return original
        val words = (0 until source.length()).mapNotNull { index ->
            source.optJSONObject(index)?.let { Word(it.optLong("time"), it.optString("text")) }
                ?.takeIf { it.time >= 0 && it.content.isNotBlank() }
        }
        if (original.isEmpty()) return group(words).map { PerWordLyricLine(it.first().time, it) }
        val characters = words.flatMap { word -> word.content.filter(Char::isLetterOrDigit).lowercase().map { it to word.time + offset } }
        return original.mapIndexed { index, line ->
            if (line is PerWordLyricLine || credits.containsMatchIn(line.content)) return@mapIndexed line
            val end = original.getOrNull(index + 1)?.time ?: Long.MAX_VALUE
            val first = characters.lowerBound(line.time - 350)
            val last = characters.lowerBound(end)
            if (last <= first) return@mapIndexed line
            val candidates = characters.subList(first, last)
            val normalized = line.content.filter(Char::isLetterOrDigit).lowercase()
            if (normalized.isEmpty()) return@mapIndexed line
            val match = candidates.joinToString("") { it.first.toString() }.indexOf(normalized)
            if (match < 0) return@mapIndexed line
            var used = 0
            val aligned = mutableListOf<Word>()
            for (char in line.content) {
                val time = candidates[match + used.coerceAtMost(normalized.lastIndex)].second.coerceAtLeast(line.time)
                if (!char.isLetterOrDigit() && aligned.isNotEmpty()) {
                    val previous = aligned.removeAt(aligned.lastIndex)
                    aligned += previous.copy(content = previous.content + char)
                } else if (aligned.lastOrNull()?.time == time) {
                    val previous = aligned.removeAt(aligned.lastIndex)
                    aligned += previous.copy(content = previous.content + char)
                } else {
                    aligned += Word(time, char.toString())
                }
                if (char.isLetterOrDigit()) used += char.lowercase().length
            }
            PerWordLyricLine(line.time, aligned, line.translation)
        }
    }

    private fun List<Pair<Char, Long>>.lowerBound(time: Long): Int {
        var low = 0
        var high = size
        while (low < high) {
            val mid = (low + high) / 2
            if (this[mid].second < time) low = mid + 1 else high = mid
        }
        return low
    }

    private fun group(words: List<Word>): List<List<Word>> {
        val result = mutableListOf<MutableList<Word>>()
        for (word in words) {
            val line = result.lastOrNull()
            if (line == null || word.time - line.last().time > 800 || word.time - line.first().time > 6500) {
                result.add(mutableListOf(word.copy(content = word.content.trimStart())))
            } else if (word.time == line.last().time) {
                val previous = line.removeAt(line.lastIndex)
                line.add(previous.copy(content = previous.content + word.content))
            } else {
                line.add(word)
            }
        }
        return result
    }
}
