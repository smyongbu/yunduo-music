package remix.myplayer.karaoke

import kotlin.math.abs
import kotlin.math.log2
import kotlin.math.roundToInt

/** Scores each 50 ms slot at most once, against the note at the same song position. */
internal class KaraokeNoteScore(reference: List<Pair<Double, Double>>, lyricTimes: List<Double>) {
    private val targets = reference.mapNotNull { (seconds, hz) ->
        val frame = (seconds * 100).roundToInt()
        if (frame % 5 == 0 && hz.isFinite() && hz > 0) frame / 5 to midi(hz).roundToInt() else null
    }.distinctBy { it.first }.sortedBy { it.first }
    private val cues = lyricTimes.filter { it.isFinite() }.map { (it * 20).roundToInt() }.sorted()
    private val attempts = HashMap<Int, Double>()
    private var last = -1

    fun capture(seconds: Double, hz: Double) {
        val index = (seconds * 20).roundToInt()
        if (index < 0) return
        if (last >= 0 && index in (last + 1)..(last + 4)) {
            for (missing in last + 1 until index) attempts.getOrPut(missing) { SILENCE }
        }
        attempts.getOrPut(index) { if (hz.isFinite() && hz > 0) midi(hz) else SILENCE }
        last = index
    }

    fun result(): Result? {
        var visited = 0
        var hits = 0
        var line = -1
        val lines = Array(cues.size) { LineScore() }
        for ((index, note) in targets) {
            while (line + 1 < cues.size && cues[line + 1] <= index) line++
            val actual = attempts[index]
            val distance = if (actual == null) Double.POSITIVE_INFINITY else abs(actual - note) % 12
            val hit = distance.isFinite() && minOf(distance, 12 - distance) <= 0.5
            if (actual != null) {
                visited++
                if (hit) hits++
            }
            if (line >= 0) {
                lines[line].expected++
                if (actual != null) lines[line].attempted++
                if (hit) lines[line].hits++
            }
        }
        if (visited == 0) return null
        val total = targets.size
        val scorable = lines.filter { it.expected > 0 }
        val perfect = scorable.count { it.expected == it.attempted && it.hits * 100 >= it.expected * 95 }
        val noteBudget = if (scorable.isEmpty()) 10000 else 9000
        val bonus = if (scorable.isEmpty()) 0.0 else 1000.0 * perfect / scorable.size
        val score = (noteBudget.toDouble() * hits / total + bonus).roundToInt()
        return Result(score, hits, total, visited)
    }

    private data class LineScore(var expected: Int = 0, var attempted: Int = 0, var hits: Int = 0)
    data class Result(val score: Int, val hits: Int, val total: Int, val visited: Int)
    private fun midi(hz: Double) = 69 + 12 * log2(hz / 440)

    companion object {
        private val SILENCE = Double.NaN
    }
}
