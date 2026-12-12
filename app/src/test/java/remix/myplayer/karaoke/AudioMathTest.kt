package remix.myplayer.karaoke

import org.junit.Assert.*
import org.junit.Test
import remix.myplayer.service.playback.KaraokeGuideClock
import kotlin.math.*
import kotlin.random.Random

class AudioMathTest {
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
