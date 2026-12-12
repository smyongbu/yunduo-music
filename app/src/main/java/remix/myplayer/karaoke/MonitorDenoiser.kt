package remix.myplayer.karaoke

import kotlin.math.*

/** 耳返专用。各频段在线拟合底噪与前景的对数能量分布，不改采集缓冲区。 */
internal class MonitorDenoiser {
    private class Band {
        private var noise = -60.0
        private var foreground = -26.0
        var gain = 1.0

        // 双高斯混合模型，固定标准差 6 / 12 dB，在线更新两类均值。
        fun target(power: Double): Double {
            val db = 10 * log10(power.coerceAtLeast(1e-9))
            val n = (db - noise) / 6
            val v = (db - foreground) / 12
            val probability = if (db <= noise) 0.0 else 1 / (1 + 2 * exp((v*v - n*n) / 2))
            noise = (noise + .06 * (1 - probability) * (db - noise)).coerceIn(-72.0, -38.0)
            foreground = (foreground + .025 * probability * (db - foreground)).coerceIn(noise + 17, -12.0)
            return .18 + .82 * probability
        }
    }

    private val alpha = doubleArrayOf(120.0, 300.0, 700.0, 1600.0, 3500.0, 7500.0)
        .apply { for (i in indices) this[i] = 1 - exp(-2 * PI * this[i] / 44100) }
    private val low = DoubleArray(alpha.size)
    private val bands = Array(alpha.size + 1) { Band() }
    private val parts = Array(bands.size) { DoubleArray(256) }
    private val power = DoubleArray(bands.size)
    private val result = DoubleArray(2205)

    fun filter(input: ShortArray, count: Int): DoubleArray {
        for (offset in 0 until count step 256) {
            val size = min(256, count - offset)
            power.fill(0.0)
            for (i in 0 until size) {
                val x = input[offset+i] / 32768.0
                var previous = 0.0
                for (b in bands.indices) {
                    val current = if (b == low.size) x else {
                        low[b] += alpha[b] * (x - low[b])
                        low[b]
                    }
                    val sample = current - previous
                    parts[b][i] = sample
                    power[b] += sample * sample
                    previous = current
                }
                result[offset+i] = 0.0
            }
            for (b in bands.indices) {
                val band = bands[b]
                val target = band.target(power[b] / size)
                val smoothing = if (target > band.gain) .04 else .0009
                for (i in 0 until size) {
                    band.gain += smoothing * (target - band.gain)
                    result[offset+i] += parts[b][i] * band.gain
                }
            }
        }
        return result
    }
}
