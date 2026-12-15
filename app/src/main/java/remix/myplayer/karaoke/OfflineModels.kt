package remix.myplayer.karaoke

import android.content.Context
import android.os.SystemClock
import java.io.File
import java.io.FileNotFoundException
import java.security.MessageDigest

internal object OfflineModels {
    private fun asset(context: Context, target: File) =
        "offline-models/" + target.relativeTo(File(context.noBackupFilesDir, "resource-packs")).invariantSeparatorsPath

    fun contains(context: Context, target: File): Boolean = try {
        context.assets.open(asset(context, target)).use { true }
    } catch (_: FileNotFoundException) {
        false
    }

    @Synchronized
    fun install(
        context: Context,
        target: File,
        expected: Long,
        sha256: String,
        checkpoint: () -> Unit = {},
        progress: (Double) -> Unit = {},
    ): Boolean {
        val input = try {
            context.assets.open(asset(context, target))
        } catch (_: FileNotFoundException) {
            return false
        }
        input.use {
            val folder = requireNotNull(target.parentFile)
            check(folder.isDirectory || folder.mkdirs()) { "无法创建模型目录" }
            check(folder.usableSpace > expected) { "手机空间不足，无法准备内置模型" }
            val part = File(folder, target.name + ".offline.part")
            try {
                val digest = MessageDigest.getInstance("SHA-256")
                val buffer = ByteArray(131072)
                var written = 0L
                var lastUpdate = 0L
                part.outputStream().use { output ->
                    while (true) {
                        checkpoint()
                        val count = input.read(buffer)
                        if (count < 0) break
                        written += count
                        check(written <= expected) { "内置模型大小不匹配" }
                        digest.update(buffer, 0, count)
                        output.write(buffer, 0, count)
                        val now = SystemClock.elapsedRealtime()
                        if (now - lastUpdate >= 250) {
                            progress(written.toDouble() / expected)
                            lastUpdate = now
                        }
                    }
                }
                val actual = digest.digest().joinToString("") { "%02x".format(it.toInt() and 255) }
                check(written == expected && actual == sha256) { "内置模型校验失败" }
                checkpoint()
                check(part.renameTo(target)) { "无法保存内置模型" }
            } finally {
                part.delete()
            }
        }
        return true
    }
}
