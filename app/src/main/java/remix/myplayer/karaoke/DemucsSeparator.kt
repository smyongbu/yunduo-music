package remix.myplayer.karaoke

internal interface StereoSeparator : java.io.Closeable {
    fun separate(stereo: FloatArray): Array<FloatArray>
}

internal class DemucsSeparator(modelPath: String) : StereoSeparator {
    private var handle = create(modelPath)

    override fun separate(stereo: FloatArray): Array<FloatArray> = process(handle, stereo)

    override fun close() {
        if (handle != 0L) {
            destroy(handle)
            handle = 0
        }
    }

    private external fun create(modelPath: String): Long
    private external fun process(handle: Long, stereo: FloatArray): Array<FloatArray>
    private external fun destroy(handle: Long)

    companion object {
        const val BLOCK_FRAMES = 343980
        init { System.loadLibrary("karaoke_separation") }
    }
}
