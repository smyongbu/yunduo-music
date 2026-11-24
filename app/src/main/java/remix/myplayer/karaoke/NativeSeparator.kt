package remix.myplayer.karaoke
internal class NativeSeparator(vocals: String, accompaniment: String) : StereoSeparator {
 private var handle=create(vocals,accompaniment)
 override fun separate(stereo: FloatArray): Array<FloatArray> = process(handle,stereo)
 override fun close(){if(handle!=0L){destroy(handle);handle=0L}}
 private external fun create(vocals:String,accompaniment:String):Long
 private external fun process(handle:Long,stereo:FloatArray):Array<FloatArray>
 private external fun destroy(handle:Long)
 companion object { init { System.loadLibrary("karaoke_separation") } }
}
