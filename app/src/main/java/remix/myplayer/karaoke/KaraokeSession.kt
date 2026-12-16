package remix.myplayer.karaoke

import android.content.Context
import android.media.AudioDeviceInfo
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioTimestamp
import android.media.MediaRecorder
import android.os.Build
import android.os.SystemClock
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONArray
import org.json.JSONObject
import java.io.*
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.*

private const val MIN_RECORDING_FRAMES = 3L * 44100

/** 录音只写应用私有目录，原曲与模型规范源不会被改写。 */
class KaraokeSession private constructor(private val context:Context){
 private val correctionPack by lazy { CorrectionModelPack(context) }
 private val root=File(context.noBackupFilesDir,"karaoke/recordings").apply{mkdirs()}
 private val scope=CoroutineScope(SupervisorJob()+Dispatchers.IO)
 private val mixLock=kotlinx.coroutines.sync.Mutex()
 private val referenceLock=Mutex()
 private val stopping=AtomicBoolean(false)
 @Volatile private var job:Job?=null
 @Volatile private var reserved=false
 @Volatile private var capture:AudioRecord?=null
 @Volatile private var microphoneId=0
 private var liveJob:Job?=null
 @Volatile private var liveSong=""
 @Volatile private var livePitch=0.0
 private val liveFrames=ArrayDeque<Triple<Double,Double,Double>>()

 @Synchronized fun startLive(songId:String, position:suspend ()->Double, onError:(String)->Unit) {
  check(!isRecording() && liveJob?.isCompleted!=false){"麦克风正在使用"}
  val preferredId=microphoneId
  synchronized(liveFrames){liveFrames.clear()}
  livePitch=0.0
  liveSong=songId
  liveJob=scope.launch {
   val monitor=KaraokeMonitor()
   var recorder:AudioRecord?=null
   try {
    val minimum=AudioRecord.getMinBufferSize(44100,AudioFormat.CHANNEL_IN_MONO,AudioFormat.ENCODING_PCM_16BIT)
    check(minimum>0){"设备不支持麦克风采样率"}
    val input=AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION,44100,AudioFormat.CHANNEL_IN_MONO,
     AudioFormat.ENCODING_PCM_16BIT,max(minimum*2,8192))
    recorder=input
    check(input.state==AudioRecord.STATE_INITIALIZED){"无法初始化麦克风"}
    val preferred=if(Build.VERSION.SDK_INT>=23 && preferredId!=0)
     inputDevices().firstOrNull{it.id==preferredId} ?: error("麦克风已断开，请在调音中重新选择")
    else null
    if(Build.VERSION.SDK_INT>=23 && preferred!=null)
     check(input.setPreferredDevice(preferred)){"系统无法启用所选麦克风"}
    input.startRecording()
    check(input.recordingState==AudioRecord.RECORDSTATE_RECORDING){"麦克风不可用"}
    val samples=ShortArray(2205)
    var routeReady=preferred==null
    var routeAttempts=0
    var last=-1.0
    while(isActive) {
     val count=readMicrophone(input,samples,samples.size,monitor,routeReady)
     ensureActive()
     check(count>0){"无法读取麦克风"}
     if(Build.VERSION.SDK_INT>=23 && preferred!=null && !routeReady) {
      routeReady=matchesMicrophone(input.routedDevice,preferred)
      check(routeReady || ++routeAttempts<12){"系统未使用所选麦克风，请重新选择"}
      if(!routeReady)continue
     }
     val time=position()-count/(2.0*44100)
     if(time<0){livePitch=0.0;continue}
     val hz=AudioMath.pitch(samples,count).hz
     val level=sqrt((0 until count).sumOf{samples[it].toDouble()*samples[it]}/count)/32768
     synchronized(liveFrames) {
      if(time<last || time-last>.7)liveFrames.clear()
      if(round(time/.05)!=round(last/.05)) {
       liveFrames.addLast(Triple(time,hz,level))
       while(liveFrames.size>400)liveFrames.removeFirst()
      }
     }
     last=time
     livePitch=hz
    }
   } catch(e:CancellationException){throw e}
   catch(e:Exception){onError(e.message?:"无法开始实时跟唱")}
   finally {
    monitor.close()
    monitorRoute=""
    runCatching{recorder?.stop()}
    recorder?.release()
    livePitch=0.0
    liveSong=""
    synchronized(liveFrames){liveFrames.clear()}
   }
  }
 }
 @Synchronized fun stopLive():Job? {
  liveSong=""
  return liveJob?.also{it.cancel()}
 }
 fun isLive()=liveSong.isNotEmpty()
 fun stopLiveOnSongChange(songId:String) {
  if(liveSong.isNotEmpty() && liveSong!=songId)stopLive()
 }
 fun liveSnapshot(position:Double):JSONObject = JSONObject().put("songId",liveSong).put("pitchHz",livePitch)
  .put("frames",synchronized(liveFrames){
   JSONArray(liveFrames.filter{it.first in position-4..position+4}
    .map{JSONArray(listOf(it.first,it.second,it.third))})
  })

 private fun inputDevices(): List<AudioDeviceInfo> =
  if(Build.VERSION.SDK_INT>=23)
   (context.getSystemService(Context.AUDIO_SERVICE) as AudioManager)
    .getDevices(AudioManager.GET_DEVICES_INPUTS).filter { microphoneLabel(it)!=null }
    .distinctBy { if(it.type==AudioDeviceInfo.TYPE_BUILTIN_MIC) 0 else it.id }
  else emptyList()

 private fun microphoneLabel(device:AudioDeviceInfo):String? {
  val kind=when(device.type) {
   AudioDeviceInfo.TYPE_BUILTIN_MIC -> return "手机麦克风"
   AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
   AudioDeviceInfo.TYPE_BLE_HEADSET, AudioDeviceInfo.TYPE_USB_HEADSET -> "耳机麦克风"
   AudioDeviceInfo.TYPE_USB_DEVICE, AudioDeviceInfo.TYPE_USB_ACCESSORY,
   AudioDeviceInfo.TYPE_LINE_ANALOG, AudioDeviceInfo.TYPE_LINE_DIGITAL -> "外接麦克风"
   else -> return null
  }
  return listOf(kind,device.productName.toString().trim()).filter{it.isNotEmpty()}.joinToString(" · ")
 }

 fun microphones():JSONObject = JSONObject().put("selected",microphoneId)
  .put("devices",JSONArray(inputDevices().map { JSONObject().put("id",it.id).put("label",microphoneLabel(it)) }))

 @Synchronized fun selectMicrophone(id:Int):JSONObject {
  check(!isRecording() && liveJob?.isCompleted!=false){"请先结束录音或实时跟唱"}
  require(id==0 || inputDevices().any{it.id==id}){"麦克风已断开，请重新选择"}
  microphoneId=id
  return microphones()
 }
 @Volatile private var monitorSettings=KaraokeMonitor.Settings(KaraokeMonitor.Tone(0.0,0.0,-19.0,2.0),.12,false)
 @Volatile private var monitorRoute=""
 @Volatile private var monitorError=false
 @Volatile private var monitorVolumeLimit=0

 // 采集时每 10 毫秒交给耳返一次，音准、录音时间轴仍使用 50 毫秒窗口。
 private fun readMicrophone(recorder: AudioRecord, samples: ShortArray, size: Int,
                            monitor: KaraokeMonitor, routeReady: Boolean = true): Int {
  val settings=monitorSettings
  if (!routeReady || !settings.enabled || monitorError) {
   monitor.close()
   monitorRoute=""
   return recorder.read(samples,0,size)
  }
  var offset=0
  while (offset<size) {
   val count=recorder.read(samples,offset,minOf(441,size-offset))
   if (count<=0) return if (offset>0) offset else count
   if (!monitorError && monitorSettings.enabled) {
    try {
     monitor.write(samples,offset,count,settings)
     monitorVolumeLimit=(monitor.volumeLimit*100).toInt()
     monitorRoute=monitor.route
    } catch (failure: Exception) {
     monitor.close()
     monitorRoute=""
     monitorError=true
     android.util.Log.w("K歌耳返","输出失败",failure)
    }
   }
   offset+=count
  }
  return offset
 }
 internal fun monitorSettings() = monitorSettings
 fun setMonitor(preset:String,reverb:Double,enabled:Boolean,denoise:Boolean,volume:Double) {
  val tone=when(preset) {
   "off" -> KaraokeMonitor.Tone(0.0,0.0,0.0,1.0)
   "natural" -> KaraokeMonitor.Tone(0.0,0.0,-19.0,2.0)
   "warm" -> KaraokeMonitor.Tone(3.0,-1.5,-22.0,2.4)
   "bright" -> KaraokeMonitor.Tone(-2.0,3.0,-21.0,2.6)
   "ktv" -> KaraokeMonitor.Tone(1.0,1.0,-24.0,3.0)
   else -> error("未知调音预设")
  }
  require(reverb in 0.0..1.0){"混响强度无效"}
  if(!enabled || !monitorSettings.enabled)monitorError=false
  require(volume in 0.0..MonitorOutputGain.MAX_VOLUME){"耳返音量无效"}
  monitorSettings=KaraokeMonitor.Settings(tone,reverb,enabled,denoise,volume)
 }
 @Volatile private var state=JSONObject().put("status","idle")
 @Volatile private var reference=emptyList<Pair<Double,Double>>()
 @Volatile private var referenceKey=""
 @Volatile private var referenceStatus=""
 @Volatile private var referenceEngine=""
 @Volatile private var analysis = Analysis(0L, DoubleArray(0), emptyList())
 private data class Analysis(val revision:Long, val rms:DoubleArray, val notes:List<Pair<Double,Double>>, val hop:Double=.01)
 private var referenceJob:Job?=null
 private val pitches=ArrayDeque<Triple<Double,Double,Double>>()
 var onDone:(()->Unit)?=null
 init {
  // 进程被系统终止后，恢复已经写入磁盘的完整PCM帧。
  root.listFiles().orEmpty().filter{it.isDirectory}.forEach{dir->runCatching{
   val meta=JSONObject(File(dir,"record.json").readText())
   if(meta.optString("status")=="recording"){
    val voice=File(dir,"voice.wav");val part=File(dir,"voice.wav.part");val source=if(voice.isFile)voice else part
    val frames=(source.length()-44)/4
    if(frames>=MIN_RECORDING_FRAMES){RandomAccessFile(source,"rw").use{f->f.setLength(44+frames*4);AudioFiles.wavHeader(f,frames);f.fd.sync()};if(source==part)check(part.renameTo(voice));meta.put("status","complete").put("duration",frames/44100.0).put("recovered",true);atomicMeta(dir,meta)}
    else discardShortTake(dir)
   }
  }}
 }
 fun isRecording()=reserved||job?.isActive==true
 fun snapshot(position:Double):JSONObject {
  val data=JSONObject(state.toString())
  val route=monitorRoute
  data.put("monitorRoute",route).put("monitorError",monitorError)
   .put("monitorVolumeLimit",if(route.isEmpty())0 else monitorVolumeLimit)
  data.put("analysisRevision",analysis.revision)
  data.put("referenceStatus",referenceStatus)
  data.put("referenceEngine",referenceEngine)
  synchronized(pitches){data.put("pitches",JSONArray(pitches.filter{it.first in position-8..position+8}.map{JSONArray(listOf(it.first,it.second,it.third))}))}
  return data
 }
 fun analysisFor(revision:Long):JSONObject {
  val current=analysis
  check(current.revision==revision){"音准数据正在更新"}
  return JSONObject()
   .put("rms",JSONArray(current.rms.map { round(it*100_000)/100_000 }))
   .put("hop",current.hop)
   .put("pitches",JSONArray(current.notes.map { JSONArray(listOf(it.first,it.second)) }))
 }

 private suspend fun measureVocalLevel(vocals:File):DoubleArray = RandomAccessFile(vocals,"r").use{file->
  val coroutine=currentCoroutineContext()
  val frames=((file.length()-44)/4).coerceAtLeast(0)
  val window=2205
  val samples=DoubleArray(((frames+window-1)/window).toInt())
  val bytes=ByteArray(window*4)
  val pcm=ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
  file.seek(44)
  for(i in samples.indices){
   coroutine.ensureActive()
   val count=min(window.toLong(),frames-i.toLong()*window).toInt()
   file.readFully(bytes,0,count*4)
   pcm.position(0)
   var power=0.0
   repeat(count){
    val value=(pcm.short.toInt()+pcm.short.toInt())/65536.0
    power+=value*value
   }
   samples[i]=sqrt(power/count)
  }
  samples
 }

 private suspend fun estimateReference(vocals:File):List<Pair<Double,Double>> = RandomAccessFile(vocals,"r").use{file->
  val job=currentCoroutineContext()
  val frames=(file.length()-44)/4
  val window=2205
  val bytes=ByteArray(window*4)
  val pcm=ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
  val mono=ShortArray(window/4)
  val notes=mutableListOf<Pair<Double,Double>>()
  file.seek(44)
  for(frame in 0L until frames step window.toLong()){
   job.ensureActive()
   val sourceCount=min(window.toLong(),frames-frame).toInt()
   file.readFully(bytes,0,sourceCount*4)
   pcm.position(0)
   val count=sourceCount/4
   repeat(count){i->
    var sum=0
    repeat(8){sum+=pcm.short.toInt()}
    mono[i]=(sum/8).toShort()
   }
   val hz=AudioMath.pitch(mono,count,11025).hz
   if(hz>0)notes.add(frame/44100.0 to hz)
  }
  notes
 }
 @Synchronized fun reserve(songId:String,title:String,accompaniment:File,position:Double,lyricTimes:List<Double>,source:JSONObject,speed:Double):String {
  check(!reserved&&job?.isActive!=true){"已有录音任务"};check(accompaniment.isFile){"请先生成伴奏"}
  val selectedMicrophone=microphoneId
  check(selectedMicrophone==0 || inputDevices().any{it.id==selectedMicrophone}){"麦克风已断开，请在调音中重新选择"}
  source.put("microphoneId",selectedMicrophone)
  val id=UUID.randomUUID().toString();val dir=File(root,id).apply{mkdirs()}
  File(dir,"record.json").writeText(source.put("id",id).put("songId",songId).put("title",title).put("accompaniment",accompaniment.path).put("offset",position.coerceAtLeast(0.0)).put("rate",speed).put("delayMs",0).put("lyricTimes",JSONArray(lyricTimes)).put("created",System.currentTimeMillis()).put("status","recording").toString())
  reserved=true;state=JSONObject().put("status","starting").put("id",id).put("title",title);return id
 }
 fun failStart(message:String){reserved=false;state=JSONObject().put("status","failed").put("error",message)}
 internal fun start(id:String, startPlayback:suspend ()->Unit, playbackClock:suspend ()->RecordingWorkAudio.PlaybackClock?){
  if(job?.isActive==true)return
  stopping.set(false);synchronized(pitches){pitches.clear()}
  job=scope.launch {
   val dir=directory(id);val meta=JSONObject(File(dir,"record.json").readText());var frames=0L
   val requestedStart=meta.getDouble("offset")
   var position=requestedStart
   var speed=meta.optDouble("rate",1.0)
   val cues=meta.getJSONArray("lyricTimes")
   val scoring=KaraokeNoteScore(reference,(0 until cues.length()).map{cues.getDouble(it)})
   val monitor=KaraokeMonitor()
   var score:JSONObject?=null
   try {
    val minimum=AudioRecord.getMinBufferSize(44100,AudioFormat.CHANNEL_IN_MONO,AudioFormat.ENCODING_PCM_16BIT);check(minimum>0){"设备不支持录音采样率"}
    val recorder=AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION,44100,AudioFormat.CHANNEL_IN_MONO,AudioFormat.ENCODING_PCM_16BIT,max(minimum*2,8192));capture=recorder
    check(recorder.state==AudioRecord.STATE_INITIALIZED){"无法初始化麦克风"}
    val selectedMicrophone=meta.optInt("microphoneId")
    val input=if(Build.VERSION.SDK_INT>=23 && selectedMicrophone!=0)
     inputDevices().firstOrNull{it.id==selectedMicrophone} ?: error("麦克风已断开，请在调音中重新选择")
    else null
    if(Build.VERSION.SDK_INT>=23 && input!=null){
     check(recorder.setPreferredDevice(input)){"系统无法启用所选麦克风，请重新选择"}
    }
    recorder.startRecording()
    check(recorder.recordingState==AudioRecord.RECORDSTATE_RECORDING){"麦克风不可用"}
    var actual:AudioDeviceInfo?=null
    var capturedFrames=0L
    if(Build.VERSION.SDK_INT>=23 && input!=null){
     val warmup=ShortArray(2205)
     for(attempt in 1..12){
      if(stopping.get()){
       discardShortTake(dir)
       state=JSONObject().put("status","discarded").put("id",id)
       return@launch
      }
      val count=recorder.read(warmup,0,warmup.size)
      check(count>0){"无法读取所选麦克风"}
      capturedFrames+=count
      actual=recorder.routedDevice
      if(matchesMicrophone(actual,input))break
     }
     check(matchesMicrophone(actual,input)){"系统未使用所选麦克风，请重新选择"}
    }
    if(!stopping.get())startPlayback()
    val playbackDeadline=SystemClock.elapsedRealtime()+8000
    val stamp=AudioTimestamp()
    val maxFrames=44100L*3600
    val part=File(dir,"voice.wav.part");RandomAccessFile(part,"rw").use{out->out.setLength(44);out.seek(44);val input=ShortArray(2205);var nextScore=44100L
     while(!stopping.get()&&frames<maxFrames){
      val remaining=minOf(input.size.toLong(),maxFrames-frames).toInt()
      var n=readMicrophone(recorder,input,remaining,monitor)
      if(stopping.get())break
      check(n>0){"录音读取失败"}
      if(frames==0L){
       // 播放器和麦克风使用同一单调时钟，丢弃伴奏开始前的预热采样。
       val completedAt=System.nanoTime()
       val firstFrame=capturedFrames
       capturedFrames+=n
       val firstSampleTime=if(Build.VERSION.SDK_INT>=24 &&
        recorder.getTimestamp(stamp,AudioTimestamp.TIMEBASE_MONOTONIC)==AudioRecord.SUCCESS)
        stamp.nanoTime+((firstFrame-stamp.framePosition)*1e9/44100).roundToLong()
       else completedAt-(n*1e9/44100).roundToLong()
       check(SystemClock.elapsedRealtime()<playbackDeadline){"伴奏没有开始播放，请重试"}
       val clock=playbackClock() ?: continue
       val begin=clock.startOfCapture(requestedStart,firstSampleTime,n)
       if(begin.skip==n)continue
       if(begin.skip>0)input.copyInto(input,0,begin.skip,n)
       n-=begin.skip
       position=begin.position.coerceAtLeast(requestedStart)
       speed=clock.rate
       atomicMeta(dir,meta.put("offset",position).put("rate",speed))
      }
      if(stopping.get())break
      val pcm=ByteBuffer.allocate(n*4).order(ByteOrder.LITTLE_ENDIAN);var level=0.0
      for(i in 0 until n){pcm.putShort(input[i]);pcm.putShort(input[i]);level+=input[i].toDouble()*input[i]};out.write(pcm.array());frames+=n
      val pitch=AudioMath.pitch(input,n)
      val sampleTime=position+(frames-n)/44100.0*speed
      scoring.capture(sampleTime,pitch.hz)
      if(frames>=nextScore || frames==n.toLong()){
       if(Build.VERSION.SDK_INT>=23)actual=recorder.routedDevice
       if(frames>=nextScore){score=scoring.result()?.toJson();nextScore+=44100L}
      }
      val rms=sqrt(level/n)/32768
      if(sampleTime>=0)synchronized(pitches){pitches.addLast(Triple(sampleTime,pitch.hz,rms));while(pitches.size>400)pitches.removeFirst()}
      state=JSONObject().put("status","recording").put("id",id).put("songId",meta.getString("songId")).put("title",meta.getString("title")).put("seconds",frames/44100.0).put("level",rms).put("pitchHz",pitch.hz).put("confidence",pitch.confidence).put("noteScore",score)
       .put("activeMicrophone",actual?.let{microphoneLabel(it)?:it.productName.toString()})
     }
     if(frames>=MIN_RECORDING_FRAMES){AudioFiles.wavHeader(out,frames);out.fd.sync()}
    }
    if(frames<MIN_RECORDING_FRAMES){
     discardShortTake(dir)
     synchronized(pitches){pitches.clear()}
     state=JSONObject().put("status","discarded").put("id",id)
     return@launch
    }
    score=scoring.result()?.toJson()
    check(part.renameTo(File(dir,"voice.wav"))){"无法保存录音"};meta.put("status","complete").put("duration",frames/44100.0).put("noteScore",score);atomicMeta(dir,meta)
    state=JSONObject().put("status","complete").put("id",id).put("songId",meta.getString("songId")).put("title",meta.getString("title")).put("seconds",frames/44100.0).put("noteScore",score)
    android.util.Log.i("K歌录音正常","录音已保存")
   }catch(e:Throwable){state=JSONObject().put("status","failed").put("id",id).put("error",e.message?:"录音失败");android.util.Log.e("K歌录音错误",e.javaClass.simpleName)}
   finally{monitor.close();monitorRoute="";runCatching{capture?.stop()};capture?.release();capture=null;reserved=false;onDone?.invoke()}
  }
 }
 private fun discardShortTake(dir:File) {
  for(name in listOf("voice.wav.part","voice.wav","record.json")){
   val file=File(dir,name)
   if(file.exists())check(file.delete()){"无法清理过短录音"}
  }
  dir.delete()
 }
 private fun matchesMicrophone(actual:AudioDeviceInfo?,preferred:AudioDeviceInfo):Boolean =
  actual?.id==preferred.id ||
   (preferred.type==AudioDeviceInfo.TYPE_BUILTIN_MIC && actual?.type==AudioDeviceInfo.TYPE_BUILTIN_MIC)

 fun stop(){stopping.set(true)}
 fun clearTakeFeedback() {
  check(!isRecording()){"请先停止并保存录音"}
  synchronized(pitches){pitches.clear()}
  state=JSONObject().put("status","idle")
 }
 private fun directory(id:String):File {require(id.matches(Regex("[a-f0-9-]{36}"))){"录音编号无效"};return File(root,id)}
 private fun atomicMeta(dir:File,meta:JSONObject){val part=File(dir,"record.json.part");part.writeText(meta.toString());check(part.renameTo(File(dir,"record.json")))}
 fun list():JSONArray=JSONArray(root.listFiles().orEmpty().filter{it.isDirectory}.mapNotNull{dir->
  runCatching {
   val meta=JSONObject(File(dir,"record.json").readText())
   if(meta.optString("status")!="complete") return@runCatching null
   val work=meta.has("completedFile")
   if(!File(dir,if(work) workFileName(meta) else "voice.wav").isFile) return@runCatching null
   val tuned=File(dir,"tuned.wav")
   if (tuned.isFile && tuned.length()>44) meta.put("correctionVersion",tuned.lastModified())
   val backing=recordedBacking(meta)
   meta.remove("accompaniment")
   meta.put("backingAvailable",backing?.isFile==true)
   meta.put("referenceAvailable",backing?.parentFile?.let { File(it,"vocals.wav").isFile } == true)
   meta.put("pitcherInstalled",correctionPack.available())
   val mixed=storedMixFile(dir,meta).isFile
   meta.put("mixed",mixed)
   if(!mixed) meta.remove("mixSettings")
   meta.remove("mixFile")
   meta.put("delay",meta.optInt("delayMs").coerceIn(0,800)/1000.0)
   meta
  }.getOrNull()
 }.sortedByDescending{it.optLong("created")})
 fun coverFile(id:String, version:String):File {
  require(version.matches(Regex("[a-f0-9-]{36}"))) { "封面编号无效" }
  return File(directory(id),"cover-$version.jpg")
 }
 @Synchronized fun saveWork(id:String, work:JSONObject) {
  val dir=directory(id)
  val meta=JSONObject(File(dir,"record.json").readText())
  check(meta.optString("status")=="complete") { "录音尚未保存" }
  atomicMeta(dir,meta.put("work",workFields(work,meta.getDouble("duration"))))
 }
 private fun workFields(work:JSONObject, duration:Double):JSONObject {
  val fields=JSONObject()
  for(key in listOf("title","artist","album","genre")) {
   val value=work.getString(key)
   require(value.length<=200) { "作品信息过长" }
   fields.put(key,value)
  }
  val lyrics=work.optString("lyrics")
  require(lyrics.length<=20000) { "歌词过长" }
  fields.put("lyrics",lyrics)
  for (key in listOf("lyricCues","lyricEdits")) work.optJSONArray(key)?.let { entries ->
   require(entries.length()<=4000) { "歌词行数过多" }
   val cleaned=JSONArray()
   var total=0
   var previous=Double.NEGATIVE_INFINITY
   repeat(entries.length()) { index ->
    val cue=entries.getJSONObject(index)
    val time=cue.getDouble("time")
    val text=cue.getString("text")
    total+=text.length
    require(time.isFinite() && time>=previous && time in -86400.0..86400.0 && total<=60000 &&
     (key!="lyricCues" || time in 0.0..(duration+.001))) { "歌词时间或长度无效" }
    cleaned.put(JSONObject().put("time",time).put("text",text))
    previous=time
   }
   fields.put(key,cleaned)
  }
  for (key in listOf("trim","lyricsTrim")) work.optJSONObject(key)?.let { trim ->
   val start=trim.getDouble("start")
   val end=trim.getDouble("end")
   require(start.isFinite() && end.isFinite() && start>=0 && start<end && end<=duration+.001) { "录音选段无效" }
   fields.put(key,JSONObject().put("start",start).put("end",end.coerceAtMost(duration)))
  }
  return fields
 }
 @Synchronized fun setCover(id:String, preset:String, jpeg:ByteArray? = null):String {
  require(preset.isEmpty() || preset.matches(Regex("preset:[0-3]"))) { "封面选项无效" }
  val dir=directory(id)
  val meta=JSONObject(File(dir,"record.json").readText())
  check(meta.optString("status")=="complete") { "录音尚未保存" }
  val previous=meta.optString("customCover")
  val version=if(jpeg!=null) UUID.randomUUID().toString() else null
  val photo=version?.let { coverFile(id,it) }
  val next=if(version!=null) "photo:$version" else preset
  try {
   if(photo!=null && jpeg!=null) photo.outputStream().use { it.write(jpeg); it.fd.sync() }
   meta.put("customCover",next)
   atomicMeta(dir,meta)
  } catch(e:Exception) {
   photo?.delete()
   throw e
  }
  if(previous.startsWith("photo:")) coverFile(id,previous.removePrefix("photo:")).delete()
  return next
 }
 private fun recordedBacking(meta:JSONObject):File? =
  meta.optString("accompaniment").takeIf { it.isNotBlank() }?.let { File(it) }
 private fun recordedMeta(id:String):JSONObject = JSONObject(File(directory(id),"record.json").readText()).also { meta ->
  check(meta.optString("status")=="complete") {"录音尚未保存"}
 }
 fun backingFile(id:String):File = recordedBacking(recordedMeta(id))
  ?.takeIf { it.isFile && it.length()>44 } ?: error("伴奏文件已不可用")
 fun audioFile(id:String,kind:String):File = when(kind) {
  "backing" -> backingFile(id)
  "reference" -> File(recordedBacking(recordedMeta(id))?.parentFile ?: error("原唱已不可用"),"vocals.wav")
   .takeIf { it.isFile && it.length()>44 } ?: error("原唱已不可用")
  else -> file(id,kind)
 }
 internal fun previewSource(id:String, songId:Long):KaraokeTakePreview.Source {
  val last=state
  check(last.optString("status")=="complete" && last.optString("id")==id && last.optString("songId")==songId.toString()) { "请先完成这首歌的录音" }
  val meta=JSONObject(File(directory(id),"record.json").readText())
  return KaraokeTakePreview.Source(id,file(id,"voice"),backingFile(id),meta.getDouble("offset"),
   meta.optDouble("rate",1.0).coerceIn(.25,3.0),meta.optInt("delayMs").coerceIn(0,800))
 }
 private fun workFileName(meta:JSONObject):String {
  val ext=meta.getString("completedFile").substringAfterLast('.')
  require(ext in NativeWorkAudio.extensions) { "作品格式无效" }
  return "work.$ext"
 }
 fun file(id:String,kind:String):File {
  require(kind in setOf("voice","tuned","mix","work"))
  val dir=directory(id)
  val file=when(kind) {
   "work" -> File(dir,workFileName(recordedMeta(id)))
   "mix" -> storedMixFile(dir,recordedMeta(id))
   else -> File(dir,"$kind.wav")
  }
  check(file.isFile && file.length()>44) { "音轨尚未保存" }
  return file
 }
 fun importCorrectionPack(tree:android.net.Uri) = correctionPack.install(tree)
 @Volatile private var correctingId:String?=null
 @Volatile private var cancelCorrectionRequested=false
 @Synchronized fun cancelCorrection(id:String):Boolean {
  if(correctingId!=id)return false
  cancelCorrectionRequested=true
  return true
 }
 fun correct(id:String, onProgress:(processed:Double,total:Double)->Unit):Long {
  synchronized(this){
   check(correctingId==null){"已有录音正在修音，请稍后重试"}
   cancelCorrectionRequested=false
   correctingId=id
  }
  try {
   val meta=recordedMeta(id)
   val timing=RecordingWorkAudio.Timing(meta.optDouble("offset",0.0),
     meta.optDouble("rate",1.0).coerceIn(.25,3.0),meta.optInt("delayMs").coerceIn(0,800)/1000.0)
   val destination=File(directory(id),"tuned.wav")
   val part=File(directory(id),"tuned.wav.part")
   try {
    NativeWorkAudio.correct(
     file(id,"voice"),audioFile(id,"reference"),timing,part,
     correctionPack.verifiedFolder()
    ){processed,total->
     check(!cancelCorrectionRequested){"已取消修音"}
     onProgress(processed,total)
    }
    synchronized(this){
     check(!cancelCorrectionRequested){"已取消修音"}
     check(part.renameTo(destination)) { "修音结果保存失败" }
    }
    return destination.lastModified()
   } finally { part.delete() }
  } finally { synchronized(this){correctingId=null} }
 }
 fun playbackInfo(id:String):JSONObject = recordedMeta(id)
 fun workName(id:String):String = recordedMeta(id).getString("completedFile")

 @Synchronized fun publish(
  id:String, kind:String, name:String, work:JSONObject, includeBacking:Boolean, tags:ByteArray
 ):String {
  val extension=name.substringAfterLast('.')
  require(kind in setOf("voice","tuned","mix") && extension in NativeWorkAudio.extensions && name.length<=110 &&
   name.none { it=='/' || it=='\\' || it.isISOControl() }) { "作品文件名无效" }
  val source=recordedMeta(id)
  val fields=workFields(work,source.getDouble("duration"))
  val voice=file(id,kind)
  val backing=if(includeBacking && kind!="mix") backingFile(id) else null
  val result=UUID.randomUUID().toString()
  val dir=directory(result)
  check(dir.mkdir()) { "无法创建作品目录" }
  try {
   val timing=RecordingWorkAudio.Timing(source.optDouble("offset",0.0),
    source.optDouble("rate",1.0).coerceIn(.25,3.0),source.optInt("delayMs").coerceIn(0,800)/1000.0)
   val trim=fields.optJSONObject("trim")?.let { RecordingWorkAudio.Trim(it.getDouble("start"),it.getDouble("end")) }
   val wave=File(dir,"work.wav")
   val frames=RecordingWorkAudio.write(voice,backing,timing,trim,if(extension=="wav") tags else byteArrayOf(),wave,
    denoise=kind!="mix" && work.optBoolean("denoise",false))
   if(extension!="wav") {
    NativeWorkAudio.encode(wave,File(dir,"work.$extension"),extension,frames,tags)
    check(wave.delete()) { "无法清理编码临时文件" }
   }
   fields.remove("trim")
   fields.remove("lyricsTrim")
   val cover=source.optString("customCover")
   if (cover.startsWith("photo:")) {
    val version=cover.removePrefix("photo:")
    coverFile(id,version).copyTo(coverFile(result,version))
   }
   val entry=JSONObject().put("id",result).put("status","complete").put("title",fields.getString("title"))
    .put("songId",source.optString("songId")).put("duration",frames/44100.0)
    .put("created",System.currentTimeMillis()).put("completedFile",name).put("work",fields).put("customCover",cover)
   atomicMeta(dir,entry)
   return result
  } catch(e:Exception) {
   dir.listFiles().orEmpty().forEach { it.delete() }
   dir.delete()
   throw e
  }
 }
 @Synchronized fun remove(id:String){check(correctingId!=id){"请等这条录音修音完成"};check(!isRecording()&&!mixLock.isLocked){"请等待录音或混音完成"};val dir=directory(id);dir.listFiles().orEmpty().forEach{check(it.isFile&&it.delete())};check(!dir.exists()||dir.delete())}
 private fun storedMixFile(dir:File,meta:JSONObject):File =
  File(dir,if(meta.optString("mixFile")=="mix-alt.wav") "mix-alt.wav" else "mix.wav")

 suspend fun mix(id:String,voiceGain:Double,musicGain:Double,offsetMs:Long):File=withContext(Dispatchers.IO) {
  mixLock.withLock {
   require(voiceGain in 0.0..2.0 && musicGain in 0.0..2.0 && offsetMs in -1000..1000)
   val dir=directory(id)
   val meta=recordedMeta(id)
   val voice=file(id,"voice")
   val music=backingFile(id)
   val current=storedMixFile(dir,meta)
   // 先生成新音轨，再通过录音元数据同时切换音轨与对应参数。
   val target=File(dir,if(current.name=="mix.wav") "mix-alt.wav" else "mix.wav")
   val part=File(dir,"mix.wav.part")
   val frames=(voice.length()-44)/4
   val offset=(meta.getDouble("offset")*44100+offsetMs*44.1).roundToLong()
   try {
    RandomAccessFile(voice,"r").use { vocals ->
     vocals.seek(44)
     RandomAccessFile(music,"r").use { backing ->
      RandomAccessFile(part,"rw").use { output ->
       output.setLength(44)
       output.seek(44)
       val voiceBytes=ByteArray(16384)
       val musicBytes=ByteArray(16384)
       val mixed=ByteBuffer.allocate(16384).order(ByteOrder.LITTLE_ENDIAN)
       val availableFrames=(backing.length()-44)/4
       var frame=0L
       while(frame<frames) {
        val count=min(4096L,frames-frame).toInt()
        vocals.readFully(voiceBytes,0,count*4)
        musicBytes.fill(0)
        val start=frame+offset
        val from=max(0L,start)
        val to=min(availableFrames,start+count)
        if(to>from) {
         backing.seek(44+from*4)
         backing.readFully(musicBytes,((from-start)*4).toInt(),((to-from)*4).toInt())
        }
        val vocalSamples=ByteBuffer.wrap(voiceBytes).order(ByteOrder.LITTLE_ENDIAN)
        val backingSamples=ByteBuffer.wrap(musicBytes).order(ByteOrder.LITTLE_ENDIAN)
        mixed.clear()
        repeat(count*2) { mixed.putShort(AudioMath.mix(vocalSamples.short,backingSamples.short,voiceGain,musicGain)) }
        output.write(mixed.array(),0,count*4)
        frame+=count
       }
       AudioFiles.wavHeader(output,frames)
       output.fd.sync()
      }
     }
    }
    synchronized(this@KaraokeSession) {
     // 混音期间可能有新的剪辑或歌名修改，提交时保留最新元数据。
     val latest=recordedMeta(id)
     check(part.renameTo(target)) { "混音文件保存失败" }
     val settings=JSONObject().put("voiceGain",voiceGain).put("musicGain",musicGain).put("offsetMs",offsetMs)
     atomicMeta(dir,latest.put("mixFile",target.name).put("mixSettings",settings))
    }
    target
   } finally {
    part.delete()
   }
  }
 }
 @Synchronized fun prepareReference(vocals:File){
  val key="${vocals.path}:${vocals.length()}:${vocals.lastModified()}"
  if(referenceKey==key)return
  referenceJob?.cancel()
  referenceKey=key
  reference=emptyList()
  analysis=Analysis(analysis.revision+1,DoubleArray(0),emptyList())
  referenceStatus="正在准备 RMVPE 音高"
  referenceEngine=""
  referenceJob=scope.launch {referenceLock.withLock {
   try {
    val levels=measureVocalLevel(vocals)
    ensureActive()
    synchronized(this@KaraokeSession) {
     if(referenceKey==key)analysis=Analysis(analysis.revision+1,levels,emptyList())
    }
    val rmvpe=RmvpeReference(context)
    val cached=File(vocals.parentFile,"pitch-rmvpe-${rmvpe.cacheVersion}-${vocals.length()}-${vocals.lastModified()}.json")
    val data=runCatching{JSONArray(cached.readText())}.getOrNull()?:run{
     val rows=rmvpe.analyze(vocals){message->
      if(referenceKey==key)referenceStatus=message
     }
     ensureActive()
     val part=File(cached.parentFile,cached.name+".part")
     part.writeText(rows.toString())
     check(part.renameTo(cached))
     rows
    }
    ensureActive()
    val notes=(0 until data.length()).map{val row=data.getJSONArray(it);row.getDouble(0) to row.getDouble(1)}
    synchronized(this@KaraokeSession) {
     if(referenceKey==key){
      reference=notes
      analysis=Analysis(analysis.revision+1,levels,notes)
      referenceStatus=if(notes.isEmpty())"RMVPE 未检测到有效音高" else ""
      referenceEngine="RMVPE"
     }
    }
   } catch(cancelled:CancellationException){
    throw cancelled
   } catch(error:Exception){
    android.util.Log.e("K歌音高错误",error.javaClass.simpleName)
    if(referenceKey!=key)return@withLock
    referenceStatus="正在计算本地备用音高"
    try {
     val notes=estimateReference(vocals)
     ensureActive()
     synchronized(this@KaraokeSession) {
      if(referenceKey==key){
       reference=notes
       analysis=Analysis(analysis.revision+1,analysis.rms,notes,.05)
       referenceStatus=if(notes.isEmpty())"未检测到可评分的原唱音高" else ""
       referenceEngine="本地备用音高"
      }
     }
    } catch(cancelled:CancellationException){
     throw cancelled
    } catch(fallbackError:Exception){
     if(referenceKey==key){
      referenceStatus="无法准备参考音高，仍可播放和录音"
      referenceKey=""
     }
     android.util.Log.e("K歌音高错误",fallbackError.javaClass.simpleName)
    }
   }
  }}
 }
 private fun KaraokeNoteScore.Result.toJson()=JSONObject().put("score",score).put("hits",hits).put("total",total).put("visited",visited)
 companion object{@Volatile private var instance:KaraokeSession?=null;fun get(context:Context):KaraokeSession=instance?:synchronized(this){instance?:KaraokeSession(context.applicationContext).also{instance=it}}}
}
