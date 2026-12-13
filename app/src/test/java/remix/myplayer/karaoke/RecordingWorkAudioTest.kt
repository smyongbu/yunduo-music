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

    @Test fun discardsMicrophoneFramesCapturedBeforeTheAccompanimentStarts() {
        val clock = RecordingWorkAudio.PlaybackClock(12.1125, 1.5, 1_000_000_000)
        assertEquals(2205, clock.startOfCapture(12.0, 800_000_000, 2205).skip)

        val first = clock.startOfCapture(12.0, 900_000_000, 2205)
        assertEquals(1103, first.skip)
        assertEquals(12.0 + 0.5 * 1.5 / 44100, first.position, 1e-9)
    }

    @Test fun preservesTheActualPlaybackPositionWhenRecordingBeginsAfterTheSeek() {
        val clock = RecordingWorkAudio.PlaybackClock(12.1125, 1.5, 1_000_000_000)
        val first = clock.startOfCapture(12.0, 950_000_000, 2205)
        assertEquals(0, first.skip)
        assertEquals(12.0375, first.position, 1e-9)
    }

    @Test fun denoisesQuietVoiceAcrossBlocksBeforeAddingBacking() {
        val pcm = ShortArray(20000) { if (it % 4 < 2) 64 else -64 }
        val voice = wave("quiet.wav",pcm)
        val before = voice.readBytes()
        val backing = wave("music.wav",ShortArray(pcm.size) { 10000 })
        val result = folder.newFile("work.wav")
        val frames = RecordingWorkAudio.write(voice,backing,RecordingWorkAudio.Timing(0.0,1.0,0.0),
            null,byteArrayOf(),result,denoise=true)
        assertEquals(10000L,frames)
        assertArrayEquals(before,voice.readBytes())
        val data = ByteBuffer.wrap(result.readBytes()).order(ByteOrder.LITTLE_ENDIAN)
        for (i in pcm.indices) assertEquals(4500.0,data.getShort(44+2*i).toDouble(),10.0)
    }

    @Test fun exportsEditedVocalWithTrimGainAndClipping() {
        val voice = wave("vocal.wav", shortArrayOf(10,20,100,-200,20000,-20000,70,80))
        val result = folder.newFile("edited.wav")
        RecordingWorkAudio.write(voice,null,RecordingWorkAudio.Timing(0.0,1.0,0.0),
            RecordingWorkAudio.Trim(1/44100.0,3/44100.0),byteArrayOf(),result,gain=2.0)
        val data=ByteBuffer.wrap(result.readBytes()).order(ByteOrder.LITTLE_ENDIAN)
        assertEquals(8,data.getInt(40))
        assertArrayEquals(shortArrayOf(200,-400,32767,-32768),ShortArray(4) { data.getShort(44+2*it) })
    }

    private fun wave(name:String, pcm:ShortArray):File = folder.newFile(name).apply {
        RandomAccessFile(this,"rw").use { file ->
            AudioFiles.wavHeader(file,pcm.size.toLong()/2)
            for (sample in pcm) file.writeShort(java.lang.Short.reverseBytes(sample).toInt())
        }
    }
}
