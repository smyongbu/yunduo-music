package remix.myplayer.karaoke

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.core.content.ContextCompat
import kotlinx.coroutines.*
import org.json.JSONArray
import org.json.JSONObject
import org.apache.commons.compress.archivers.tar.TarArchiveInputStream
import org.apache.commons.compress.compressors.bzip2.BZip2CompressorInputStream
import remix.myplayer.data.model.audio.Song
import java.io.*
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.*

/** 所有路径均为应用消费副本；不触及Windows共享模型仓库和原始歌曲。 */
class LocalSeparation private constructor(private val context:Context) {
 private val root=File(context.noBackupFilesDir,"karaoke").apply{mkdirs()}
 private val pack=File(context.noBackupFilesDir,"resource-packs/spleeter-2stems-fp16/d54561979bd2e08a").apply{mkdirs()}
 private val manifest=JSONObject(context.assets.open("app/separation-model.json").bufferedReader().use{it.readText()})
 private val scope=CoroutineScope(SupervisorJob()+Dispatchers.IO)
 private val stop=AtomicBoolean(false)
 @Volatile private var worker:Job?=null
 @Volatile private var modelReady=false
 @Volatile private var revision=System.currentTimeMillis()
 @Volatile private var task=JSONObject().put("status","idle")
 @Volatile private var download=JSONObject().put("status","missing")
 @Volatile var onUpdate:((String)->Unit)?=null
 @Volatile var onDone:(()->Unit)?=null
 private val queueFile=File(root,"task.json")
 private var queued:JSONObject?=runCatching{JSONObject(queueFile.readText())}.getOrNull()
 init { if(queued!=null)task=JSONObject().put("status","paused").put("songId",queued!!.getString("id")).put("message","上次任务已暂停，可继续生成")
  scope.launch {modelReady=runCatching{verifyModels()}.getOrDefault(false);download=JSONObject().put("status",if(modelReady)"ready" else "missing")}
 }
 private fun sha(file:File):String {val digest=MessageDigest.getInstance("SHA-256");file.inputStream().buffered().use{input->val b=ByteArray(131072);while(true){val n=input.read(b);if(n<0)break;digest.update(b,0,n)}};return digest.digest().joinToString(""){"%02x".format(it)}}
 private fun atomic(file:File,data:JSONObject){val part=File(file.parentFile,file.name+".part");part.writeText(data.toString());check(part.renameTo(file)){"无法保存任务状态"}}
 private fun verifyModels():Boolean {val files=manifest.getJSONArray("files");return (0 until files.length()).all{val spec=files.getJSONObject(it);val file=File(pack,spec.getString("path"));file.isFile&&file.length()==spec.getLong("bytes")&&sha(file)==spec.getString("sha256")}}
 private fun checkStop(){if(stop.get())throw InterruptedIOException("任务已暂停")}
 private fun update(status:String,message:String,progress:Double=0.0){task=JSONObject().put("status",status).put("songId",queued?.optString("id","")?:"").put("title",queued?.optString("title","")?:"").put("message",message).put("progress",progress);onUpdate?.invoke(message)}
 fun snapshot():JSONObject=JSONObject().put("model",JSONObject(manifest.toString()).put("ready",modelReady).put("download",JSONObject(download.toString())).put("occupied",pack.walkTopDown().filter{it.isFile}.sumOf{it.length()})).put("task",JSONObject(task.toString())).put("revision",revision)
 private fun descriptor(song:Song):JSONObject {
  require(song.isLocal()){ "请先将远程歌曲下载到手机，再生成伴奏" }

  return JSONObject().put("id",song.id.toString()).put("title",song.title).put("uri",song.contentUri.toString()).put("modified",song.dateModified).put("size",song.size).put("duration",song.duration)
 }
 private fun key(source:JSONObject):String {val raw=source.getString("id")+":"+source.getLong("modified")+":"+source.getLong("size")+":"+manifest.getString("sha256");return MessageDigest.getInstance("SHA-256").digest(raw.toByteArray()).joinToString(""){"%02x".format(it)}.take(24)}
 private fun directory(source:JSONObject)=File(root,"results/"+source.getString("id")+"/"+key(source))
 fun result(song:Song):JSONObject {
  if(!song.isLocal())return JSONObject().put("status","unavailable")
  val source=descriptor(song);val dir=directory(source);val meta=runCatching{JSONObject(File(dir,"ready.json").readText())}.getOrNull()
  if(meta!=null&&AudioFiles.validWav(File(dir,"accompaniment.wav"),meta.optLong("frames"))&&AudioFiles.validWav(File(dir,"vocals.wav"),meta.optLong("frames")))return JSONObject().put("status","ready").put("duration",meta.getLong("frames")/44100.0)
  if(task.optString("songId")==song.id.toString()&&task.optString("status")!in setOf("idle","complete"))return JSONObject(task.toString())
  return JSONObject().put("status","missing")
 }
 fun accompaniment(song:Song):File {check(result(song).optString("status")=="ready"){"伴奏尚未生成完成"};val dir=directory(descriptor(song));val meta=JSONObject(File(dir,"ready.json").readText());val file=File(dir,"accompaniment.wav");check(sha(file)==meta.getString("accompanimentSha256")){"伴奏校验失败，请重新生成"};return file}
 @Synchronized fun enqueue(song:Song){check(worker?.isActive!=true){"已有任务正在处理，请先暂停"};require(song.duration<=3600000L){"单次暂时支持一小时以内的歌曲"};queued=descriptor(song);atomic(queueFile,queued!!);update("queued","准备手机本地生成");ContextCompat.startForegroundService(context,Intent(context,SeparationService::class.java).setAction("generate"))}
 @Synchronized fun startDownload(){check(worker?.isActive!=true){"已有任务正在处理"};ContextCompat.startForegroundService(context,Intent(context,SeparationService::class.java).setAction("download"))}
 fun pause(){stop.set(true)}
 @Synchronized fun deleteModel(){check(worker?.isActive!=true){"请先暂停当前任务"};pack.listFiles()?.forEach{check(it.delete()){ "模型删除失败" }};modelReady=false;download=JSONObject().put("status","missing");revision=System.currentTimeMillis()}
 @Synchronized fun run(action:String){if(worker?.isActive==true)return;stop.set(false);worker=scope.launch {
  try {android.util.Log.i("K歌生成正常","开始本地任务")
   if(action=="generate"){check(queued!=null){"没有待处理歌曲"};val required=(queued!!.optLong("duration")/1000.0*44100*16).toLong()+180_000_000;check(root.usableSpace>required){"手机剩余空间不足，请至少预留临时音频及模型空间"}}
   ensureModel()
   if(action=="generate")generate(queued!!) else update("idle","模型已就绪")
  }catch(e:InterruptedIOException){update("paused","任务已暂停，可继续");download=JSONObject(download.toString()).put("status",if(modelReady)"ready" else "paused")}
   catch(e:Throwable){android.util.Log.e("K歌生成错误",e.javaClass.simpleName);update("failed",e.message?:"生成失败，请重试");download=JSONObject(download.toString()).put("status",if(modelReady)"ready" else "failed")}
   finally {revision=System.currentTimeMillis();onDone?.invoke()}
 }}
 private fun ensureModel(){
  if(modelReady&&verifyModels())return;modelReady=false
  val archive=File(pack,"models.tar.bz2");val partial=File(pack,"models.tar.bz2.part");val expected=manifest.getLong("bytes")
  if(!archive.isFile||archive.length()!=expected||sha(archive)!=manifest.getString("sha256")){
   var offset=if(partial.exists())partial.length()else 0L;if(offset>expected){check(partial.delete());offset=0}
   val connection=URL(manifest.getString("url")).openConnection() as HttpURLConnection;connection.connectTimeout=20000;connection.readTimeout=20000;connection.instanceFollowRedirects=true;if(offset>0)connection.setRequestProperty("Range","bytes=$offset-")
   try {val code=connection.responseCode;check(code==200||code==206){"模型下载失败，HTTP $code"};if(offset>0&&code==200)offset=0;if(code==206)check(connection.getHeaderField("Content-Range")?.startsWith("bytes $offset-")==true){"下载续传位置不匹配"}
    var bytes=offset;val started=System.nanoTime();val base=offset
    connection.inputStream.buffered().use{input->FileOutputStream(partial,offset>0).buffered().use{out->val buffer=ByteArray(131072);while(true){checkStop();val count=input.read(buffer);if(count<0)break;out.write(buffer,0,count);bytes+=count;check(bytes<=expected){"下载模型大小超出清单"};val speed=(bytes-base)/max(.001,(System.nanoTime()-started)/1e9);download=JSONObject().put("status","downloading").put("bytes",bytes).put("total",expected).put("speed",speed).put("remainingSeconds",if(speed>0)(expected-bytes)/speed else -1);update("downloading","正在下载离线模型",bytes.toDouble()/expected)}}}
   }finally{connection.disconnect()}
   check(partial.length()==expected){"模型下载不完整，可继续下载"};download=JSONObject(download.toString()).put("status","verifying");check(sha(partial)==manifest.getString("sha256")){"模型SHA-256校验失败，请删除后重试"};check(partial.renameTo(archive)){"无法保存模型归档"}
  }
  download=JSONObject(download.toString()).put("status","installing");update("installing","正在校验和安装离线模型")
  val specs=manifest.getJSONArray("files");val allowed=(0 until specs.length()).associate{val item=specs.getJSONObject(it);item.getString("path") to item}
  TarArchiveInputStream(BZip2CompressorInputStream(archive.inputStream().buffered())).use{tar->while(true){checkStop();val entry=tar.nextTarEntry?:break;val name=entry.name.substringAfterLast('/');val spec=allowed[name]?:continue;if(!entry.isFile)continue;check(entry.size==spec.getLong("bytes"));val part=File(pack,name+".part");part.outputStream().buffered().use{out->val b=ByteArray(131072);var copied=0L;while(true){checkStop();val n=tar.read(b);if(n<0)break;copied+=n;check(copied<=spec.getLong("bytes"));out.write(b,0,n)}};check(part.length()==spec.getLong("bytes")&&sha(part)==spec.getString("sha256")){"解压后的模型校验失败"};check(part.renameTo(File(pack,name)))}}
  check(verifyModels()){ "模型文件缺失或损坏" };modelReady=true;download=JSONObject().put("status","ready");revision=System.currentTimeMillis()
 }
 private fun generate(source:JSONObject){
  val dir=directory(source).apply{mkdirs()};val pcm=File(dir,"source.pcm");val decoded=File(dir,"source.json");val checkpoint=File(dir,"checkpoint.json");val tailFile=File(dir,"tail.bin")
  if(!decoded.isFile||!pcm.isFile){update("decoding","正在解码歌曲");val part=File(dir,"source.pcm.part");AudioFiles.decode(context,Uri.parse(source.getString("uri")),part,source.getLong("duration"),::checkStop){p->update("decoding","正在解码歌曲",p*.15)};check(part.renameTo(pcm));atomic(decoded,JSONObject().put("frames",pcm.length()/8));checkpoint.delete()}
  val frames=JSONObject(decoded.readText()).getLong("frames");check(frames>0&&pcm.length()==frames*8){"解码文件不完整，请重新生成"}
  val state=runCatching{JSONObject(checkpoint.readText())}.getOrNull();var start=state?.optLong("nextStart")?:0L;var written=state?.optLong("written")?:0L
  var tails=if(start>0&&tailFile.isFile)runCatching{AudioFiles.readTail(tailFile)}.getOrDefault(arrayOf(FloatArray(0),FloatArray(0)))else arrayOf(FloatArray(0),FloatArray(0));if(start>0&&tails[0].isEmpty()){start=0;written=0}
  val outputs=arrayOf(File(dir,"vocals.wav.part"),File(dir,"accompaniment.wav.part"));if(outputs.any{!it.isFile||it.length()<44+written*4}){start=0;written=0;tails=arrayOf(FloatArray(0),FloatArray(0))};val files=outputs.map{RandomAccessFile(it,"rw")}
  try {files.forEach{if(it.length()<44+written*4){start=0;written=0;tails=arrayOf(FloatArray(0),FloatArray(0))};it.setLength(44+written*4);it.seek(44+written*4)}
   NativeSeparator(File(pack,"vocals.fp16.onnx").path,File(pack,"accompaniment.fp16.onnx").path).use{engine->RandomAccessFile(pcm,"r").use{input->
    val block=441000;val overlap=22050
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
  pcm.delete();decoded.delete();checkpoint.delete();tailFile.delete();queueFile.delete();update("complete","伴奏已就绪",1.0);revision=System.currentTimeMillis()
 }
 companion object {@Volatile private var instance:LocalSeparation?=null;fun get(context:Context):LocalSeparation=instance?:synchronized(this){instance?:LocalSeparation(context.applicationContext).also{instance=it}}}
}
