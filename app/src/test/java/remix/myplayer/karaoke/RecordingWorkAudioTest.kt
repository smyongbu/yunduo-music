package remix.myplayer.karaoke

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder

class RecordingWorkAudioTest {
    @get:Rule val folder = TemporaryFolder()

    @Test fun clipsStereoFramesAndUpdatesBothWaveSizes() {
        val voice = wave("voice.wav", shortArrayOf(10,20,30,40,50,60,70,80))
        val result = folder.newFile("work.wav")
        val tags = "LIST\u0004\u0000\u0000\u0000INFO".toByteArray()
        val frames = RecordingWorkAudio.write(voice,null,RecordingWorkAudio.Timing(0.0,1.0,0.0),
            RecordingWorkAudio.Trim(1/44100.0,3/44100.0),tags,result)
        val bytes = result.readBytes()
        val header = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
        assertEquals(2L,frames)
        assertEquals(8,header.getInt(40))
        assertEquals(bytes.size-8,header.getInt(4))
        assertArrayEquals(shortArrayOf(30,40,50,60),ShortArray(4) { header.getShort(44+2*it) })
        assertArrayEquals(tags,bytes.copyOfRange(52,bytes.size))
    }

    @Test fun alignsTheBackingAfterTrimAndLeavesSilenceAfterItsEnd() {
        val voice = wave("voice.wav",ShortArray(10) { 1000 })
        val accompaniment = wave("backing.wav",shortArrayOf(0,0,2000,4000,6000,8000,10000,12000))
        val result = folder.newFile("work.wav")
        RecordingWorkAudio.write(voice,accompaniment,RecordingWorkAudio.Timing(0.0,2.0,0.0),
            RecordingWorkAudio.Trim(1/44100.0,4/44100.0),byteArrayOf(),result)
        val data = ByteBuffer.wrap(result.readBytes()).order(ByteOrder.LITTLE_ENDIAN)
        assertArrayEquals(shortArrayOf(3550,4450,850,850,850,850),ShortArray(6) { data.getShort(44+2*it) })
    }

    private fun wave(name:String, pcm:ShortArray):File = folder.newFile(name).apply {
        RandomAccessFile(this,"rw").use { file ->
            AudioFiles.wavHeader(file,pcm.size.toLong()/2)
            for (sample in pcm) file.writeShort(java.lang.Short.reverseBytes(sample).toInt())
        }
    }
}
