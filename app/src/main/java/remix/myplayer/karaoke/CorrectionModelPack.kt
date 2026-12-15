package remix.myplayer.karaoke

import android.content.Context
import android.net.Uri
import android.provider.DocumentsContract
import android.os.Process
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest

internal class CorrectionModelPack(private val context: Context) {
    private val spec = context.assets.open("app/correction-model.json").bufferedReader().use { JSONObject(it.readText()) }
    private val folder = File(context.noBackupFilesDir, "resource-packs/" + spec.getString("relativeDirectory"))
    private val files = spec.getJSONArray("files").let { items ->
        List(items.length()) { index -> items.getJSONObject(index) }
    }

    fun available() = android.os.Build.VERSION.SDK_INT >= 23 && Process.is64Bit() && files.all {
        val target = File(folder, it.getString("path"))
        target.length() == it.getLong("bytes") || OfflineModels.contains(context, target)
    }

    @Synchronized fun verifiedFolder(): File {
        check(available()) { "请在 64 位应用中安装完整的 Diff-Pitcher 模型资源" }
        for (item in files) {
            val target = File(folder, item.getString("path"))
            if (target.isFile && runCatching { verify(target, item) }.isSuccess) continue
            check(OfflineModels.install(context, target, item.getLong("bytes"), item.getString("sha256"))) {
                "Diff-Pitcher 模型校验失败，请重新同步模型"
            }
        }
        return folder
    }

    private fun verify(file: File, item: JSONObject) {
        check(file.length() == item.getLong("bytes")) { "修音模型文件大小不匹配" }
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().buffered().use { input ->
            val buffer = ByteArray(131072)
            while (true) {
                val count = input.read(buffer)
                if (count < 0) break
                digest.update(buffer, 0, count)
            }
        }
        val actual = digest.digest().joinToString("") { "%02x".format(it.toInt() and 255) }
        check(actual == item.getString("sha256")) { "Diff-Pitcher 模型校验失败，请重新同步模型" }
    }

    @Synchronized fun install(tree: Uri) {
        check(android.os.Build.VERSION.SDK_INT >= 23 && Process.is64Bit()) { "模型修音需要 64 位应用" }
        val resolver = context.contentResolver
        val id = DocumentsContract.getTreeDocumentId(tree)
        val children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, id)
        val columns = arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME, DocumentsContract.Document.COLUMN_DOCUMENT_ID)
        val entries = mutableMapOf<String, Uri>()
        resolver.query(children, columns, null, null, null)?.use { cursor ->
            while (cursor.moveToNext()) entries[cursor.getString(0)] =
                DocumentsContract.buildDocumentUriUsingTree(tree, cursor.getString(1))
        }
        check(files.all { entries.containsKey(it.getString("path")) }) { "请选择同时包含 pitcher.onnx 和 bigvgan.onnx 的文件夹" }
        check(folder.isDirectory || folder.mkdirs()) { "无法创建修音资源目录" }
        val pending = mutableListOf<Pair<File,File>>()
        try {
            for (item in files) {
                val name = item.getString("path")
                val target = File(folder, name)
                if (target.isFile && runCatching { verify(target, item) }.isSuccess) continue
                val expected = item.getLong("bytes")
                check(folder.usableSpace > expected) { "手机空间不足，无法安装修音模型" }
                val part = File(folder, "$name.import.part")
                pending.add(part to target)
                requireNotNull(resolver.openInputStream(entries.getValue(name))).buffered().use { input ->
                    part.outputStream().buffered().use { output ->
                        val buffer = ByteArray(131072)
                        var count = 0L
                        while (true) {
                            val n = input.read(buffer)
                            if (n < 0) break
                            count += n
                            check(count <= expected) { "所选模型版本不匹配" }
                            output.write(buffer, 0, n)
                        }
                    }
                }
                verify(part, item)
            }
            for ((part,target) in pending) check(part.renameTo(target)) { "无法保存修音模型" }
        } finally { pending.forEach { it.first.delete() } }
    }
}
