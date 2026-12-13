package remix.myplayer.service.playback

import android.content.Context
import android.net.Uri
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.database.StandaloneDatabaseProvider
import androidx.media3.datasource.DataSource
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.datasource.ResolvingDataSource
import androidx.media3.datasource.TransferListener
import androidx.media3.datasource.cache.CacheDataSource
import androidx.media3.datasource.cache.ContentMetadata
import androidx.media3.datasource.cache.ContentMetadataMutations
import androidx.media3.datasource.cache.NoOpCacheEvictor
import androidx.media3.datasource.cache.SimpleCache
import org.json.JSONArray
import org.json.JSONObject
import remix.myplayer.data.model.audio.Song
import java.io.File
import java.io.IOException

/** 播放器只向上游请求缺失的区间。磁盘索引只含内部 URI，签名地址在更内层解析。 */
@OptIn(UnstableApi::class)
internal object NavidromeDownloads {
    private const val META = "custom_navidrome_song"
    private const val RESERVE = 512L * 1024 * 1024
    private var store: SimpleCache? = null

    @Synchronized private fun cache(ctx: Context): SimpleCache = store ?: SimpleCache(
        File(ctx.noBackupFilesDir, "navidrome-audio"), NoOpCacheEvictor(),
        StandaloneDatabaseProvider(ctx.applicationContext)
    ).also { store = it }

    private fun prefs(ctx: Context) = ctx.getSharedPreferences("navidrome_playback", Context.MODE_PRIVATE)
    fun enabled(ctx: Context) = prefs(ctx).getBoolean("download", true)
    fun setEnabled(ctx: Context, enabled: Boolean) {
        prefs(ctx).edit().putBoolean("download", enabled).apply()
    }

    fun factory(ctx: Context, song: Song.Remote) = DataSource.Factory {
        DownloadSource(ctx.applicationContext, song)
    }

    /** MediaExtractor 需要可定位的完整文件。沿用播放数据源，已有片段直接读取，缺失部分才请求服务器。 */
    fun copyForSeparation(ctx: Context, song: Song.Remote, target: File,
                          checkpoint: () -> Unit, progress: (Double) -> Unit) {
        val uri = song.contentUri
        check(uri.scheme == Navidrome.scheme && Navidrome.current(ctx)?.owns(uri) == true) {
            "请先登录歌曲所属的 Navidrome 账号"
        }
        val source = factory(ctx, song).createDataSource()
        try {
            try {
                checkpoint()
                val length = source.open(DataSpec(uri))
                val expected = if (length > 0) length else song.size
                val buffer = ByteArray(128 * 1024)
                var total = 0L
                var nextUpdate = 0L
                target.outputStream().use { output ->
                    while (true) {
                        checkpoint()
                        val count = source.read(buffer, 0, buffer.size)
                        if (count < 0) break
                        output.write(buffer, 0, count)
                        total += count
                        val now = android.os.SystemClock.elapsedRealtime()
                        if (now >= nextUpdate) {
                            check(Navidrome.isConnectedTo(uri)) { "请重新登录歌曲所属的 Navidrome 账号" }
                            check(ctx.noBackupFilesDir.usableSpace > 32L * 1024 * 1024) { "手机剩余空间不足，无法读取云端歌曲" }
                            progress(if (expected > 0) (total.toDouble() / expected).coerceAtMost(1.0) else 0.0)
                            nextUpdate = now + 250
                        }
                    }
                }
                check(total > 0 && (expected <= 0 || total == expected)) { "云端歌曲不完整，请重试" }
            } finally {
                source.close()
            }
        } catch (error: IOException) {
            // 超时也可能是 InterruptedIOException，只有用户请求暂停才向分离队列传递暂停状态。
            checkpoint()
            throw IOException("读取云端歌曲失败，请检查网络和手机剩余空间后重试")
        }
        checkpoint()
        check(Navidrome.isConnectedTo(uri)) { "请重新登录歌曲所属的 Navidrome 账号" }
    }

    private class DownloadSource(val ctx: Context, val song: Song.Remote) : DataSource {
        private val safe = song.contentUri
        private val key = safe.toString()
        private val listeners = mutableListOf<TransferListener>()
        private var source: DataSource? = null
        private var writing = false

        override fun addTransferListener(listener: TransferListener) {
            listeners.add(listener)
            source?.addTransferListener(listener)
        }

        override fun open(dataSpec: DataSpec): Long {
            if (Navidrome.current(ctx)?.owns(safe) != true) throw IOException("请重新连接 Navidrome")
            val upstream = ResolvingDataSource.Factory(DefaultHttpDataSource.Factory(), Navidrome.resolver(ctx, safe))
            val local = runCatching { cache(ctx).also { it.checkInitialization() } }.getOrNull()
            val dir = ctx.noBackupFilesDir
            writing = local != null && enabled(ctx) && dir.usableSpace > RESERVE + song.size.coerceAtLeast(0)
            val data = if (local == null) upstream.createDataSource() else {
                val factory = CacheDataSource.Factory().setCache(local)
                    .setCacheKeyFactory { key }
                    .setUpstreamDataSourceFactory(upstream)
                    .setFlags(CacheDataSource.FLAG_IGNORE_CACHE_ON_ERROR)
                if (!writing) factory.setCacheWriteDataSinkFactory(null)
                factory.createDataSource()
            }
            source = data
            listeners.forEach(data::addTransferListener)
            return data.open(dataSpec)
        }

        override fun getUri(): Uri? = if (source == null) null else safe
        override fun read(buffer: ByteArray, offset: Int, length: Int) =
            checkNotNull(source).read(buffer, offset, length)

        override fun close() {
            val data = source ?: return
            source = null
            data.close()
            if (!writing) return
            // 关闭后最后一个片段才提交。跳播或中断留下的空洞不能计为整首。
            runCatching {
                val local = cache(ctx)
                if (!complete(local, key) || local.getContentMetadata(key).contains(META)) return
                val row = JSONObject().put("id", safe.lastPathSegment).put("title", song.title)
                    .put("artist", song.artist).put("album", song.album).put("duration", song.duration / 1000)
                    .put("bitRate", safe.getQueryParameter("bitRate")?.toIntOrNull() ?: 0)
                    .put("savedAt", System.currentTimeMillis()).put("downloadKey", key)
                local.applyContentMetadataMutations(key, ContentMetadataMutations().set(META, row.toString()))
            }
        }
    }

    private fun complete(local: SimpleCache, key: String): Boolean {
        val size = ContentMetadata.getContentLength(local.getContentMetadata(key))
        return size > 0 && local.isCached(key, 0, size)
    }

    private fun keys(local: SimpleCache, session: Navidrome.Session) =
        local.keys.filter { session.owns(Uri.parse(it)) }

    fun list(ctx: Context, session: Navidrome.Session, summary: Boolean): JSONObject {
        val local = cache(ctx)
        local.checkInitialization()
        val keys = keys(local, session)
        val finished = keys.filter { local.getContentMetadata(it).contains(META) && complete(local, it) }
        val size = keys.sumOf { local.getCachedBytes(it, 0, Long.MAX_VALUE) }
        val result = JSONObject().put("count", finished.size).put("bytes", size)
            .put("lowSpace", ctx.noBackupFilesDir.usableSpace <= RESERVE)
        if (summary) return result
        val songs = finished.mapNotNull { key ->
            val json = local.getContentMetadata(key).get(META, "") ?: return@mapNotNull null
            runCatching { JSONObject(json) }.getOrNull()
        }.sortedByDescending { it.optLong("savedAt") }
        return result.put("songs", JSONArray(songs))
    }

    fun queue(ctx: Context, session: Navidrome.Session, keys: List<String>): List<Song> {
        val local = cache(ctx)
        return keys.map { key ->
            val uri = Uri.parse(key)
            require(uri.scheme == Navidrome.scheme && session.owns(uri) && complete(local, key)) {
                "下载已失效，请重新打开已下载列表"
            }
            val row = JSONObject(local.getContentMetadata(key).get(META, "")!!)
            Song.Remote(row.getString("title"), row.optString("album"), row.optString("artist"),
                row.optLong("duration") * 1000, key, ContentMetadata.getContentLength(local.getContentMetadata(key)),
                "", "", "", 0, "", "")
        }
    }

    fun clear(ctx: Context, session: Navidrome.Session) {
        val local = cache(ctx)
        keys(local, session).forEach(local::removeResource)
    }
}
