package remix.myplayer.karaoke

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.core.content.ContextCompat
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONArray
import org.json.JSONObject
import remix.myplayer.data.model.audio.Song
import remix.myplayer.service.playback.Navidrome
import remix.myplayer.service.playback.NavidromeDownloads
import java.io.*
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.*

/** 所有路径均为应用消费副本；不触及Windows共享模型仓库和原始歌曲。 */
class LocalSeparation private constructor(private val context:Context) {
 private val root=File(context.noBackupFilesDir,"karaoke").apply{mkdirs()}
 // 分离队列串行执行。进程被终止后也不保留上次解码用的临时原曲。
 private val cloudInput=File(root,"navidrome-source.part").apply{delete()}
 private val catalog=JSONObject(context.assets.open("app/separation-model.json").bufferedReader().use{it.readText()})
 private val senseVoiceModel=JSONObject(context.assets.open("app/lyric-model.json").bufferedReader().use{it.readText()})
 private val whisperModel by lazy { JSONObject(context.assets.open("app/whisper-model.json").bufferedReader().use{it.readText()}) }
 private val lyricPrefs=context.getSharedPreferences("karaoke-lyrics",Context.MODE_PRIVATE)
 private val whisperSelected get()=lyricPrefs.getBoolean("whisper",false)
 val lyricCacheName get()=if(whisperSelected) "whisper-small-int8-v1.json" else KaraokeLyrics.CACHE
 @Synchronized fun selectLyrics(whisper:Boolean):Boolean {
  check(worker?.isActive!=true && existingLyricsWorker?.isActive!=true){"请等当前素材任务结束后再切换歌词模型"}
  lyricPrefs.edit().putBoolean("whisper",whisper).apply()
  return true
 }
 private val attemptedLyrics=mutableSetOf<File>()
 private val lyricInference=Mutex()
 @Volatile private var cancelLyrics=false
 private val stopExistingLyrics=AtomicBoolean(false)
 @Volatile private var existingLyricsWorker:Job?=null
 @Volatile private var existingLyricsTask:JSONObject?=null
 private val models=catalog.getJSONArray("models")
 private val selected=catalog.getString("defaultModel")
 private val manifest:JSONObject get()=(0 until models.length()).map{models.getJSONObject(it)}.first{it.getString("id")==selected}
 private val pack:File get()=File(context.noBackupFilesDir,"resource-packs/$selected/${manifest.getString("version")}").apply{mkdirs()}
 private val scope=CoroutineScope(SupervisorJob()+Dispatchers.IO)
 private val stop=AtomicBoolean(false)
 @Volatile private var worker:Job?=null
 @Volatile private var modelReady=false
 @Volatile private var revision=System.currentTimeMillis()
 @Volatile private var task=JSONObject().put("status","idle")
 @Volatile var onUpdate:((String)->Unit)?=null
 @Volatile var onDone:(()->Unit)?=null
 private val queueFile=File(root,"task.json")
 private val waitingFile=File(root,"waiting.json")
 private val waiting=mutableListOf<JSONObject>().apply {runCatching {val rows=JSONObject(waitingFile.readText()).getJSONArray("items");for(i in 0 until rows.length())add(rows.getJSONObject(i))}}
 private fun saveWaiting(){atomic(waitingFile,JSONObject().put("items",JSONArray(waiting)))}
 private val heldFile=File(root,"held.json")
 private val held=mutableListOf<JSONObject>().apply {
  runCatching {
   val rows=JSONObject(heldFile.readText()).getJSONArray("items")
   for(i in 0 until rows.length())add(rows.getJSONObject(i))
  }
 }
 private fun saveHeld(){atomic(heldFile,JSONObject().put("items",JSONArray(held)))}
 private fun holdCurrent(message:String){
  val source=queued ?: return
  held.removeAll{it.optString("id")==source.optString("id")}
  held.add(JSONObject(source.toString()).put("message",message))
  saveHeld()
 }
 private fun advance():Boolean {
  val next=waiting.firstOrNull() ?: return false
  atomic(queueFile,next)
  waiting.removeAt(0)
  saveWaiting()
  queued=next
  update("queued","准备下一首歌曲")
  return true
 }
 @Synchronized fun resumeWaiting(){
  if(worker?.isActive==true || task.optString("status")=="queued" || waiting.isEmpty())return
  if(task.optString("status")=="paused")holdCurrent(task.optString("message"))
  if(advance())startGeneration()
 }
 @Synchronized fun cancelWaiting(id:String){
  if(waiting.removeAll{it.optString("id")==id}){
   saveWaiting()
   revision=System.currentTimeMillis()
  }
 }
 private fun startGeneration(){
  try {
   ContextCompat.startForegroundService(context,Intent(context,SeparationService::class.java).setAction("generate"))
  }catch(e:Exception){
   update("failed","无法启动素材准备，可重试")
   throw e
  }
 }
 private var queued:JSONObject?=runCatching{JSONObject(queueFile.readText())}.getOrNull()
 init { if(queued!=null)task=JSONObject().put("status","paused").put("modelId",selected).put("songId",queued!!.getString("id")).put("message","上次任务已暂停，可继续生成")
 }
 private fun sha(file:File):String {val digest=MessageDigest.getInstance("SHA-256");file.inputStream().buffered().use{input->val b=ByteArray(131072);while(true){val n=input.read(b);if(n<0)break;digest.update(b,0,n)}};return digest.digest().joinToString(""){"%02x".format(it)}}
 private fun atomic(file:File,data:JSONObject){val part=File(file.parentFile,file.name+".part");part.writeText(data.toString());check(part.renameTo(file)){"无法保存任务状态"}}
 private fun verifyModels():Boolean {val files=manifest.getJSONArray("files");return (0 until files.length()).all{val spec=files.getJSONObject(it);val file=File(pack,spec.getString("path"));file.isFile&&file.length()==spec.getLong("bytes")&&sha(file)==spec.getString("sha256")}}
 private fun checkStop(){if(stop.get())throw InterruptedIOException("任务已暂停")}
 private fun update(status:String,message:String,progress:Double=0.0){task=JSONObject().put("status",status).put("modelId",selected).put("songId",queued?.optString("id","")?:"").put("title",queued?.optString("title","")?:"").put("message",message).put("progress",progress);onUpdate?.invoke(message)}
 @Synchronized fun snapshot():JSONObject=JSONObject().put("whisperLyrics",whisperSelected).put("models",models).put("selectedModel",selected).put("model",JSONObject(manifest.toString()).put("ready",modelReady).put("bundled",manifest.optBoolean("bundled",true))).put("task",JSONObject(task.toString())).put("existingLyricsTask",existingLyricsTask).put("revision",revision).put("held",JSONArray(held)).put("queue",JSONArray(waiting.mapIndexed {index,item->JSONObject(item.toString()).put("songId",item.getString("id")).put("position",index+1)}))
 // 只持久化当前账号内部的曲目标识。真实的流地址及其鉴权参数由播放数据源临时解析。
 private fun connectedCloudUri(uri:Uri):Boolean =
  uri.scheme==Navidrome.scheme && uri.encodedAuthority==uri.host && uri.pathSegments.size==1 &&
   uri.fragment==null && uri.queryParameterNames.all{it=="cover"||it=="bitRate"} &&
   Navidrome.current(context)?.owns(uri)==true

 private fun supported(song:Song):Boolean = song.isLocal() ||
  (song is Song.Remote && song.id<0 && connectedCloudUri(song.contentUri))

 private fun descriptor(song:Song):JSONObject {
  require(supported(song)){ "请先连接歌曲所属的 Navidrome 账号，或导入本地音频" }
  val source=JSONObject().put("id",song.id.toString()).put("title",song.title).put("uri",song.contentUri.toString()).put("modified",song.dateModified).put("size",song.size).put("duration",song.duration).put("modelId",selected)
  if(song is Song.Remote)source.put("album",song.album).put("artist",song.artist).put("genre",song.genre)
   .put("year",song.year).put("track",song.track)
  return source
 }

 private fun cloudSong(source:JSONObject):Song.Remote? {
  val data=source.getString("uri")
  if(!connectedCloudUri(Uri.parse(data)))return null
  return Song.Remote(source.getString("title"),source.optString("album"),source.optString("artist"),
   source.getLong("duration"),data,source.getLong("size"),source.optString("year"),source.optString("genre"),
   source.optString("track"),source.getLong("modified"),"","").takeIf{it.id.toString()==source.getString("id")}
 }

 /** 在 IO 线程从当前账号的队列或已生成素材恢复原曲，不依赖打开过的曲库页。 */
 @Synchronized fun restoreCloudSong(id:Long):Song.Remote? {
  if(id>=0 || Navidrome.current(context)==null)return null
  val pending=sequenceOf(queued).filterNotNull()+waiting.asSequence()+held.asSequence()
  for(source in pending)if(source.optString("id")==id.toString())cloudSong(source)?.let{return it}
  val results=File(root,"results/$id").listFiles() ?: return null
  for(dir in results.sortedByDescending{it.lastModified()}){
   val source=runCatching{JSONObject(File(dir,"ready.json").readText()).getJSONObject("source")}.getOrNull() ?: continue
   if(source.optString("id")!=id.toString())continue
   val song=runCatching{cloudSong(source)}.getOrNull() ?: continue
   val expected=directory(source)
   if(dir==expected || dir==previousDirectory(expected))return song
  }
  return null
 }

 private fun key(source:JSONObject):String {
  val legacy=source.getString("id")+":"+source.getLong("modified")+":"+source.getLong("size")+":"+manifest.getString("sha256")
  val uri=source.getString("uri")
  val raw=if(uri.startsWith(Navidrome.scheme+":"))"$legacy:$uri" else legacy
  return MessageDigest.getInstance("SHA-256").digest(raw.toByteArray()).joinToString(""){"%02x".format(it)}.take(24)
 }
 private fun directory(source:JSONObject)=File(root,"results/"+source.getString("id")+"/"+key(source))
 private fun previousDirectory(dir:File)=File(dir.parentFile,dir.name+".previous")
 @Synchronized private fun restoreResult(dir:File){
  val previous=previousDirectory(dir)
  if(!dir.exists()&&previous.exists())check(previous.renameTo(dir)){"无法恢复原有素材"}
 }
 @Synchronized private fun publishResult(dir:File,staged:File){
  val previous=previousDirectory(dir)
  restoreResult(dir)
  if(previous.exists())check(previous.deleteRecursively()){"无法清理旧素材备份"}
  if(dir.exists())check(dir.renameTo(previous)){"无法暂存原有素材"}
  if(!staged.renameTo(dir)){
   restoreResult(dir)
   error("无法保存重新生成的素材")
  }
  previous.deleteRecursively()
 }
 @Synchronized fun result(song:Song):JSONObject {
  if(!supported(song))return JSONObject().put("status","unavailable")
  val source=descriptor(song);val dir=directory(source);restoreResult(dir);val meta=runCatching{JSONObject(File(dir,"ready.json").readText())}.getOrNull()
  if(meta!=null&&AudioFiles.validWav(File(dir,"accompaniment.wav"),meta.optLong("frames"))&&AudioFiles.validWav(File(dir,"vocals.wav"),meta.optLong("frames")))return JSONObject().put("status","ready").put("modelId",selected).put("duration",meta.getLong("frames")/44100.0)
  if(task.optString("songId")==song.id.toString()&&task.optString("status")!in setOf("idle","complete"))return JSONObject(task.toString())
  val position=waiting.indexOfFirst{it.getString("id")==song.id.toString()}
  if(position>=0)return JSONObject().put("status","queued").put("position",position+1)
  return JSONObject().put("status","missing")
 }
 @Synchronized fun accompaniment(song:Song):File {check(result(song).optString("status")=="ready"){"伴奏尚未生成完成"};val dir=directory(descriptor(song));val meta=JSONObject(File(dir,"ready.json").readText());val file=File(dir,"accompaniment.wav");check(sha(file)==meta.getString("accompanimentSha256")){"伴奏校验失败，请重新生成"};return file}
 @Synchronized fun vocals(song:Song):File {check(result(song).optString("status")=="ready"){"人声音轨尚未生成"};val dir=directory(descriptor(song));val meta=JSONObject(File(dir,"ready.json").readText());val file=File(dir,"vocals.wav");check(sha(file)==meta.getString("vocalsSha256")){"人声音轨校验失败"};return file}
 fun originalId(song:Song):Long?=runCatching{val path=Uri.parse(song.data).takeIf{it.scheme=="file"}?.path?:return null;val file=File(path).canonicalFile;check(file.toPath().startsWith(File(root,"results").canonicalFile.toPath()));JSONObject(File(file.parentFile,"ready.json").readText()).getJSONObject("source").getString("id").toLong()}.getOrNull()
 fun lyricCache(song:Song):File? = if (supported(song)) File(directory(descriptor(song)),lyricCacheName) else null
 @Synchronized fun enqueueExistingLyrics(song:Song,retry:Boolean=false) {
  val cache=lyricCache(song)?:return
  if (cache.isFile || existingLyricsWorker?.isActive==true || (!retry && cache in attemptedLyrics) || result(song).optString("status")!="ready") return
  attemptedLyrics.add(cache)
  cancelLyrics=false
  stopExistingLyrics.set(false)
  fun progress(status:String,message:String,p:Double) {
   existingLyricsTask=JSONObject().put("status",status).put("songId",song.id.toString())
    .put("title",song.title).put("message",message).put("progress",p)
  }
  progress("lyrics","正在准备歌词识别",0.0)
  existingLyricsWorker=scope.launch {
   try {
    generateLyrics(cache.parentFile!!,cache,::progress){
     if(stopExistingLyrics.get())throw InterruptedIOException("歌词识别已暂停")
    }
    existingLyricsTask=null
   }catch(e:InterruptedIOException){progress("paused","歌词识别已暂停",0.0)}
   catch(e:Exception){
    android.util.Log.w("K歌歌词","歌词准备失败：${e.javaClass.simpleName}")
    progress("lyricsFailed","歌词识别失败，可重试",0.0)
   }finally{if(cancelLyrics)existingLyricsTask=null}
  }
 }
 fun pauseExistingLyrics(){stopExistingLyrics.set(true)}
 @Synchronized fun enqueue(song:Song,regenerate:Boolean=false){
  require(song.duration<=3600000L){"单次暂时支持一小时以内的歌曲"}
  val source=descriptor(song)
  val id=source.getString("id")
  val previous=held.firstOrNull{it.optString("id")==id}
  if(previous!=null && held.remove(previous))saveHeld()
  if(regenerate||previous?.optBoolean("regenerate")==true||queued?.let{it.optString("id")==source.getString("id")&&it.optBoolean("regenerate")}==true)source.put("regenerate",true)
  if(worker?.isActive==true||task.optString("status")=="queued"){
   if(queued?.optString("id")==source.getString("id")||waiting.any{it.getString("id")==source.getString("id")})return
   waiting.add(source);saveWaiting();revision=System.currentTimeMillis();return
  }
  if(queued!=null&&queued!!.getString("id")!=source.getString("id")&&task.optString("status")=="paused"){
   holdCurrent(task.optString("message"))
  }
  if(waiting.removeAll{it.optString("id")==id})saveWaiting()
  atomic(queueFile,source)
  queued=source
  update("queued","准备手机本地生成")
  startGeneration()
 }
 private var cancelling=false
 @Synchronized fun cancelActive(id:String,lyricsOnly:Boolean):Boolean {
  if(lyricsOnly){
   if(existingLyricsTask?.optString("songId")!=id)return false
   cancelLyrics=true
   stopExistingLyrics.set(true)
  }else{
   if(queued?.optString("id")!=id || task.optString("status") in setOf("idle","complete","failed","paused","lyricsFailed"))return false
   cancelling=true
   stop.set(true)
  }
  return true
 }
 fun pause(){stop.set(true)}
 @Synchronized fun run(action:String){if(worker?.isActive==true)return;stop.set(cancelling);worker=scope.launch {
  try {android.util.Log.i("K歌生成正常","开始本地任务")
   if(action=="generate")check(queued!=null){"没有待处理歌曲"}
   do {
    try {
    checkStop()
    val source=if(action=="generate")checkNotNull(queued) else null
    val remote=if(source!=null && Uri.parse(source.getString("uri")).scheme==Navidrome.scheme) {
     checkNotNull(cloudSong(source)){"请先登录歌曲所属的 Navidrome 账号"}
    } else null
    ensureModel()
    if(source!=null){
     val resultDir=directory(source)
     val regenerate=source.optBoolean("regenerate")
     val dir=if(regenerate)File(resultDir.parentFile,resultDir.name+".regenerating")else resultDir
     restoreResult(resultDir)
     if(!hasStems(dir)){
      val required=(source.optLong("duration")/1000.0*44100*16).toLong()+180_000_000
      check(root.usableSpace>required){"手机剩余空间不足，请至少预留临时音频及模型空间"}
      generate(source,dir,remote)
     }
     val cache=File(dir,lyricCacheName)
     synchronized(this@LocalSeparation){attemptedLyrics.add(cache)}
     val message=try {
      if(!cache.isFile)generateLyrics(dir,cache,::update,::checkStop)
      val hasLyrics=JSONArray(cache.readText()).length()>0
      if(regenerate){
       lyricInference.withLock {
        checkStop()
        val previousLyrics=File(resultDir,cache.name)
        if(!hasLyrics&&previousLyrics.isFile)previousLyrics.copyTo(cache,overwrite=true)
        publishResult(resultDir,dir)
       }
      }
      if(hasLyrics)"K歌素材已就绪" else if(regenerate)"分轨已更新，未识别到新歌词" else "伴奏已就绪，未识别到歌词"
     }catch(e:InterruptedIOException){throw e}
     catch(e:Exception){
      if(regenerate)throw e
      android.util.Log.w("K歌歌词","歌词准备失败：${e.javaClass.simpleName}");null
     }
     queueFile.delete()
     update(if(message==null)"lyricsFailed" else "complete",message?:"伴奏已就绪，歌词识别失败，可重试",1.0)
    } else update("idle","模型已就绪")
    }catch(e:InterruptedIOException){
     update("paused","任务已暂停，可继续")
    }catch(e:Exception){
     android.util.Log.e("K歌生成错误",e.javaClass.simpleName)
     update("failed",e.message?:"生成失败，请重试")
    }
    val hasNext=synchronized(this@LocalSeparation){
     if(action=="generate" && cancelling){
      cancelling=false
      queueFile.delete()
      queued=null
      update("idle","已取消准备")
      revision=System.currentTimeMillis()
     }
     if(action!="generate" || waiting.isEmpty())false else {
      if(task.optString("status") in setOf("paused","failed"))holdCurrent(task.optString("message"))
      stop.set(false)
      advance()
     }
    }
   }while(hasNext)
  }catch(e:InterruptedIOException){update("paused","任务已暂停，可继续")}
   catch(e:Throwable){android.util.Log.e("K歌生成错误",e.javaClass.simpleName);update("failed",e.message?:"生成失败，请重试")}
   finally {revision=System.currentTimeMillis();onDone?.invoke()}
 }}
 private fun downloadModel(spec:JSONObject, destination:File, url:String=manifest.getString("url"), label:String="Demucs", lyric:Boolean=false,
                           progress:(String,String,Double)->Unit=::update, checkpoint:()->Unit=::checkStop) {
  val expected = spec.getLong("bytes")
  val part = File(destination.parentFile, destination.name + ".part")
  if (part.length() >= expected && (part.length() != expected || sha(part) != spec.getString("sha256"))) {
   check(part.delete()) { "无法清理损坏的模型下载" }
  }
  val offset = part.length()
  if (offset < expected) {
   check(destination.parentFile!!.usableSpace > expected - offset + 10_000_000) { "可用空间不足，无法下载$label" }
   val connection = URL(url).openConnection() as HttpURLConnection
   connection.connectTimeout = 15000
   connection.readTimeout = 15000
   if (offset > 0) connection.setRequestProperty("Range", "bytes=$offset-")
   try {
    val status = connection.responseCode
    val append = status == 206
    check(status == 200 || append) { "模型下载失败（HTTP $status）" }
    if (append) {
     check(connection.getHeaderField("Content-Range") == "bytes $offset-${expected - 1}/$expected") { "模型下载范围异常" }
    }
    var bytes = if (append) offset else 0L
    connection.inputStream.buffered().use { input ->
     FileOutputStream(part, append).buffered().use { output ->
      val buffer = ByteArray(131072)
      val startedAt = android.os.SystemClock.elapsedRealtime()
      val initialBytes = bytes
      var lastUpdate = startedAt - 250
      while (true) {
       checkpoint()
       val size = input.read(buffer)
       if (size < 0) break
       bytes += size
       check(bytes <= expected) { "模型下载大小异常" }
       output.write(buffer, 0, size)
       val now = android.os.SystemClock.elapsedRealtime()
       if (now - lastUpdate >= 250) {
        val bytesPerSecond = (bytes - initialBytes) * 1000 / max(1L, now - startedAt)
        val secondsLeft = (expected - bytes) / max(1L, bytesPerSecond)
        val fraction=bytes.toDouble() / expected
        val completion=if(lyric).9+.05*fraction else fraction
        progress(if(lyric)"lyrics" else "downloading", "$label · ${bytes / 1048576} / ${expected / 1048576} MiB · ${bytesPerSecond / 1024} KiB/s · 剩约 ${secondsLeft} 秒", completion)
        lastUpdate = now
       }
      }
     }
    }
   } finally {
    connection.disconnect()
   }
  }
  checkpoint()
  progress(if(lyric)"lyrics" else "installing", "正在校验 $label", if(lyric).95 else 0.0)
  check(part.length() == expected && sha(part) == spec.getString("sha256")) { "$label 校验失败，请重试" }
  check(part.renameTo(destination)) { "无法保存 $label" }
 }

 private fun hasStems(dir:File):Boolean {
  val meta=runCatching { JSONObject(File(dir,"ready.json").readText()) }.getOrNull() ?: return false
  return listOf("vocals","accompaniment").all { stem ->
   val file=File(dir,"$stem.wav")
   AudioFiles.validWav(file,meta.optLong("frames")) && sha(file)==meta.optString(stem+"Sha256")
  }
 }

 private suspend fun generateLyrics(dir:File, cache:File, progress:(String,String,Double)->Unit, checkpoint:()->Unit)=lyricInference.withLock {
  checkpoint()
  if(cache.isFile)return@withLock
  val whisper=cache.name != KaraokeLyrics.CACHE
  val lyricModel=if(whisper) whisperModel else senseVoiceModel
  val folder=File(context.noBackupFilesDir,"resource-packs/${lyricModel.getString("id")}/${lyricModel.getString("version")}").apply{mkdirs()}
  val files=lyricModel.getJSONArray("files")
  progress("lyrics","正在准备歌词识别",.9)
  for(index in 0 until files.length()){
   checkpoint()
   val spec=files.getJSONObject(index)
   val name=spec.getString("path")
   val target=File(folder,name)
   if(target.length()!=spec.getLong("bytes")||sha(target)!=spec.getString("sha256")){
    downloadModel(spec,target,"${lyricModel.getString("source")}/$name","歌词识别模型",true,progress,checkpoint)
   }
  }
  val words=KaraokeLyrics.recognize(File(dir,"vocals.wav"),File(folder,if(whisper)"small-encoder.int8.onnx" else "model.int8.onnx"),
   File(folder,if(whisper)"small-tokens.txt" else "tokens.txt"),if(whisper)File(folder,"small-decoder.int8.onnx") else null){ amount ->
   checkpoint()
   progress("lyrics","正在识别演唱歌词 · ${(amount*100).toInt()}%",.95+.05*amount)
  }
  checkpoint()
  val part=File(dir,cache.name+".part")
  part.writeText(words.toString())
  check(part.renameTo(cache)){"无法保存识别歌词"}
 }

 private fun openSeparator(): StereoSeparator {
  val modelFile = File(pack, manifest.getJSONArray("files").getJSONObject(0).getString("path")).path
  return when (manifest.getString("kind")) {
   "demucs" -> DemucsSeparator(modelFile)
   "uvr" -> NativeSeparator(modelFile, "")
   else -> error("未知分离引擎")
  }
 }
 private fun ensureModel(){
  if(modelReady&&verifyModels())return
  modelReady=false;update("installing","正在准备分离模型")
  val specs=manifest.getJSONArray("files")
  for(i in 0 until specs.length()){
   checkStop();val spec=specs.getJSONObject(i);val name=spec.getString("path");val destination=File(pack,name)
   if(destination.isFile&&destination.length()==spec.getLong("bytes")&&sha(destination)==spec.getString("sha256"))continue
   if(!manifest.optBoolean("bundled",true)){downloadModel(spec,destination);continue}
   val part=File(pack,name+".part")
   context.assets.open("separation-models/$selected/${manifest.getString("version")}/$name").use{input->part.outputStream().buffered().use{out->val buffer=ByteArray(131072);var bytes=0L;while(true){checkStop();val n=input.read(buffer);if(n<0)break;bytes+=n;check(bytes<=spec.getLong("bytes")){"内置模型大小不匹配"};out.write(buffer,0,n)}}}
   check(part.length()==spec.getLong("bytes")&&sha(part)==spec.getString("sha256")){"内置模型校验失败，请重新安装完整安装包"};check(part.renameTo(destination)){"无法准备内置模型"}
  }
  check(verifyModels()){"内置模型缺失或损坏"};modelReady=true;revision=System.currentTimeMillis()
 }
 private fun decodeSource(source:JSONObject,remote:Song.Remote?,pcm:File){
  val part=File(pcm.parentFile,"source.pcm.part")
  try {
   val uri=if(remote==null) Uri.parse(source.getString("uri")) else {
    update("decoding","正在读取云端歌曲")
    NavidromeDownloads.copyForSeparation(context,remote,cloudInput,::checkStop){p->
     update("decoding","正在读取云端歌曲",p*.05)
    }
    Uri.fromFile(cloudInput)
   }
   checkStop()
   val start=if(remote==null)0.0 else .05
   update("decoding","正在解码歌曲",start)
   AudioFiles.decode(context,uri,part,source.getLong("duration"),::checkStop){p->
    update("decoding","正在解码歌曲",start+p*(.15-start))
   }
   checkStop()
   check(part.renameTo(pcm)){"无法保存解码音频"}
  }finally{
   if(remote!=null)cloudInput.delete()
   part.delete()
  }
 }
 private fun generate(source:JSONObject,dir:File,remote:Song.Remote?){
  dir.mkdirs()
  val pcm=File(dir,"source.pcm");val decoded=File(dir,"source.json");val checkpoint=File(dir,"checkpoint.json");val tailFile=File(dir,"tail.bin")
  if(!decoded.isFile||!pcm.isFile){
   decodeSource(source,remote,pcm)
   atomic(decoded,JSONObject().put("frames",pcm.length()/8))
   checkpoint.delete()
  }
  val frames=JSONObject(decoded.readText()).getLong("frames");check(frames>0&&pcm.length()==frames*8){"解码文件不完整，请重新生成"}
  val state=runCatching{JSONObject(checkpoint.readText())}.getOrNull();var start=state?.optLong("nextStart")?:0L;var written=state?.optLong("written")?:0L
  var tails=if(start>0&&tailFile.isFile)runCatching{AudioFiles.readTail(tailFile)}.getOrDefault(arrayOf(FloatArray(0),FloatArray(0)))else arrayOf(FloatArray(0),FloatArray(0));if(start>0&&tails[0].isEmpty()){start=0;written=0}
  val outputs=arrayOf(File(dir,"vocals.wav.part"),File(dir,"accompaniment.wav.part"));if(outputs.any{!it.isFile||it.length()<44+written*4}){start=0;written=0;tails=arrayOf(FloatArray(0),FloatArray(0))};val files=outputs.map{RandomAccessFile(it,"rw")}
  try {files.forEach{if(it.length()<44+written*4){start=0;written=0;tails=arrayOf(FloatArray(0),FloatArray(0))};it.setLength(44+written*4);it.seek(44+written*4)}
   openSeparator().use{engine->RandomAccessFile(pcm,"r").use{input->
    val block = if (engine is DemucsSeparator) DemucsSeparator.BLOCK_FRAMES else 441000
    val overlap = if (engine is DemucsSeparator) block / 4 else 22050
    while(start<frames){checkStop();val count=min(block.toLong(),frames-start).toInt();val audio=AudioFiles.readFloat(input,start,count);val stems=engine.separate(audio);val last=start+count>=frames
     for(stem in 0..1){val current=stems[stem];val tail=tails[stem];val blend=min(tail.size/2,count);for(i in 0 until blend){val w=(i+1).toFloat()/(blend+1);for(c in 0..1)current[2*i+c]=tail[2*i+c]*(1-w)+current[2*i+c]*w};val end=if(last)count else count-overlap;AudioFiles.writePcm(files[stem],current,0,end*2);tails[stem]=if(last)FloatArray(0)else current.copyOfRange(end*2,count*2)}
     val emit=if(last)count else count-overlap;written+=emit;start+=emit;files.forEach{it.fd.sync()};AudioFiles.writeFloat(tailFile,tails);atomic(checkpoint,JSONObject().put("nextStart",start).put("written",written));update("generating","正在手机本地分离",.15+.8*start/frames)
    }
   }}
   check(written==frames){"输出长度不匹配"};files.forEach{AudioFiles.wavHeader(it,frames);it.fd.sync()}
  } finally {files.forEach{it.close()}}
  update("verifying","正在校验伴奏与人声文件",.98);check(outputs.all{AudioFiles.validWav(it,frames)}){"生成的WAV校验失败"}
  val meta=JSONObject().put("frames",frames).put("source",source).put("modelSha256",manifest.getString("sha256")).put("vocalsSha256",sha(outputs[0])).put("accompanimentSha256",sha(outputs[1]))
  check(outputs[0].renameTo(File(dir,"vocals.wav")));check(outputs[1].renameTo(File(dir,"accompaniment.wav")));atomic(File(dir,"ready.json"),meta)
  pcm.delete();decoded.delete();checkpoint.delete();tailFile.delete();revision=System.currentTimeMillis()
 }
 companion object {@Volatile private var instance:LocalSeparation?=null;fun get(context:Context):LocalSeparation=instance?:synchronized(this){instance?:LocalSeparation(context.applicationContext).also{instance=it}}}
}
