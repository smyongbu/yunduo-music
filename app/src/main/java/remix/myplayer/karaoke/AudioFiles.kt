package remix.myplayer.karaoke

import android.content.Context
import android.media.AudioFormat
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.net.Uri
import java.io.*
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.*

object AudioFiles {
 const val RATE=44100
 fun decode(context:Context,uri:Uri,target:File,durationMs:Long,checkStop:()->Unit,progress:(Double)->Unit):Long {
  val extractor=MediaExtractor();var decoder:MediaCodec?=null
  try {
   extractor.setDataSource(context,uri,null)
   val index=(0 until extractor.trackCount).firstOrNull { extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("audio/")==true }?:error("文件中没有音轨")
   extractor.selectTrack(index);val format=extractor.getTrackFormat(index);val mime=format.getString(MediaFormat.KEY_MIME)?:error("无法读取音频格式")
   var rate=format.getInteger(MediaFormat.KEY_SAMPLE_RATE);var channels=format.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
   require(channels in 1..2){"暂时只支持单声道和双声道歌曲"}
   if(mime!="audio/raw")format.setInteger(MediaFormat.KEY_PCM_ENCODING,AudioFormat.ENCODING_PCM_FLOAT)
   val codec=MediaCodec.createDecoderByType(mime);decoder=codec;codec.configure(format,null,null,0);codec.start()
   var inputEnd=false;var outputEnd=false;val info=MediaCodec.BufferInfo();var inputFrames=0L;var nextOutput=0.0;var prevL=0f;var prevR=0f;var written=0L;var encoding=AudioFormat.ENCODING_PCM_16BIT;var lastOutput=System.nanoTime()
   DataOutputStream(BufferedOutputStream(FileOutputStream(target),262144)).use { output ->
    fun sample(value:Float){require(value.isFinite()){ "解码采样无效" };output.writeInt(Integer.reverseBytes(value.toRawBits()))}
    while(!outputEnd){
     checkStop();check(System.nanoTime()-lastOutput<60_000_000_000L){"音频解码超时"}
     if(!inputEnd){val slot=codec.dequeueInputBuffer(10000);if(slot>=0){val buffer=codec.getInputBuffer(slot)?:error("无法创建解码缓冲");val count=extractor.readSampleData(buffer,0);if(count<0){codec.queueInputBuffer(slot,0,0,0,MediaCodec.BUFFER_FLAG_END_OF_STREAM);inputEnd=true}else{codec.queueInputBuffer(slot,0,count,extractor.sampleTime,0);extractor.advance()}}}
     when(val slot=codec.dequeueOutputBuffer(info,10000)){
      MediaCodec.INFO_OUTPUT_FORMAT_CHANGED->{val f=codec.outputFormat;rate=f.getInteger(MediaFormat.KEY_SAMPLE_RATE);channels=f.getInteger(MediaFormat.KEY_CHANNEL_COUNT);require(channels in 1..2);encoding=if(f.containsKey(MediaFormat.KEY_PCM_ENCODING))f.getInteger(MediaFormat.KEY_PCM_ENCODING)else AudioFormat.ENCODING_PCM_16BIT;require(encoding==AudioFormat.ENCODING_PCM_16BIT||encoding==AudioFormat.ENCODING_PCM_FLOAT){"设备返回了不支持的PCM格式"}}
      else->if(slot>=0){val buffer=codec.getOutputBuffer(slot)?:error("无法读取解码输出");buffer.position(info.offset);buffer.limit(info.offset+info.size);buffer.order(ByteOrder.LITTLE_ENDIAN)
       val bytes=if(encoding==AudioFormat.ENCODING_PCM_FLOAT)4 else 2
       while(buffer.remaining()>=bytes*channels){
        val left=if(bytes==4)buffer.float else buffer.short/32768f;val right=if(channels==1)left else if(bytes==4)buffer.float else buffer.short/32768f
        if(inputFrames==0L){prevL=left;prevR=right}
        while(nextOutput<=inputFrames.toDouble()){
         val fraction=if(inputFrames==0L)0.0 else (nextOutput-(inputFrames-1)).coerceIn(0.0,1.0)
         sample((prevL+(left-prevL)*fraction).toFloat());sample((prevR+(right-prevR)*fraction).toFloat());written++;nextOutput+=rate.toDouble()/RATE
        }
        prevL=left;prevR=right;inputFrames++
       }
       if(info.size>0){lastOutput=System.nanoTime();progress(if(durationMs>0)(info.presentationTimeUs/1000.0/durationMs).coerceIn(0.0,1.0)else 0.0)}
       outputEnd=info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM!=0;codec.releaseOutputBuffer(slot,false)
      }
     }
    }
   }
   require(written>0){"音频为空"};return written
  } finally {runCatching { decoder?.stop() };decoder?.release();extractor.release()}
 }
 fun readFloat(file:RandomAccessFile,start:Long,frames:Int):FloatArray {
  val bytes=ByteArray(frames*8);file.seek(start*8);file.readFully(bytes);val buffer=ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN);return FloatArray(frames*2){buffer.float}
 }
 fun writeFloat(file:File,data:Array<FloatArray>){DataOutputStream(BufferedOutputStream(FileOutputStream(file))).use{out->data.forEach { track->out.writeInt(track.size);track.forEach{out.writeInt(Integer.reverseBytes(it.toRawBits()))}}}}
 fun readTail(file:File):Array<FloatArray> = DataInputStream(BufferedInputStream(FileInputStream(file))).use{input->Array(2){val count=input.readInt();require(count in 0..44100*2);FloatArray(count){Float.fromBits(Integer.reverseBytes(input.readInt()))}}}
 fun wavHeader(file:RandomAccessFile,frames:Long){require(frames in 1..1_000_000_000);val size=frames*4;require(size+36<=0xffffffffL);val b=ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN);b.put("RIFF".toByteArray());b.putInt((size+36).toInt());b.put("WAVEfmt ".toByteArray());b.putInt(16);b.putShort(1);b.putShort(2);b.putInt(RATE);b.putInt(RATE*4);b.putShort(4);b.putShort(16);b.put("data".toByteArray());b.putInt(size.toInt());file.seek(0);file.write(b.array())}
 fun writePcm(out:RandomAccessFile,data:FloatArray,start:Int=0,end:Int=data.size){val bytes=ByteBuffer.allocate((end-start)*2).order(ByteOrder.LITTLE_ENDIAN);for(i in start until end){require(data[i].isFinite());bytes.putShort((data[i].coerceIn(-1f,1f)*32767).roundToInt().toShort())};out.write(bytes.array())}
 fun validWav(file:File,frames:Long):Boolean=runCatching{if(file.length()!=44+frames*4)return false;RandomAccessFile(file,"r").use{f->val bytes=ByteArray(44);f.readFully(bytes);String(bytes,0,4)=="RIFF"&&String(bytes,8,4)=="WAVE"&&ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN).getInt(24)==RATE}}.getOrDefault(false)
}
