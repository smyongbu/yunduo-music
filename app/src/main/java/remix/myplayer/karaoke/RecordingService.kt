package remix.myplayer.karaoke
import android.app.*
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.Looper
import remix.myplayer.service.MusicServiceRemote
import remix.myplayer.service.playback.Playback
import androidx.core.app.NotificationCompat
import remix.myplayer.R
class RecordingService:Service(){
 private val session by lazy{KaraokeSession.get(this)}
 private val handler=Handler(Looper.getMainLooper())
 private var wake:android.os.PowerManager.WakeLock?=null
 private var recordingPlayback:Playback?=null
 private var monitored=false
 private val monitor=object:Runnable{override fun run(){if(session.isRecording()){if(monitored&&!remix.myplayer.service.playback.MusicStateSource.currentPlaybackUiState.isPlaying)session.stop();handler.postDelayed(this,500)}}}
 override fun onCreate(){super.onCreate();if(Build.VERSION.SDK_INT>=26)(getSystemService(NOTIFICATION_SERVICE) as NotificationManager).createNotificationChannel(NotificationChannel("karaoke-recording","K歌录音",NotificationManager.IMPORTANCE_LOW))}
 override fun onStartCommand(intent:Intent?,flags:Int,startId:Int):Int{
  if(intent?.action=="stop"){session.stop();return START_NOT_STICKY}
  val id=intent?.getStringExtra("id")?:return START_NOT_STICKY
  val stop=PendingIntent.getService(this,0,Intent(this,RecordingService::class.java).setAction("stop"),PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
  val open=PendingIntent.getActivity(this,0,packageManager.getLaunchIntentForPackage(packageName),PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
  val notice=NotificationCompat.Builder(this,"karaoke-recording").setSmallIcon(R.drawable.ic_library_music_24dp).setContentTitle("正在录制K歌").setContentText("点击停止保存录音").setContentIntent(open).addAction(0,"停止并保存",stop).setOngoing(true).build()
  if(Build.VERSION.SDK_INT>=29)startForeground(2108,notice,if(Build.VERSION.SDK_INT>=30)ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE else 0)else startForeground(2108,notice)
  wake=(getSystemService(POWER_SERVICE) as android.os.PowerManager).newWakeLock(android.os.PowerManager.PARTIAL_WAKE_LOCK,"karaoke:recording").apply{acquire(3600000L)}
  session.onCaptureStarted={handler.post{
   recordingPlayback=MusicServiceRemote.service?.playback
   recordingPlayback?.apply {
    setPauseAtItemEnd(true)
    seek(intent.getLongExtra("position",0))
    start()
   }
   monitored=true
   handler.postDelayed(monitor,1500)
  }}
  session.onDone={stopSelf()}
  session.start(id)
  return START_NOT_STICKY
 }
 override fun onDestroy(){
  handler.removeCallbacksAndMessages(null)
  val playback=recordingPlayback
  if(playback!=null&&playback===MusicServiceRemote.service?.playback){
   playback.pause()
   playback.setPauseAtItemEnd(false)
  }
  wake?.let{if(it.isHeld)it.release()}
  session.stop()
  session.onDone=null
  session.onCaptureStarted=null
  if(Build.VERSION.SDK_INT>=24)stopForeground(STOP_FOREGROUND_REMOVE)else stopForeground(true)
  super.onDestroy()
 }
 override fun onBind(intent:Intent?)=null
}
