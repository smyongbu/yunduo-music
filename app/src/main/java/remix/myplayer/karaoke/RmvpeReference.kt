package remix.myplayer.karaoke

import android.content.Context
import android.os.SystemClock
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import org.json.JSONArray
import java.io.File
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.net.HttpURLConnection
import java.net.URL
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.MessageDigest
import kotlin.math.*

/** RMVPE 参考旋律在后台预计算，每帧间隔 10 毫秒。 */
internal class RmvpeReference(private val context: Context) {
    private val folder = File(context.noBackupFilesDir, "resource-packs/rmvpe/$VERSION")
    private val export = File(context.noBackupFilesDir, "resource-packs/rmvpe/$EXPORT_VERSION/rmvpe.onnx")
    private var installedOffline = false
    private val installedExport by lazy {
        export
            .takeIf { valid(it, EXPORT_SIZE, EXPORT_SHA256) }
    }
    val cacheVersion: String get() = if (OfflineModels.contains(context, export) || installedExport != null) EXPORT_VERSION else VERSION

    suspend fun analyze(vocals: File, status: (String) -> Unit): JSONArray {
        val model = modelFile(status)
        status("正在用 RMVPE 分析原唱音高")
        val coroutine = currentCoroutineContext()
        val rows = JSONArray()
        val handle = create(model.absolutePath)
        check(handle != 0L) { "RMVPE 模型无法打开" }
        try {
            RandomAccessFile(vocals, "r").use { file ->
                val sourceFrames = (file.length() - 44) / 4
                val samples = sourceFrames * 160 / 441
                check(samples > 0) { "原唱音轨为空" }
                val chunk = 8 * RATE
                for (start in 0L until samples step chunk.toLong()) {
                    coroutine.ensureActive()
                    val end = min(start + chunk, samples)
                    val left = max(0, start - RATE)
                    val right = min(end + RATE, samples)
                    val mono = resample(file, sourceFrames, left, right)
                    val hz = infer(handle, mono)
                    for (sample in start until end step 160L) {
                        val pitch = hz[((sample - left) / 160).toInt()]
                        if (pitch > 0) rows.put(JSONArray(listOf(sample / RATE.toDouble(), pitch.toDouble())))
                    }
                    status("RMVPE 音高分析 · ${end * 100 / samples}%")
                }
            }
        } finally {
            destroy(handle)
        }
        return rows
    }

    private fun resample(file: RandomAccessFile, frames: Long, left: Long, right: Long): FloatArray {
        val first = max(0, left * 441 / 160 - 16)
        val last = min(frames, right * 441 / 160 + 17)
        val bytes = ByteArray(((last - first) * 4).toInt())
        file.seek(44 + first * 4)
        file.readFully(bytes)
        val buffer = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
        val mono = FloatArray(bytes.size / 4) { (buffer.short.toInt() + buffer.short.toInt()) / 65536f }
        val cutoff = 0.34
        return FloatArray(max(1024, (right - left).toInt())) { i ->
            if (i >= right - left) return@FloatArray 0f
            val at = (i + left) * (441.0 / 160) - first
            val center = at.toInt()
            var sum = 0.0
            var gain = 0.0
            for (tap in center - 15..center + 16) {
                val d = at - tap
                if (abs(d) >= 16) continue
                val sinc = if (abs(d) < 1e-8) cutoff else sin(PI * cutoff * d) / (PI * d)
                val weight = sinc * (.5 + .5 * cos(PI * d / 16))
                sum += mono[tap.coerceIn(mono.indices)] * weight
                gain += weight
            }
            (sum / gain).toFloat()
        }
    }

    private suspend fun modelFile(status: (String) -> Unit): File {
        if (installedOffline && valid(export, EXPORT_SIZE, EXPORT_SHA256)) return export
        installedExport?.let { return it }
        val coroutine = currentCoroutineContext()
        if (OfflineModels.install(context, export, EXPORT_SIZE, EXPORT_SHA256, { coroutine.ensureActive() }) {
            status("正在准备内置 RMVPE · ${(it * 100).toInt()}%")
        }) {
            installedOffline = true
            return export
        }
        check(folder.isDirectory || folder.mkdirs()) { "无法创建 RMVPE 模型目录" }
        val target = File(folder, "rmvpe.onnx")
        if (valid(target)) return target
        val part = File(folder, "rmvpe.onnx.part")
        if (part.length() >= SIZE && !valid(part)) check(part.delete())
        val offset = part.length()
        if (offset < SIZE) {
            val coroutine = currentCoroutineContext()
            val conn = URL(URL_STRING).openConnection() as HttpURLConnection
            conn.connectTimeout = 15000
            conn.readTimeout = 15000
            if (offset > 0) conn.setRequestProperty("Range", "bytes=$offset-")
            try {
                val code = conn.responseCode
                val append = code == 206
                check(code == 200 || append) { "RMVPE 下载失败（HTTP $code）" }
                if (append) check(conn.getHeaderField("Content-Range") == "bytes $offset-${SIZE - 1}/$SIZE")
                var received = if (append) offset else 0L
                val initial = received
                val started = SystemClock.elapsedRealtime()
                var updated = 0L
                conn.inputStream.buffered().use { input ->
                    FileOutputStream(part, append).buffered().use { output ->
                        val buffer = ByteArray(131072)
                        while (true) {
                            coroutine.ensureActive()
                            val size = input.read(buffer)
                            if (size < 0) break
                            received += size
                            check(received <= SIZE) { "RMVPE 下载大小异常" }
                            output.write(buffer, 0, size)
                            val now = SystemClock.elapsedRealtime()
                            if (now - updated >= 500) {
                                val speed = (received - initial) * 1000 / max(1L, now - started)
                                status("下载 RMVPE · ${received / MIB}/${SIZE / MIB} MiB · ${speed / 1024} KiB/s · 剩约 ${(SIZE - received) / max(1L, speed)} 秒")
                                updated = now
                            }
                        }
                    }
                }
            } finally {
                conn.disconnect()
            }
        }
        status("正在校验 RMVPE 模型")
        check(valid(part)) { "RMVPE 模型校验失败" }
        check(part.renameTo(target)) { "无法保存 RMVPE 模型" }
        return target
    }

    private fun valid(file: File, size: Long = SIZE, sha256: String = SHA256): Boolean {
        if (file.length() != size) return false
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().buffered().use { input ->
            val buffer = ByteArray(131072)
            while (true) {
                val count = input.read(buffer)
                if (count < 0) break
                digest.update(buffer, 0, count)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it.toInt() and 255) } == sha256
    }

    private external fun create(modelPath: String): Long
    private external fun infer(handle: Long, audio: FloatArray): FloatArray
    private external fun destroy(handle: Long)

    companion object {
        const val VERSION = "648e1a7bf3795f39"
        private const val RATE = 16000
        private const val MIB = 1048576
        private const val SIZE = 185845903L
        private const val SHA256 = "648e1a7bf3795f39498841d35c2a100ab4997c045e7d5ed555b02aef0f3dfa32"
        private const val EXPORT_VERSION = "beb93afb92c26f6e"
        private const val EXPORT_SIZE = 361969528L
        private const val EXPORT_SHA256 = "beb93afb92c26f6e11cf523a537602191b25f11cdf0feef34a25980bd4426f5f"
        private const val URL_STRING = "https://huggingface.co/Scicom-intl/rmvpe-onnx/resolve/df25b8a1296f183d0bd8ddabeb616f0dcbf26d54/rmvpe.onnx"
        init { System.loadLibrary("karaoke_separation") }
    }
}
