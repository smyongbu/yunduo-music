package remix.myplayer.service.playback

/** 逐步追回时差。不同的进入和退出阈值避免播放时钟微小抖动反复触发调速。 */
internal class KaraokeGuideClock {
    var factor = 1f
        private set

    fun reset() { factor = 1f }

    fun update(backingAheadMs: Long): Float {
        factor = when {
            backingAheadMs > 45 -> 1.06f
            backingAheadMs < -45 -> .94f
            backingAheadMs > 18 && factor > 1f -> factor
            backingAheadMs < -18 && factor < 1f -> factor
            else -> 1f
        }
        return factor
    }
}
