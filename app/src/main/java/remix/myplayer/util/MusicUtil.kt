package remix.myplayer.util

import android.content.ContentUris
import android.content.Context
import android.content.Intent
import android.media.RingtoneManager
import android.os.Build
import android.provider.MediaStore.Audio
import android.provider.Settings
import androidx.core.net.toUri
import remix.myplayer.R
import remix.myplayer.service.MusicService
import remix.myplayer.ui.nav.MessageNotifier

object MusicUtil {

  fun makeCmdIntent(cmd: Int, shuffle: Boolean): Intent {
    return Intent(MusicService.ACTION_CMD).putExtra(MusicService.EXTRA_COMMAND, cmd)
      .putExtra(MusicService.EXTRA_SHUFFLE, shuffle)
  }

  fun makeCmdIntent(cmd: Int): Intent {
    return makeCmdIntent(cmd, false)
  }

  /**
   * 设置铃声
   */
  fun setRing(context: Context, audioId: Long): Boolean {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !Settings.System.canWrite(context)) {
      MessageNotifier.show(R.string.please_give_write_settings_permission)
      val intent = Intent(Settings.ACTION_MANAGE_WRITE_SETTINGS, ("package:" + context.packageName).toUri())
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      Util.startActivitySafely(context, intent)
      return false
    }
    val uri = ContentUris.withAppendedId(Audio.Media.EXTERNAL_CONTENT_URI, audioId)
    val success = runCatching {
      RingtoneManager.setActualDefaultRingtoneUri(context, RingtoneManager.TYPE_RINGTONE, uri)
      val current = RingtoneManager.getActualDefaultRingtoneUri(context, RingtoneManager.TYPE_RINGTONE)
      current?.path == uri.path
    }.getOrDefault(false)
    MessageNotifier.show(if (success) R.string.set_ringtone_success else R.string.set_ringtone_error)
    return success
  }
}
