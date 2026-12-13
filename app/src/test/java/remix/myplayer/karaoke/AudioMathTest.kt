package remix.myplayer.karaoke

import org.junit.Assert.*
import org.junit.Test
import java.nio.ByteBuffer
import remix.myplayer.service.playback.KaraokeGuideClock
import kotlin.math.*
import kotlin.random.Random

class AudioMathTest {
 @Test fun monitorKeepsTimeAcrossInputChunks() {
  val converter=MonitorResampler()
  val buffer=ByteBuffer.allocate(96000)
  repeat(44100) { converter.append(830,buffer) }
  assertEquals(96000,buffer.position())
  assertEquals(830,buffer.getShort(95998).toInt())
  converter.reset()
  buffer.clear()
  repeat(441) { converter.append(0,buffer) }
  assertEquals(960,buffer.position())
  assertEquals(0,buffer.getShort(0).toInt())
 }

 @Test fun monitorOutputVolumeRaisesQuietVoiceAndLimitsLoudPeaks() {
  val gain = MonitorOutputGain()
  fun settled(input: Double): Double {
   repeat(9000) { gain.process(input) }
   return gain.process(input)
  }
  gain.configure(MonitorOutputGain.DEFAULT_VOLUME, headphones = true)
  assertEquals(.07, settled(.04), .0001)
  gain.configure(MonitorOutputGain.MAX_VOLUME, headphones = true)
  assertEquals(.12, settled(.04), .0001)
  assertTrue(abs(gain.process(1.5)) in 0.60..0.88)
  assertTrue(abs(gain.process(-1.5)) in 0.60..0.88)
  gain.configure(MonitorOutputGain.MAX_VOLUME, headphones = false)
  assertEquals(.05, gain.process(.04), .0001)
  gain.configure(0.0, headphones = false)
  assertEquals(0.0, settled(.04), .0001)
 }

 @Test fun headphoneMonitorMakesQuietVoiceAudibleBeforeDenoising() {
  val input=ShortArray(2205){(78*sin(2*PI*220*it/44100)).roundToInt().toShort()}
  val original=input.copyOf()
  val gain=MonitorInputGain()
  val filter=MonitorDenoiser()
  var power=0.0
  repeat(20){
   power=0.0
   for(offset in input.indices step 441){
    val samples=gain.prepare(input,offset,441,true)
    val filtered=filter.filter(samples,441)
    for(i in 0 until 441)power+=filtered[i]*filtered[i]
   }
  }
  assertTrue(sqrt(power/input.size)>.02)
  assertArrayEquals(original,input)
  assertArrayEquals(original,gain.prepare(input,0,input.size,false))
  val loud=shortArrayOf(Short.MAX_VALUE,Short.MIN_VALUE)
  assertArrayEquals(loud,gain.prepare(loud,0,loud.size,true).copyOf(2))
 }

 @Test fun monitorLearnsQuietNoiseAndKeepsVoiceAndDryInput() {
  val filter=MonitorDenoiser()
  val random=Random(42)
  val samples=ShortArray(2205){ random.nextInt(-160,161).toShort() }
  val original=samples.copyOf()
  repeat(20){filter.filter(samples,samples.size)}
  val output=filter.filter(samples,samples.size)
  assertTrue(output.sumOf{it*it} < .3*samples.sumOf{(it/32768.0).pow(2)})
  assertArrayEquals(original,samples)
  val singing=tone(440.0)
  val voice=filter.filter(singing,singing.size).take(singing.size)
  assertTrue(voice.sumOf{it*it} > .8*singing.sumOf{(it/32768.0).pow(2)})
  assertTrue(filter.filter(shortArrayOf(0),1)[0].isFinite())
 }

 @Test fun guideClockCatchesUpWithoutOscillatingNearTheThreshold() {
  val clock=KaraokeGuideClock()
  assertEquals(1f,clock.update(42),0f)
  assertEquals(1.06f,clock.update(151),0f)
  assertEquals(1.06f,clock.update(32),0f)
  assertEquals(1f,clock.update(15),0f)
  assertEquals(1f,clock.update(30),0f)
  assertEquals(.94f,clock.update(-90),0f)
  assertEquals(.94f,clock.update(-26),0f)
  clock.reset()
  assertEquals(1f,clock.update(-26),0f)
 }

 @Test fun changingPreviewToneKeepsTheReverbTail() {
  val effects=KaraokeVocalEffects()
  effects.configure(KaraokeMonitor.Settings(KaraokeMonitor.Tone(0.0,0.0,-19.0,2.0),.12,false))
  assertTrue(effects.process(.75)<.75)
  effects.configure(KaraokeMonitor.Settings(KaraokeMonitor.Tone(1.0,1.0,-24.0,3.0),.35,true))
  val delayed=DoubleArray(AudioFiles.RATE/8) { effects.process(0.0) }
  assertTrue(delayed.all(Double::isFinite))
  assertTrue(delayed.drop(2048).any { abs(it)>.001 })
 }

 private fun tone(hz:Double)=ShortArray(2048){(12000*sin(2*PI*hz*it/44100)).toInt().toShort()}
 @Test fun knownNotes(){for(hz in listOf(110.0,220.0,440.0,880.0)){val p=AudioMath.pitch(tone(hz),2048);assertEquals(hz,p.hz,hz*.01);assertTrue(p.confidence>.95)}}
 @Test fun silenceAndNoiseAreNotNotes(){assertEquals(0.0,AudioMath.pitch(ShortArray(2048),2048).hz,0.0);val random=Random(42);assertEquals(0.0,AudioMath.pitch(ShortArray(2048){random.nextInt(-12000,12000).toShort()},2048).hz,0.0)}
 @Test fun dcDoesNotChangePitch(){val samples=tone(220.0).map{(it+4000).toShort()}.toShortArray();assertEquals(220.0,AudioMath.pitch(samples,2048).hz,2.2)}
 @Test fun mixSaturatesAndHonorsGains(){assertEquals(32767,AudioMath.mix(30000,30000,1.0,1.0).toInt());assertEquals(-32768,AudioMath.mix(-30000,-30000,1.0,1.0).toInt());assertEquals(500,AudioMath.mix(1000,-500,.75,.5).toInt());assertEquals(0,AudioMath.mix(30000,10000,0.0,0.0).toInt())}
}
