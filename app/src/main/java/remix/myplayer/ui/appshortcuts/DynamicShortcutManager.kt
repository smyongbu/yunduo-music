package remix.myplayer.ui.appshortcuts

import android.annotation.TargetApi
import android.content.Context
import android.content.ContextWrapper
import android.content.pm.ShortcutInfo
import android.content.pm.ShortcutManager
import android.os.Build
import remix.myplayer.ui.appshortcuts.shortcuttype.BaseShortcutType.Companion.ID_PREFIX
import remix.myplayer.ui.appshortcuts.shortcuttype.LastAddedShortcutType
import remix.myplayer.ui.appshortcuts.shortcuttype.MyLoveShortcutType
import remix.myplayer.ui.appshortcuts.shortcuttype.ShuffleShortcutType

/**
 * Created by Remix on 2017/11/1.
 */
@TargetApi(Build.VERSION_CODES.N_MR1)
class DynamicShortcutManager(private val context: Context) : ContextWrapper(context.applicationContext) {
  private var shortcutManger: ShortcutManager? = null

  private val defaultShortcut: List<ShortcutInfo>
    get() = listOf(ShuffleShortcutType(context).shortcutInfo,
        MyLoveShortcutType(context).shortcutInfo,
        LastAddedShortcutType(context).shortcutInfo)

  init {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N_MR1)
      shortcutManger = getSystemService(ShortcutManager::class.java)
  }

  fun setUpShortcut() {
    val manager = shortcutManger ?: return
    manager.removeDynamicShortcuts(listOf(ID_PREFIX + "continue_play", "com.squareup.leakcanary.dynamic_shortcut"))
    if (manager.dynamicShortcuts.isNullOrEmpty()) {
      manager.addDynamicShortcuts(defaultShortcut)
    }
  }

//  fun updateContinueShortcut(service: MusicService) {
//    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N_MR1)
//      shortcutManger?.updateShortcuts(listOf(ContinuePlayShortcutType(service).shortcutInfo))
//  }
}
