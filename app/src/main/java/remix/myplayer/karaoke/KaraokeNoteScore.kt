package remix.myplayer.karaoke

import org.json.JSONObject
import kotlin.math.log2
import kotlin.math.roundToInt

/** Scores each 50 ms slot at most once, against the note at the same song position. */
internal class KaraokeNoteScore(reference: List<Pair<Double, Double>>, lyricTimes: List<Double>) {
    private val targets = reference.mapNotNull { (seconds, hz) ->
        val frame = (seconds * 100).roundToInt()
        if (frame % 5 == 0) frame / 5 to midi(hz) else null
    }
    private val cues = lyricTimes.filter { it.isFinite() }.map { (it * 20).roundToInt() }.sorted()
    private val attempts = HashMap<Int, Int>()
    private var last = -1

    fun capture(seconds: Double, hz: Double) {
        val index = (seconds * 20).roundToInt()
        if (index < 0) return
        if (last >= 0 && index in (last + 1)..(last + 4)) {
            for (missing in last + 1 until index) attempts.getOrPut(missing) { SILENCE }
        }
        attempts.getOrPut(index) { if (hz > 0) midi(hz) else SILENCE }
        last = index
    }

    fun result(): JSONObject? {
        var total = 0
        var hits = 0
        var line = -1
        val lines = Array(cues.size) { LineScore() }
        for ((index, note) in targets) {
            while (line + 1 < cues.size && cues[line + 1] <= index) line++
            val actual = attempts[index]
            val hit = actual == note
            if (actual != null) {
                total++
                if (hit) hits++
            }
            if (line >= 0) {
                lines[line].expected++
                if (actual != null) lines[line].attempted++
                if (hit) lines[line].hits++
            }
        }
        if (total == 0) return null
        val complete = lines.filter { it.expected > 0 && it.expected == it.attempted }
        val perfect = complete.count { it.expected == it.hits }
        val noteBudget = if (complete.isEmpty()) 10000 else 9000
        val bonus = if (complete.isEmpty()) 0.0 else 1000.0 * perfect / complete.size
        val score = (noteBudget.toDouble() * hits / total + bonus).roundToInt()
        return JSONObject().put("score", score).put("hits", hits).put("total", total)
    }

    private data class LineScore(var expected: Int = 0, var attempted: Int = 0, var hits: Int = 0)
    private fun midi(hz: Double) = (69 + 12 * log2(hz / 440)).roundToInt()

    companion object {
        private const val SILENCE = Int.MIN_VALUE
    }
}
