package remix.myplayer.karaoke

import kotlin.math.*

/** 无平台依赖的PCM与音高计算，静音和不稳定周期不返回音高。 */
object AudioMath {
 data class Pitch(val hz:Double,val confidence:Double)
 fun pitch(samples:ShortArray,count:Int,rate:Int=44100):Pitch {
  if(count<512)return Pitch(0.0,0.0)
  val mean=(0 until count).sumOf{samples[it].toDouble()}/count
  val energy=(0 until count).sumOf{val x=samples[it]-mean;x*x}/count
  if(energy<900.0)return Pitch(0.0,0.0)
  val low=max(2,rate/1200);val high=min(count/2,rate/65);val scores=DoubleArray(high+2)
  for(lag in low..high){var cross=0.0;var a=0.0;var b=0.0;var i=0;while(i<count-lag){val x=samples[i]-mean;val y=samples[i+lag]-mean;cross+=x*y;a+=x*x;b+=y*y;i+=2};scores[lag]=if(a*b>0)cross/sqrt(a*b)else 0.0}
  for(lag in low+1 until high){val score=scores[lag];if(score>=.82&&score>=scores[lag-1]&&score>scores[lag+1]){val divisor=scores[lag-1]-2*score+scores[lag+1];val correction=if(abs(divisor)>1e-9).5*(scores[lag-1]-scores[lag+1])/divisor else 0.0;return Pitch(rate/(lag+correction.coerceIn(-.5,.5)),score)}}
  return Pitch(0.0,0.0)
 }
 fun mix(voice:Short,music:Short,voiceGain:Double,musicGain:Double):Short =
  (voice.toDouble()*voiceGain+music.toDouble()*musicGain).roundToInt().coerceIn(-32768,32767).toShort()
}
