package remix.myplayer.karaoke
import android.app.*
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.*
import androidx.core.app.NotificationCompat
import remix.myplayer.R
class SeparationService:Service(){
 private lateinit var engine:LocalSeparation
 private var wake:PowerManager.WakeLock?=null
 private fun notice(text:String)=NotificationCompat.Builder(this,"karaoke-generation").setSmallIcon(R.drawable.ic_library_music_24dp).setContentTitle("K歌伴奏生成").setContentText(text).setOngoing(true).setOnlyAlertOnce(true).build()
 override fun onCreate(){super.onCreate();engine=LocalSeparation.get(this);if(Build.VERSION.SDK_INT>=26)(getSystemService(NOTIFICATION_SERVICE) as NotificationManager).createNotificationChannel(NotificationChannel("karaoke-generation","伴奏生成进度",NotificationManager.IMPORTANCE_LOW))}
 override fun onStartCommand(intent:Intent?,flags:Int,startId:Int):Int{
  val action=intent?.action?:return START_NOT_STICKY
  val type=if(Build.VERSION.SDK_INT>=35&&action=="generate")ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROCESSING else ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
  if(Build.VERSION.SDK_INT>=29)startForeground(2107,notice("准备本地任务"),type)else startForeground(2107,notice("准备本地任务"))
  wake=(getSystemService(POWER_SERVICE) as PowerManager).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK,"karaoke:separation").apply{acquire(30*60*1000L)}
  engine.onUpdate={text->(getSystemService(NOTIFICATION_SERVICE) as NotificationManager).notify(2107,notice(text))};engine.onDone={stopSelf()};engine.run(action);return START_NOT_STICKY
 }
 override fun onDestroy(){engine.onUpdate=null;engine.onDone=null;engine.pause();if(wake?.isHeld==true)wake?.release();if(Build.VERSION.SDK_INT>=24)stopForeground(STOP_FOREGROUND_REMOVE)else stopForeground(true);super.onDestroy()}
 override fun onBind(intent:Intent?)=null
}
