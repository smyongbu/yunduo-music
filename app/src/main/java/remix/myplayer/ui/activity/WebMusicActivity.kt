package remix.myplayer.ui.activity

import android.content.Intent
import android.graphics.BitmapFactory
import android.graphics.Color
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Bundle
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import android.content.ContentValues
import android.provider.MediaStore
import android.os.Build
import android.provider.OpenableColumns
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.lifecycleScope
import dagger.hilt.android.AndroidEntryPoint
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import remix.myplayer.data.db.room.entity.PlayList
import remix.myplayer.data.db.room.entity.WebDav
import remix.myplayer.data.model.audio.Song
import remix.myplayer.data.prefs.SettingPrefs
import remix.myplayer.helper.AudioTagWriter
import remix.myplayer.helper.AudioTagFile
import remix.myplayer.lyric.provider.EmbeddedProvider
import remix.myplayer.helper.EQHelper
import remix.myplayer.helper.SleepTimer
import remix.myplayer.lyric.LyricManager
import remix.myplayer.lyric.LyricLine
import remix.myplayer.karaoke.KaraokeLyrics
import remix.myplayer.karaoke.KaraokeTakePreview
import remix.myplayer.lyric.PerWordLyricLine
import remix.myplayer.lyric.provider.ILyricsProvider
import remix.myplayer.data.model.misc.LyricOrder
import remix.myplayer.service.playback.Navidrome
import remix.myplayer.service.playback.NavidromeDownloads
import remix.myplayer.data.model.smb.SmbClientDelegateProvider
import remix.myplayer.data.db.room.entity.Smb
import remix.myplayer.repo.SmbRepository
import remix.myplayer.repo.ArtistRepository
import remix.myplayer.misc.MediaScanner
import com.bumptech.glide.Glide
import java.io.ByteArrayOutputStream
import remix.myplayer.repo.HistoryRepository
import remix.myplayer.repo.PlayListRepository
import remix.myplayer.repo.SongRepository
import remix.myplayer.repo.WebDavRepository
import remix.myplayer.repo.usecase.PlayFromUriUseCase
import remix.myplayer.service.Command
import remix.myplayer.service.MusicService
import remix.myplayer.service.MusicServiceRemote
import remix.myplayer.service.playback.MusicStateSource
import remix.myplayer.ui.activity.base.BaseMusicActivity
import remix.myplayer.ui.nav.MessageNotifier
import remix.myplayer.util.MusicUtil
import remix.myplayer.util.Util
import com.thegrizzlylabs.sardineandroid.impl.OkHttpSardine
import java.io.ByteArrayInputStream
import java.io.File
import javax.inject.Inject

/** 本地网页为唯一主界面，服务、数据库及媒体能力复用 APlayer。 */
@AndroidEntryPoint
class ComposeActivity : BaseMusicActivity() {
    @Inject lateinit var songs: SongRepository
    @Inject lateinit var lists: PlayListRepository
    @Inject lateinit var history: HistoryRepository
    @Inject lateinit var dav: WebDavRepository
    @Inject lateinit var prefs: SettingPrefs
    @Inject lateinit var themePrefs: remix.myplayer.data.prefs.ThemePrefs
    @Inject lateinit var lyrics: LyricManager
    @Inject lateinit var lyricProviders: Set<@JvmSuppressWildcards ILyricsProvider>
    @Inject lateinit var smbRepo: SmbRepository
    @Inject lateinit var smbProvider: SmbClientDelegateProvider
    @Inject lateinit var playFromUri: PlayFromUriUseCase
    @Inject lateinit var artists: ArtistRepository
    private val separation by lazy { remix.myplayer.karaoke.LocalSeparation.get(this) }
    private val generatedSources=mutableMapOf<Long,Long>()
    private val karaokeTracks=mutableMapOf<Long,String>()
    private var karaokeGuideGain = 0f
    private var karaokeBackingGain = 1f
    private val karaokeAudioPrefs by lazy { getSharedPreferences("karaoke_audio", MODE_PRIVATE) }
    private var karaokeVocalFiles = emptyMap<Long, File>()
    private var analyzedSongId:Long? = null
    private var restoringKaraokeId:Long? = null
    private var generatedLyricFile: File? = null
    private val recordingSources=mutableMapOf<Long,String>()
    private data class CompletedPlayback(val uri: String, val recordingId: String, val work: JSONObject? = null)
    private var completedPlayback: CompletedPlayback? = null
    private val workFileName = Regex("work\\.(wav|mp3|flac)")
    private val recordingDirectoryName = Regex("[a-f0-9-]{36}")
    private val karaoke by lazy { remix.myplayer.karaoke.KaraokeSession.get(this) }
    private val takePreview=KaraokeTakePreview(lifecycleScope) { emit("notice","无法播放录音试听") }
    private var recordingPermissionSong:String?=null
    private val microphonePermission=registerForActivityResult(ActivityResultContracts.RequestPermission()){granted->
        val id=recordingPermissionSong;recordingPermissionSong=null
        if(granted&&id!=null)lifecycleScope.launch{runCatching{startRecording(resolve(id))}.onFailure{karaoke.failStart(it.message?:"录音启动失败");emit("notice",it.message?:"录音启动失败")}}
        else {karaoke.failStart("请允许麦克风权限后重试");emit("notice","请允许麦克风权限后重试")}
    }
    private var livePermissionSong:Long?=null
    private var permissionForMonitor=false
    private val livePermission=registerForActivityResult(ActivityResultContracts.RequestPermission()){granted->
        val songId=livePermissionSong
        livePermissionSong=null
        if(granted && songId!=null)runCatching{startLiveFeedback(songId,permissionForMonitor)}
            .onFailure{emit("notice",it.message?:"无法开始实时跟唱")}
        else if(songId!=null)emit("notice","请允许麦克风权限后重试")
    }
    private data class VocalEdit(val trim:remix.myplayer.karaoke.RecordingWorkAudio.Trim?,val denoise:Boolean,val gain:Double)
    private data class AudioExport(val file:File,val tags:ByteArray?,val edit:VocalEdit?)
    private var exportingAudio:AudioExport?=null
    private fun saveAudioFile(file:File,name:String,tags:ByteArray?=null,edit:VocalEdit?=null) {
        check(exportingAudio==null) { "请先完成上一次保存" }
        exportingAudio=AudioExport(file,tags,edit)
        val intent=Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
            .setType(remix.myplayer.karaoke.NativeWorkAudio.mime(name)).putExtra(Intent.EXTRA_TITLE,name)
        try { saveAudio.launch(intent) } catch(e:Exception) {
            exportingAudio=null
            throw e
        }
    }
    private val saveAudio=registerForActivityResult(ActivityResultContracts.StartActivityForResult()){result->
        val uri=if(result.resultCode==RESULT_OK) result.data?.data else null
        val pending=exportingAudio
        exportingAudio=null
        if(uri!=null && pending!=null) lifecycleScope.launch {
          val (file,tags,edit)=pending
          val success=withContext(Dispatchers.IO) {
            runCatching { contentResolver.openOutputStream(uri)?.use { output ->
            if (edit != null) {
                val temp = File.createTempFile("edited-vocal-", ".wav", cacheDir)
                try {
                    remix.myplayer.karaoke.RecordingWorkAudio.write(file,null,
                        remix.myplayer.karaoke.RecordingWorkAudio.Timing(0.0,1.0,0.0),
                        edit.trim,byteArrayOf(),temp,edit.denoise,edit.gain)
                    temp.inputStream().use { it.copyTo(output) }
                } finally { temp.delete() }
            } else java.io.DataInputStream(file.inputStream()).use { input ->
                if (tags!=null) {
                    val header=ByteArray(8)
                    input.readFully(header)
                    val size=file.length()-8+tags.size
                    require(size in 0..0xffffffffL && String(header,0,4,Charsets.US_ASCII)=="RIFF") { "WAV 大小或格式无效" }
                    java.nio.ByteBuffer.wrap(header).order(java.nio.ByteOrder.LITTLE_ENDIAN).putInt(4,size.toInt())
                    output.write(header)
                }
                input.copyTo(output)
                if(tags!=null) output.write(tags)
            }
            } ?: error("无法写入目标文件") }.isSuccess
          }
          emit("notice",if(success) "音轨已保存" else "音轨保存失败")
        }
    }
    private val mediaScanner by lazy { MediaScanner(this) }
    private lateinit var web: WebView
    private var navigationBottom = 0

    private fun applyLegacyNavigationColor() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            window.navigationBarColor = if (themePrefs.coloredNaviBar) themePrefs.primaryColor else Color.rgb(21, 21, 21)
        }
    }

    private var ready = false
    private var knownSongs = emptyList<Song>()
    private val remoteSongs = mutableMapOf<String, Song>()
    private val origin = "https://appassets.androidplatform.net"
    private var documentRequestId: String? = null
    private var exportContent = ""
    private var modelSelection: CompletableDeferred<Uri?>? = null
    private val pickCorrectionPack = registerForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri ->
        modelSelection?.complete(uri)
    }
    private suspend fun importCorrectionPack(): Boolean {
        check(modelSelection == null) { "已有模型选择窗口" }
        val selection = CompletableDeferred<Uri?>()
        modelSelection = selection
        val tree = try {
            pickCorrectionPack.launch(null)
            selection.await()
        } finally { modelSelection = null } ?: return false
        withContext(Dispatchers.IO) { karaoke.importCorrectionPack(tree) }
        return true
    }
    private var coverSelection: CompletableDeferred<Uri?>? = null
    private val pickCover = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        coverSelection?.complete(uri)
    }
    private suspend fun chooseRecordingCover(id: String): Any {
        check(coverSelection == null) { "已有图片选择窗口" }
        val selection = CompletableDeferred<Uri?>()
        coverSelection = selection
        val uri = try {
            pickCover.launch(arrayOf("image/*"))
            selection.await()
        } finally {
            coverSelection = null
        } ?: return JSONObject.NULL
        require(uri.scheme == "content") { "请选择手机中的图片" }
        return withContext(Dispatchers.IO) {
            val glide = Glide.with(applicationContext)
            val target = glide.asBitmap().load(uri).centerCrop().skipMemoryCache(true)
                .diskCacheStrategy(com.bumptech.glide.load.engine.DiskCacheStrategy.NONE).submit(384,384)
            try {
                val bytes = ByteArrayOutputStream().use { out ->
                    check(target.get().compress(android.graphics.Bitmap.CompressFormat.JPEG,86,out)) { "封面转换失败" }
                    out.toByteArray()
                }
                karaoke.setCover(id,"",bytes)
            } finally {
                glide.clear(target)
            }
        }
    }
    private val pickText = registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        val requestId = documentRequestId ?: return@registerForActivityResult
        documentRequestId = null
        lifecycleScope.launch {
            val data = withContext(Dispatchers.IO) {
                runCatching { if (uri == null) null else contentResolver.openInputStream(uri)?.use { stream ->
                    val output = ByteArrayOutputStream()
                    val buffer = ByteArray(8192)
                    while (true) { val count = stream.read(buffer); if (count < 0) break; require(output.size() + count <= 2_000_000); output.write(buffer, 0, count) }
                    output.toByteArray().toString(Charsets.UTF_8)
                } }.getOrNull()
            }
            emit("reply", JSONObject().put("id", requestId).put("ok", data != null).put("data", data).put("error", "已取消或文件无法读取"))
        }
    }
    private var exporting = false
    private val saveText = registerForActivityResult(ActivityResultContracts.CreateDocument("audio/x-mpegurl")) { uri ->
        val content = exportContent
        exportContent = ""
        exporting = false
        if (uri != null) lifecycleScope.launch {
            val result = withContext(Dispatchers.IO) { runCatching {
                checkNotNull(contentResolver.openOutputStream(uri)).use { it.write(content.toByteArray(Charsets.UTF_8)) }
            } }
            emit("notice", if (result.isSuccess) "歌单导出成功" else "歌单写入失败，请检查目标文件权限和剩余空间")
        }
    }
    private var audioImportMode = "copy"
    private val pickAudio = registerForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        if (uris.isEmpty()) return@registerForActivityResult
        lifecycleScope.launch {
            withContext(Dispatchers.IO) {
                uris.forEach { uri ->
                    try {
                        val name = contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { if (it.moveToFirst()) it.getString(0) else null } ?: "导入音乐"
                        if (audioImportMode == "link") {
                            contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
                            val links = JSONObject(prefs.sp.getString("linked_audio", "{}") ?: "{}")
                            links.put(uri.toString(), name)
                            prefs.sp.edit().putString("linked_audio", links.toString()).apply()
                            return@forEach
                        }
                        val values = ContentValues().apply { put(MediaStore.Audio.Media.DISPLAY_NAME, name); put(MediaStore.Audio.Media.MIME_TYPE, contentResolver.getType(uri) ?: "audio/mpeg"); if (Build.VERSION.SDK_INT >= 29) { put(MediaStore.Audio.Media.RELATIVE_PATH, "Music/听歌与K歌"); put(MediaStore.Audio.Media.IS_PENDING, 1) } }
                        val target = contentResolver.insert(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, values) ?: error("创建文件失败")
                        try {
                            contentResolver.openInputStream(uri)!!.use { input -> contentResolver.openOutputStream(target)!!.use { input.copyTo(it) } }
                            fun digest(source: Uri): ByteArray {
                                val hash = java.security.MessageDigest.getInstance("SHA-256")
                                contentResolver.openInputStream(source)!!.use { stream ->
                                    val buffer = ByteArray(65536)
                                    while (true) {
                                        val count = stream.read(buffer)
                                        if (count < 0) break
                                        hash.update(buffer, 0, count)
                                    }
                                }
                                return hash.digest()
                            }
                            check(digest(uri).contentEquals(digest(target))) { "复制校验失败" }
                            if (Build.VERSION.SDK_INT >= 29) contentResolver.update(target, ContentValues().apply { put(MediaStore.Audio.Media.IS_PENDING, 0) }, null, null)
                        } catch (e: Exception) { contentResolver.delete(target, null, null); throw e }
                        if (audioImportMode == "move") {
                            val deleted = runCatching {
                                android.provider.DocumentsContract.deleteDocument(contentResolver, uri)
                            }.getOrDefault(false)
                            if (!deleted) emit("notice", "已复制，原文件删除未获允许，请手动删除原文件")
                        }
                    } catch (_: Exception) { android.util.Log.e("听歌错误", "导入音乐失败"); emit("notice", "部分歌曲导入失败，请检查文件权限") }
                }
            }
            runCatching { refresh() }.onFailure { emit("notice", "导入后请允许读取音乐，再刷新曲库") }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        installSplashScreen()
        super.onCreate(savedInstanceState)
        karaokeGuideGain = karaokeAudioPrefs.getFloat("guide_gain", 0f)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            enableEdgeToEdge()
        } else {
            window.statusBarColor = Color.rgb(13, 13, 13)
            applyLegacyNavigationColor()
        }
        web = WebView(this)
        val content = FrameLayout(this).apply {
            setBackgroundColor(Color.rgb(13, 13, 13))
            addView(web, FrameLayout.LayoutParams(-1, -1))
        }
        setContentView(content)
        ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
            val types = WindowInsetsCompat.Type.systemBars() or
                WindowInsetsCompat.Type.displayCutout() or WindowInsetsCompat.Type.ime()
            val safe = insets.getInsets(types)
            // 宿主避让顶栏、侧边和键盘。底部导航区交给网页，只让背景铺到屏幕底边。
            val nav = insets.getInsets(WindowInsetsCompat.Type.navigationBars()).bottom
            val bottom = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && safe.bottom == nav) nav else 0
            view.setPadding(safe.left, safe.top, safe.right, safe.bottom - bottom)
            if (navigationBottom != bottom) {
                navigationBottom = bottom
                emit("navigationBottom", bottom)
            }
            // 已由宿主和网页共同处理，清零后继续分发，避免 WebView 重复避让。
            WindowInsetsCompat.Builder(insets).setInsets(types, Insets.NONE).build()
        }
        ViewCompat.requestApplyInsets(content)
        WindowCompat.getInsetsController(window, web).apply {
            isAppearanceLightStatusBars = false
            isAppearanceLightNavigationBars = false
        }
        web.setBackgroundColor(Color.rgb(13, 13, 13))
        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = android.webkit.WebSettings.MIXED_CONTENT_NEVER_ALLOW
        }
        web.addJavascriptInterface(Bridge(), "MusicHost")
        web.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) =
                request.url.host != "appassets.androidplatform.net"

            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
                val uri = request.url
                if (uri.scheme != "https" || uri.host != "appassets.androidplatform.net") return emptyResponse()
                return try {
                    val path = uri.path.orEmpty().removePrefix("/")
                    if (path.contains("..")) return emptyResponse()
                    if (path.startsWith("recording-audio/")) {
                        val segments = uri.pathSegments
                        if (segments.size!=3 || request.method!="GET") return emptyResponse()
                        return recordingAudio(karaoke.audioFile(segments[1],segments[2]),request.requestHeaders.entries
                            .firstOrNull { it.key.equals("Range",ignoreCase=true) }?.value)
                    } else if (path.startsWith("navidrome-cover/")) {
                        val segments=uri.pathSegments
                        if (segments.size!=3 || request.method!="GET") return emptyResponse()
                        val cover=Navidrome.current(this@ComposeActivity)?.cover(segments[1],segments[2]) ?: return emptyResponse()
                        return WebResourceResponse(cover.first,null,ByteArrayInputStream(cover.second))
                    } else if (path.startsWith("recording-cover/")) {
                        val segments = uri.pathSegments
                        if (segments.size != 3) return emptyResponse()
                        return WebResourceResponse("image/jpeg", null, karaoke.coverFile(segments[1],segments[2]).inputStream())
                    }
                    if (path.startsWith("artist/")) {
                        val id = path.removePrefix("artist/").toLongOrNull() ?: return emptyResponse()
                        val artist = artists.allArtists().firstOrNull { it.artistID == id } ?: return emptyResponse()
                        val bitmap = Glide.with(applicationContext).asBitmap().load(artist).submit(600, 600).get()
                        val bytes = ByteArrayOutputStream().use { out -> bitmap.compress(android.graphics.Bitmap.CompressFormat.JPEG, 85, out); out.toByteArray() }
                        return WebResourceResponse("image/jpeg", null, ByteArrayInputStream(bytes))
                    }
                    if (path.startsWith("cover/")) {
                        val id = path.removePrefix("cover/").toLongOrNull() ?: return emptyResponse()
                        val song = songs.song(id) ?: return emptyResponse()
                        val embedded = runCatching {
                            val retriever = MediaMetadataRetriever()
                            try {
                                retriever.setDataSource(this@ComposeActivity, song.contentUri)
                                retriever.embeddedPicture
                            } finally { retriever.release() }
                        }.getOrNull()
                        embeddedCoverResponse(embedded)?.let { return it }
                        val tagged = runCatching {
                            contentResolver.openFileDescriptor(song.contentUri, "r")
                                ?.use(AudioTagFile::readFrontCover)?.data
                        }.getOrNull()
                        embeddedCoverResponse(tagged)?.let { return it }
                        val image = runCatching {
                            val bitmap = Glide.with(applicationContext).asBitmap().load(song).submit(600, 600).get()
                            ByteArrayOutputStream().use { out -> bitmap.compress(android.graphics.Bitmap.CompressFormat.JPEG, 85, out); out.toByteArray() }
                        }.getOrNull() ?: return emptyResponse()
                        WebResourceResponse("image/jpeg", null, ByteArrayInputStream(image))
                    } else {
                        val mime = when (path.substringAfterLast('.')) {
                            "html" -> "text/html"; "js" -> "application/javascript"; "css" -> "text/css"
                            "svg" -> "image/svg+xml"; "jpg" -> "image/jpeg"; "png" -> "image/png"; "json" -> "application/json"; "otf" -> "font/otf"; "woff2" -> "font/woff2"; else -> "application/octet-stream"
                        }
                        WebResourceResponse(mime, "UTF-8", assets.open(path)).apply {
                            responseHeaders = mapOf("Content-Security-Policy" to "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; frame-src 'none'; object-src 'none'", "Cache-Control" to "no-cache")
                        }
                    }
                } catch (_: Exception) { emptyResponse() }
            }
            override fun onPageFinished(view: WebView, url: String) {
                ready = url == "$origin/app/index.html"
                if (ready) emit("navigationBottom", navigationBottom)
            }
        }
        web.loadUrl("$origin/app/index.html")
        lifecycleScope.launch { MessageNotifier.messages.collect { emit("notice", it) } }
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() { web.evaluateJavascript("window.NativeMusic?.back()", null) }
        })
        lifecycleScope.launch {
            while (isActive) {
                if (ready && isForeground) emit("state", state())
                delay(if (karaoke.isLive() || karaoke.isRecording()) 150L else 500L)
            }
        }
    }

    override fun onPermissionChanged(has: Boolean) {
        super.onPermissionChanged(has)
        if (has && ::web.isInitialized) lifecycleScope.launch { refresh() }
    }

    override fun onResume() {
        super.onResume()
        val uri = intent?.data
        if (uri != null && uri.scheme in setOf("content", "file")) {
            intent = Intent()
            lifecycleScope.launch { runCatching { playFromUri(uri) } }
        }
    }

    override fun onMediaStoreChanged() {
        super.onMediaStoreChanged()
        if (hasPermission && ::web.isInitialized) lifecycleScope.launch {
            if (hasPermission) refresh()
        }
    }

    override fun onStop() { livePermissionSong=null; karaoke.stopLive(); takePreview.stop(); super.onStop() }
    override fun onDestroy() { ready = false; web.removeJavascriptInterface("MusicHost"); web.destroy(); super.onDestroy() }
    private fun emptyResponse() = WebResourceResponse("text/plain", "UTF-8", ByteArrayInputStream(byteArrayOf()))

    private fun embeddedCoverResponse(image: ByteArray?): WebResourceResponse? {
        if (image == null || image.isEmpty()) return null
        // APIC 里声明的图片类型可能与实际数据不同。
        val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(image, 0, image.size, options)
        return options.outMimeType?.let { WebResourceResponse(it, null, ByteArrayInputStream(image)) }
    }

    private fun recordingAudio(file: File, range: String?): WebResourceResponse {
        val total=file.length()
        val match=range?.let { Regex("bytes=(\\d+)-(\\d*)").matchEntire(it) }
        val start=match?.groupValues?.get(1)?.toLongOrNull() ?: 0L
        val end=match?.groupValues?.get(2)?.toLongOrNull()?.coerceAtMost(total-1) ?: (total-1)
        val headers=mutableMapOf("Accept-Ranges" to "bytes","Cache-Control" to "no-store")
        if ((range!=null && match==null) || start !in 0..end) {
            headers["Content-Range"]="bytes */$total"
            return WebResourceResponse("audio/wav",null,416,"Range Not Satisfiable",headers,ByteArrayInputStream(byteArrayOf()))
        }
        if (range!=null) headers["Content-Range"]="bytes $start-$end/$total"
        val input=object : java.io.InputStream() {
            // WebView validates Range against the full stream and skips to its start.
            private val wav=java.io.RandomAccessFile(file,"r")
            private fun remaining()=(end+1-wav.filePointer).coerceAtLeast(0)
            override fun read():Int {
                return if (remaining()==0L) -1 else wav.read()
            }
            override fun read(buffer:ByteArray, offset:Int, size:Int):Int {
                if (size==0) return 0
                val left=remaining()
                return if (left==0L) -1 else wav.read(buffer,offset,minOf(size.toLong(),left).toInt())
            }
            override fun skip(count:Long):Long {
                val amount=count.coerceIn(0,remaining())
                if (amount>0) wav.seek(wav.filePointer+amount)
                return amount
            }
            override fun available():Int {
                val bytes=if (wav.filePointer==0L) total else remaining()
                return minOf(bytes,Int.MAX_VALUE.toLong()).toInt()
            }
            override fun close() = wav.close()
        }
        return WebResourceResponse("audio/wav",null,if (range==null) 200 else 206,
            if (range==null) "OK" else "Partial Content",headers,input)
    }
    private fun emit(event: String, data: Any) {
        lifecycleScope.launch(Dispatchers.Main.immediate) {
            if ((ready || event == "reply") && !isDestroyed) {
                val payload = if (data is String) JSONObject.quote(data) else JSONObject.wrap(data)
                web.evaluateJavascript("window.NativeMusic?.receive(${JSONObject.quote(event)},$payload)", null)
            }
        }
    }
    private fun navidrome():Navidrome.Session =
        Navidrome.current(this) ?: error("请先连接 Navidrome")

    private fun command(code: Int, extra: (Intent) -> Unit = {}) {
        check(MusicServiceRemote.service != null) { "播放服务尚未就绪，请稍后重试" }
        val intent = Intent(MusicService.ACTION_CMD).putExtra(MusicService.EXTRA_COMMAND, code)
        extra(intent); Util.sendLocalBroadcast(intent)
    }
    private fun songJson(song: Song): JSONObject = JSONObject().apply {
        put("id", song.id.toString()); put("title", song.title); put("artist", song.artist)
        put("album", song.album); put("genre", song.genre); put("duration", song.duration / 1000.0)
        val safePath = if (song.isRemote()) Uri.parse(song.data).buildUpon().encodedAuthority(Uri.parse(song.data).host.orEmpty()).build().toString() else song.data
        put("folder", if (song.isLocal()) File(song.data).parent.orEmpty() else "远程音乐"); put("path", safePath)
        put("accompaniment", separation.result(song));(generatedSources[song.id]?:separation.originalId(song))?.let{put("sourceSongId",it.toString())};karaokeTracks[song.id]?.let{put("karaokeTrack",it)};recordingSources[song.id]?.let{put("recordingId",it)}
        val cover=when {
            song.isLocal() -> "$origin/cover/${song.id}"
            song.contentUri.scheme==Navidrome.scheme && Navidrome.isConnectedTo(song.contentUri) -> song.contentUri.getQueryParameter("cover")
                ?.takeIf { it.isNotBlank() }?.let { "$origin/navidrome-cover/${song.contentUri.host}/${Uri.encode(it)}" }.orEmpty()
            else -> ""
        }
        if (song.contentUri.scheme == Navidrome.scheme) {
            put("navidrome", true)
            put("navidromeId", song.contentUri.lastPathSegment)
        }
        put("modified", song.dateModified); put("cover",cover)
        put("artistCover", if (song.isLocal()) "$origin/artist/${song.artistId}" else "")
    }
    private fun completedWorkFor(song: Song): CompletedPlayback? {
        completedPlayback?.let { if (it.uri == song.data) return it }
        val uri = song.contentUri
        if (uri.scheme != "file") return null
        val file = uri.path?.let(::File) ?: return null
        val folder = file.parentFile ?: return null
        if (!workFileName.matches(file.name) || !recordingDirectoryName.matches(folder.name) ||
            folder.parentFile != File(noBackupFilesDir, "karaoke/recordings")
        ) return null

        // Activity 重建后，播放服务可能还在播放上一首作品。
        val loading = CompletedPlayback(song.data, folder.name)
        completedPlayback = loading
        lifecycleScope.launch {
            val metadata = withContext(Dispatchers.IO) {
                runCatching { karaoke.playbackInfo(loading.recordingId).optJSONObject("work") }.getOrNull()
            }
            if (completedPlayback === loading) completedPlayback = loading.copy(work = metadata)
        }
        return loading
    }

    private fun state(): JSONObject {
        val state = MusicStateSource.currentPlaybackUiState
        val progress = MusicStateSource.currentProgressState
        karaoke.stopLiveOnSongChange(state.song.id.toString())
        if(state.isPlaying) takePreview.stop()
        restoreKaraokeTrack(state.song)
        karaokeVocalFiles[state.song.id]?.let { vocals ->
            if (analyzedSongId != state.song.id) {
                analyzedSongId=state.song.id
                generatedLyricFile = null
                karaoke.prepareReference(vocals)
                generatedSources[state.song.id]?.let { id ->
                    lifecycleScope.launch { runCatching { separation.enqueueExistingLyrics(resolve(id.toString())) } }
                }
            }
            val cache = File(vocals.parentFile, KaraokeLyrics.CACHE)
            if (generatedLyricFile != cache && cache.isFile) {
                generatedLyricFile = cache
                lyrics.updateLyrics(state.song, preserve = true)
            }
        }
        val completed = completedWorkFor(state.song)
        val workCues = completed?.work?.optJSONArray("lyricCues")
        return JSONObject().apply {
            val song = songJson(state.song)
            if (completed != null) song.put("recordingId", completed.recordingId)
            put("song", song); put("playing", state.isPlaying)
            put("position", progress.position / 1000.0); put("duration", progress.duration / 1000.0)
            put("mode", state.playMode); put("favorite", state.isFavorite); put("speed", state.speed)
            put("separation",separation.snapshot());put("karaoke",karaoke.snapshot(progress.position/1000.0))
            put("karaokeLive",karaoke.liveSnapshot(progress.position/1000.0))
            put("karaokeGuideGain", karaokeGuideGain)
            put("karaokePreview",takePreview.snapshot())
            put("sleepRemaining", SleepTimer.getMillisUntilFinish())
            if (completed == null) {
                put("lyricOffset", lyrics.offset / 1000.0)
                put("lyric", lyricJson(lyrics.lyrics.orEmpty()))
            } else {
                put("lyricOffset", 0)
                put("lyric", workCues ?: JSONArray())
                if (workCues == null || workCues.length() == 0) {
                    put("lyricPlain", completed.work?.optString("lyrics").orEmpty())
                }
            }
        }
    }
    private fun lyricJson(lines: List<LyricLine>) = JSONArray(lines.map { cue ->
        JSONObject().put("time", cue.time / 1000.0).put("text", cue.content).put("translation", cue.translation).apply {
            if (cue is PerWordLyricLine) put("words", JSONArray(cue.words.map { word ->
                JSONObject().put("time", word.time / 1000.0).put("text", word.content)
            }))
        }
    })
    private fun restoreKaraokeTrack(track:Song) {
        if (track.id==restoringKaraokeId || track.id in karaokeTracks || !track.data.endsWith("/accompaniment.wav")) return
        restoringKaraokeId=track.id
        lifecycleScope.launch {
            runCatching {
                val sourceId=withContext(Dispatchers.IO) { separation.originalId(track) } ?: return@launch
                val original=resolve(sourceId.toString())
                val vocals=withContext(Dispatchers.IO) { separation.vocals(original) }
                if (track.id!=MusicStateSource.currentPlaybackUiState.song.id || track.id in karaokeTracks) return@launch
                generatedSources[track.id]=sourceId
                karaokeTracks[track.id]="accompaniment"
                karaokeVocalFiles=karaokeVocalFiles+(track.id to vocals)
                MusicServiceRemote.service?.playback?.apply {
                    setKaraokeBackingGain(karaokeBackingGain)
                    setKaraokeGuideFiles(karaokeVocalFiles.mapKeys { it.key.toString() },karaokeGuideGain)
                }
            }
        }
    }
    private suspend fun refresh(notify: Boolean = true, cloudIds: JSONArray? = null): JSONObject {
        check(hasPermission) { "请先允许读取手机音乐" }
        val data = withContext(Dispatchers.IO) {
            knownSongs = songs.allSongs().filter { it.id.toString() !in prefs.deleteIds && prefs.blacklist.none { path -> it.data == path || it.data.startsWith(path.trimEnd('/') + "/") } }
            JSONObject().put("songs", JSONArray(knownSongs.map(::songJson)))
                .put("playlists", JSONArray(lists.allPlayLists().first().map { JSONObject().put("id", it.id.toString()).put("name", it.name).put("songs", JSONArray(it.audioIds.map(Long::toString))) }))
                .put("history", JSONArray(history.allHistories().first().map { JSONObject().put("id", it.audio_id.toString()).put("count", it.play_count).put("at", it.last_play) }))
        }
        val links = JSONObject(prefs.sp.getString("linked_audio", "{}") ?: "{}")
        links.keys().forEach { uri ->
            val song = Song.Remote(links.getString(uri), uri, "", "")
            remoteSongs[song.id.toString()] = song
            data.getJSONArray("songs").put(songJson(song))
        }
        // 主动请求直接由 reply 交付。页面尚未触发 onPageFinished 时，普通事件会被过滤。
        if (cloudIds != null) {
            val page = List(minOf(cloudIds.length(), 80)) { cloudIds.getString(it) }
                .mapNotNull { remoteSongs[it] }.filter { it.contentUri.scheme == Navidrome.scheme && Navidrome.isConnectedTo(it.contentUri) }
            data.put("cloudSongs", withContext(Dispatchers.IO) {
                JSONArray(page.map { JSONObject().put("id", it.id.toString()).put("accompaniment", separation.result(it)) })
            })
        }
        if (notify) emit("library", data)
        return data
    }
    private suspend fun playKaraoke(original:Song,kind:String,position:Long,order:List<Song> = listOf(original),autoplay:Boolean = true){
        require(kind in setOf("original","accompaniment")){"音轨类型无效"}
        val service=MusicServiceRemote.service?:error("播放服务尚未就绪")
        val guideFiles = mutableMapOf<String, File>()
        val items=order.map { item ->
            val song=if(kind=="original")item else {
                val file=withContext(Dispatchers.IO){separation.accompaniment(item)}
                Song.Remote(item.title,item.album,item.artist,item.duration,Uri.fromFile(file).toString(),file.length(),item.year,item.genre,item.track,item.dateModified,"","")
            }
            generatedSources[song.id]=item.id;karaokeTracks[song.id]=kind
            if(song.isRemote())remoteSongs[song.id.toString()]=song
            if (kind=="accompaniment") {
                val vocals = withContext(Dispatchers.IO) { separation.vocals(item) }
                guideFiles[song.id.toString()] = vocals
            }
            song
        }
        karaokeVocalFiles=guideFiles.mapKeys{it.key.toLong()}
        analyzedSongId=null
        service.playback.setKaraokeBackingGain(karaokeBackingGain)
        service.playback.setKaraokeGuideFiles(guideFiles, karaokeGuideGain)
        if (autoplay) {
            service.setPlayQueue(items,Intent().putExtra(MusicService.EXTRA_COMMAND,Command.PLAY_AT).putExtra(MusicService.EXTRA_POSITION,order.indexOfFirst{it.id==original.id}.coerceAtLeast(0)))
            if(position>0)service.playback.seek(position)
        } else {
            service.setPlayQueue(items)
        }
    }
    private fun startLiveFeedback(songId:Long,monitorOnly:Boolean=false) {
        check(MusicStateSource.currentPlaybackUiState.song.id==songId && generatedSources.containsKey(songId)){"请先开始演唱"}
        val playback=MusicServiceRemote.service?.playback?:error("播放服务尚未就绪")
        // 自动跟唱请求可能晚于用户的暂停操作或系统权限弹窗返回，不能反过来启动播放。
        if (!monitorOnly && !playback.isPlaying) return
        karaoke.startLive(songId.toString(), position={
            withContext(Dispatchers.Main.immediate){
                if(playback.currentSong?.id==songId && playback.isPlaying)
                    playback.position/1000.0 else -1.0
            }
        }, onError={emit("notice",it)})
        takePreview.stop()
    }

    private suspend fun startRecording(original:Song){
        livePermissionSong=null
        karaoke.stopLive()?.join()
        check(!karaoke.isRecording()){"已有录音任务"}
        val playback=MusicServiceRemote.service?.playback ?: error("播放服务尚未就绪")
        val current=playback.currentSong ?: error("尚未选择录音曲目")
        val file=withContext(Dispatchers.IO){separation.accompaniment(original)}
        check(playback.currentSong?.id==current.id){"录音曲目已切换，请重试"}
        playback.pause()
        val position=playback.position
        val lyricSnapshot=lyrics.lyrics.orEmpty()
        val lyricOffset=lyrics.offset
        if(karaokeTracks[current.id]!="accompaniment") {
            playKaraoke(original,"accompaniment",position,autoplay=false)
        }
        val recordingTrack=playback.currentSong ?: error("录音伴奏不可用")
        check(karaokeTracks[recordingTrack.id]=="accompaniment"){"录音伴奏不可用"}
        val lyricTimes=lyricSnapshot.map{(it.time-lyricOffset)/1000.0}
        val source=JSONObject().put("artist",original.artist).put("album",original.album).put("genre",original.genre)
            .put("sourceLyrics",lyricJson(lyricSnapshot)).put("sourceLyricOffset",-lyricOffset/1000.0)
        if(original.isLocal()) source.put("sourceCover","$origin/cover/${original.id}")
        val speed=playback.speed.toDouble()
        val id=karaoke.reserve(original.id.toString(),original.title,file,position/1000.0,lyricTimes,source,speed)
        val request=Intent(this,remix.myplayer.karaoke.RecordingService::class.java)
            .putExtra("id",id).putExtra("position",position).putExtra("trackId",recordingTrack.id)
        try{androidx.core.content.ContextCompat.startForegroundService(this,request)}catch(e:Throwable){karaoke.failStart(e.message?:"录音服务启动失败");throw e}
    }
    private suspend fun lyricOriginal():Song {
        val song=MusicStateSource.currentPlaybackUiState.song
        val source=generatedSources[song.id]?:separation.originalId(song)
        return if(source!=null)resolve(source.toString())else song
    }
    private suspend fun resolve(id: String): Song {
        val key = id.toLong()
        val current = MusicStateSource.currentPlaybackUiState.song
        val song = remoteSongs[id] ?: current.takeIf { it.id == key && it.contentUri.scheme == Navidrome.scheme }
            ?: withContext(Dispatchers.IO) {
                if (key < 0) separation.restoreCloudSong(key) else songs.song(key)
            } ?: error("歌曲已不存在，请刷新曲库")
        if (song.contentUri.scheme == Navidrome.scheme) {
            check(navidrome().owns(song.contentUri)) { "请连接这首歌曲所属的 Navidrome 账号" }
        }
        return song
    }

    inner class Bridge {
        @JavascriptInterface fun request(raw: String) {
            if (raw.length > 2_000_000) return
            lifecycleScope.launch {
                var id = ""
                try {
                    val request = JSONObject(raw); id = request.getString("id")
                    val args = request.optJSONObject("args") ?: JSONObject()
                    val action=request.getString("action")
                    if(karaoke.isRecording()&&action in setOf("play","next","previous","seek","toggle","pause","speed","karaokeTrack","recordPlay","separationPlay","navidromePlay"))error("请先停止并保存录音")
                    if(action in setOf("play","next","previous","seek","toggle","pause","karaokeRestart","karaokeTrack","recordStart","recordPlay","separationPlay","navidromePlay","background"))takePreview.stop()
                    val result: Any = when (action) {
                        "separationStatus" -> {
                            if(args.optBoolean("resumeWaiting"))separation.resumeWaiting()
                            separation.snapshot()
                        }
                        "separationCancelWaiting" -> {
                            separation.cancelWaiting(args.getString("id"))
                            separation.resumeWaiting()
                            separation.snapshot()
                        }
                        "separationStart" -> {
                            val song=resolve(args.getString("id"))
                            if(args.optBoolean("lyricsOnly"))separation.enqueueExistingLyrics(song,retry=true)
                            else separation.enqueue(song,regenerate=args.optBoolean("regenerate"))
                            true
                        }
                        "separationCancel" -> separation.cancelActive(args.getString("id"),args.optBoolean("lyricsOnly"))
                        "recordCancel" -> karaoke.cancelCorrection(args.getString("id"))
                        "separationPause" -> {
                            if(args.optBoolean("lyricsOnly"))separation.pauseExistingLyrics() else separation.pause()
                            true
                        }
                        "separationPlay" -> {
                            val original=resolve(args.getString("id"))
                            val ids=args.optJSONArray("queue")
                            val order=if(ids==null)listOf(original) else (0 until ids.length()).map{resolve(ids.getString(it))}
                            playKaraoke(original,"accompaniment",0,order.ifEmpty{listOf(original)});true
                        }
                        "karaokeTrack" -> {val current=MusicStateSource.currentPlaybackUiState.song;val wasPlaying=MusicStateSource.currentPlaybackUiState.isPlaying;val id=generatedSources[current.id]?:separation.originalId(current)?:current.id;playKaraoke(resolve(id.toString()),args.getString("track"),MusicStateSource.currentProgressState.position);if(!wasPlaying)MusicServiceRemote.service?.playback?.pause();true}
                        "karaokeBacking" -> {
                            val gain=args.getDouble("gain")
                            require(gain in 0.0..1.0) { "伴奏音量无效" }
                            karaokeBackingGain=gain.toFloat()
                            MusicServiceRemote.service?.playback?.setKaraokeBackingGain(karaokeBackingGain)
                            true
                        }
                        "karaokeGuide" -> {
                            val gain=args.getDouble("gain")
                            require(gain in 0.0..1.0){"音量无效"}
                            check(karaokeTracks[MusicStateSource.currentPlaybackUiState.song.id]=="accompaniment"){"请先开始演唱"}
                            val playback=MusicServiceRemote.service?.playback?:error("播放服务尚未就绪")
                            karaokeGuideGain=gain.toFloat()
                            playback.setKaraokeGuideGain(karaokeGuideGain)
                            karaokeAudioPrefs.edit().putFloat("guide_gain",karaokeGuideGain).apply()
                            true
                        }
                        "karaokeRestart" -> {
                            check(!karaoke.isRecording()){"请先停止并保存录音"}
                            check(karaokeTracks[MusicStateSource.currentPlaybackUiState.song.id]=="accompaniment"){"请先开始演唱"}
                            val playback=MusicServiceRemote.service?.playback?:error("播放服务尚未就绪")
                            karaoke.clearTakeFeedback()
                            playback.seek(0)
                            playback.start()
                            true
                        }
                        "recordStart" -> {val current=MusicStateSource.currentPlaybackUiState.song;val id=generatedSources[current.id]?:separation.originalId(current)?:current.id;val original=resolve(id.toString());if(androidx.core.content.ContextCompat.checkSelfPermission(this@ComposeActivity,android.Manifest.permission.RECORD_AUDIO)!=android.content.pm.PackageManager.PERMISSION_GRANTED){recordingPermissionSong=original.id.toString();microphonePermission.launch(android.Manifest.permission.RECORD_AUDIO);JSONObject().put("pending",true)}else{startRecording(original);true}}
                        "recordStop" -> {
                            if(karaoke.isRecording()) {
                                karaoke.stop()
                                MusicServiceRemote.service?.playback?.pause()
                            }
                            true
                        }
                        "karaokeLiveStart" -> {
                            val songId=MusicStateSource.currentPlaybackUiState.song.id
                            val monitorOnly=args.optBoolean("monitorOnly")
                            check(generatedSources.containsKey(songId) && !karaoke.isRecording()){"请先开始演唱并结束录音"}
                            if(androidx.core.content.ContextCompat.checkSelfPermission(this@ComposeActivity,android.Manifest.permission.RECORD_AUDIO)!=android.content.pm.PackageManager.PERMISSION_GRANTED){
                                livePermissionSong=songId
                                permissionForMonitor=monitorOnly
                                livePermission.launch(android.Manifest.permission.RECORD_AUDIO)
                            } else {
                                startLiveFeedback(songId,monitorOnly)
                                emit("state",state())
                            }
                            true
                        }
                        "karaokeLiveStop" -> {
                            livePermissionSong=null
                            karaoke.stopLive()?.join()
                            emit("state",state())
                            true
                        }
                        "karaokeAnalysis" -> withContext(Dispatchers.IO) { karaoke.analysisFor(args.getLong("revision")) }
                        "karaokeMicrophones" -> karaoke.microphones()
                        "karaokeSelectMicrophone" -> {
                            check(!karaoke.isRecording()){"请先结束录音"}
                            val previous = MusicStateSource.currentPlaybackUiState.song.id
                                .takeIf { karaoke.isLive() }
                            karaoke.stopLive()?.join()
                            try {
                                karaoke.selectMicrophone(args.getInt("id"))
                            } finally {
                                val playback = MusicServiceRemote.service?.playback
                                if (previous != null && isForeground && playback?.currentSong?.id == previous &&
                                    (playback.isPlaying || karaoke.monitorSettings().enabled) && !karaoke.isRecording()
                                ) {
                                    runCatching { startLiveFeedback(previous,monitorOnly=true) }
                                        .onFailure { emit("notice", it.message ?: "无法恢复实时跟唱") }
                                }
                                emit("state", state())
                            }
                        }
                        "karaokeMonitor" -> {
                            karaoke.setMonitor(
                                args.getString("preset"), args.getDouble("reverb"), args.getBoolean("enabled"),
                                args.optBoolean("denoise"), args.optDouble("volume", karaoke.monitorSettings().volume)
                            )
                            takePreview.configure(karaoke.monitorSettings())
                            true
                        }
                        "karaokePreview" -> {
                            check(!karaoke.isRecording()){"请先停止并保存录音"}
                            val track=MusicStateSource.currentPlaybackUiState.song
                            val id=generatedSources[track.id]?:separation.originalId(track)?:error("请先开始演唱")
                            val source=withContext(Dispatchers.IO) { karaoke.previewSource(args.getString("id"),id) }
                            check(isForeground && track.id==MusicStateSource.currentPlaybackUiState.song.id){"演唱歌曲已经切换"}
                            MusicServiceRemote.service?.playback?.pause()
                            takePreview.play(source,args.getString("mode"),karaoke.monitorSettings())
                            takePreview.snapshot()
                        }
                        "karaokePreviewStop" -> {takePreview.stop();true}
                        "recordings" -> withContext(Dispatchers.IO){karaoke.list()}
                        "importCorrectionPack" -> importCorrectionPack()
                        "recordPickCover" -> chooseRecordingCover(args.getString("id"))
                        "recordWork" -> {
                            val id = args.getString("id")
                            withContext(Dispatchers.IO) { karaoke.saveWork(id, args.getJSONObject("work")) }
                            if (completedPlayback?.recordingId == id) completedPlayback = null
                            true
                        }
                        "recordCorrect" -> withContext(Dispatchers.IO) {
                            val recordingId = args.getString("id")
                            karaoke.correct(recordingId) { processed, total ->
                                emit("recordCorrectionProgress", JSONObject()
                                    .put("id",recordingId).put("processed",processed).put("total",total))
                            }
                        }
                        "recordPublish" -> withContext(Dispatchers.IO) {
                            val tags=android.util.Base64.decode(args.getString("tags"),android.util.Base64.NO_WRAP)
                            require(tags.size in 12..1_000_000 && String(tags,0,4,Charsets.US_ASCII)=="LIST") { "作品标签无效" }
                            karaoke.publish(args.getString("id"),args.getString("kind"),args.getString("name"),
                                args.getJSONObject("work"),args.getBoolean("includeBacking"),tags)
                        }
                        "recordSetCover" -> withContext(Dispatchers.IO){karaoke.setCover(args.getString("id"),args.getString("cover"))}
                        "recordDelete" -> {withContext(Dispatchers.IO){karaoke.remove(args.getString("id"))};true}
                        "recordMix" -> {karaoke.mix(args.getString("id"),args.optDouble("voiceGain",.7),args.optDouble("musicGain",.7),args.optLong("offsetMs",0));true}
                        "recordPlay" -> {
                            val id=args.getString("id")
                            val kind=args.getString("kind")
                            val (file,meta)=withContext(Dispatchers.IO){karaoke.file(id,kind) to karaoke.playbackInfo(id)}
                            val work=meta.optJSONObject("work")
                            val song=Song.Remote(
                                work?.optString("title")?.ifBlank { null } ?: meta.optString("title","K歌录音"),
                                work?.optString("album").orEmpty(),work?.optString("artist").orEmpty(),
                                (meta.optDouble("duration",0.0)*1000).toLong(),Uri.fromFile(file).toString(),file.length(),
                                "",work?.optString("genre").orEmpty(),null,0,"","")
                            recordingSources[song.id]=id
                            if (kind == "work") completedPlayback = CompletedPlayback(song.data, id, work)
                            remoteSongs[song.id.toString()]=song
                            MusicServiceRemote.service?.setPlayQueue(listOf(song),Intent().putExtra(MusicService.EXTRA_COMMAND,Command.PLAY_AT).putExtra(MusicService.EXTRA_POSITION,0))?:error("播放服务尚未就绪")
                            true
                        }
                        "recordShare" -> {
                            val id=args.getString("id")
                            val copy=withContext(Dispatchers.IO) {
                                val file=karaoke.file(id,"work")
                                val dir=File(cacheDir,"shared-recordings/$id").apply { mkdirs() }
                                val target=File(dir,karaoke.workName(id))
                                val part=File.createTempFile("work-",".part",dir)
                                try {
                                    file.copyTo(part,overwrite=true)
                                    check(part.renameTo(target)) { "作品复制失败" }
                                    target
                                } finally { part.delete() }
                            }
                            val uri=androidx.core.content.FileProvider.getUriForFile(this@ComposeActivity,"$packageName.fileprovider",copy)
                            val share=Intent(Intent.ACTION_SEND).setType(remix.myplayer.karaoke.NativeWorkAudio.mime(copy.name)).putExtra(Intent.EXTRA_STREAM,uri)
                                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                            startActivity(Intent.createChooser(share,null))
                            true
                        }
                        "recordExport" -> {
                            check(exportingAudio==null){"请先完成上一次保存"}
                            val id=args.getString("id")
                            val kind=args.getString("kind")
                            val edit=args.optJSONObject("vocalEdit")?.let { settings ->
                                require(kind=="voice" || kind=="tuned")
                                val trim=settings.optJSONObject("trim")?.let {
                                    val start=it.getDouble("start")
                                    val end=it.getDouble("end")
                                    require(start>=0 && start<end && end.isFinite()) { "录音选段无效" }
                                    remix.myplayer.karaoke.RecordingWorkAudio.Trim(start,end)
                                }
                                val gain=settings.getDouble("gain")
                                require(gain in 0.0..2.0) { "人声音量无效" }
                                VocalEdit(trim,settings.optBoolean("denoise"),gain)
                            }
                            val (file,name)=withContext(Dispatchers.IO){
                                val name=if(edit!=null) "K歌录音-${id.take(8)}-修改后的清唱.wav" else when(kind) {
                                    "work" -> karaoke.workName(id)
                                    "backing" -> "K歌录音-${id.take(8)}-伴奏.wav"
                                    else -> "K歌录音-${id.take(8)}-$kind.wav"
                                }
                                karaoke.audioFile(id,kind) to name
                            }
                            saveAudioFile(file,name,edit=edit)
                            true
                        }
                        "separationExport" -> {check(exportingAudio==null){"请先完成上一次保存"};val song=resolve(args.getString("id"));val kind=args.getString("kind");require(kind in setOf("vocals","accompaniment"));val file=withContext(Dispatchers.IO){if(kind=="vocals")separation.vocals(song)else separation.accompaniment(song)};saveAudioFile(file,song.title.take(100)+if(kind=="vocals")"-人声.wav"else"-伴奏.wav");true}
                        "library" -> refresh(notify = false, cloudIds = args.optJSONArray("cloudIds"))
                        "importAudio" -> { audioImportMode = args.optString("mode", "copy"); require(audioImportMode in setOf("copy", "move", "link")); pickAudio.launch(arrayOf("audio/*")); JSONObject().put("pending", true) }
                        "importText" -> { check(documentRequestId == null) { "已有文件选择窗口" }; documentRequestId = id; pickText.launch(arrayOf("text/*", "application/octet-stream", "audio/x-mpegurl")); return@launch }
                        "exportText" -> { check(!exporting) { "已有导出窗口" }; val text=args.getString("text"); require(text.toByteArray(Charsets.UTF_8).size <= 2_000_000); exportContent = text; exporting=true; saveText.launch(args.getString("name")); JSONObject().put("pending", true) }
                        "state" -> state()
                        "play" -> {
                            karaokeTracks.clear()
                            val selected = args.getString("id")
                            val ids = args.optJSONArray("queue") ?: JSONArray().put(selected)
                            val queue = (0 until ids.length()).map { resolve(ids.getString(it)) }
                            val at = queue.indexOfFirst { it.id.toString() == selected }.coerceAtLeast(0)
                            val service = MusicServiceRemote.service ?: error("播放服务尚未就绪")
                            service.setPlayQueue(queue, Intent().putExtra(MusicService.EXTRA_COMMAND, Command.PLAY_AT).putExtra(MusicService.EXTRA_POSITION, at))
                            true
                        }
                        "toggle" -> { command(Command.PLAY_PAUSE); true }
                        "pause" -> { command(Command.PAUSE); true }
                        "stopPlayback" -> {
                            karaoke.stop()
                            MusicServiceRemote.service?.let { service ->
                                service.playback.pause()
                                service.removeFromQueue(service.playback.getPlaylist().map { it.id })
                            }
                            true
                        }
                        "background" -> { moveTaskToBack(true); true }
                        "exit" -> { command(Command.CLOSE_NOTIFY); moveTaskToBack(true); true }
                        "next" -> { command(Command.SKIP_TO_NEXT); true }
                        "previous" -> { command(Command.SKIP_TO_PREVIOUS); true }
                        "seek" -> { val seconds = args.getDouble("seconds"); require(seconds.isFinite() && seconds >= 0); command(Command.SEEK_TO) { it.putExtra(MusicService.EXTRA_PROGRESS, (seconds * 1000).toLong()) }; true }
                        "mode" -> { command(Command.CHANGE_MODEL); true }
                        "favorite" -> {
                            val songId = args.getString("id").toLong()
                            if (songId == MusicStateSource.currentPlaybackUiState.song.id) command(Command.LOVE)
                            else withContext(Dispatchers.IO) { lists.toggleFavorite(songId) }
                            refresh()
                        }
                        "queue" -> JSONArray((MusicServiceRemote.service?.playback?.getPlaylist() ?: emptyList()).map(::songJson))
                        "enqueue" -> { val song = resolve(args.getString("id")); if (args.optBoolean("next")) command(Command.ADD_TO_NEXT_SONG) { it.putExtra(MusicService.EXTRA_SONG, song) } else MusicServiceRemote.insertToQueue(listOf(song)); true }
                        "shareSong" -> {
                            val song = resolve(args.getString("id"))
                            require(song.id > 0) { "仅支持分享本地歌曲" }
                            startActivity(Intent.createChooser(Util.createShareSongFileIntent(song, this@ComposeActivity), null))
                            true
                        }
                        "ringtone" -> {
                            val song = resolve(args.getString("id"))
                            require(song.id > 0) { "仅支持将本地歌曲设为铃声" }
                            MusicUtil.setRing(this@ComposeActivity, song.id)
                        }
                        "queueRemove" -> { MusicServiceRemote.removeFromQueue(listOf(args.getString("id").toLong())); true }
                        "playlistCreate" -> { val name = args.getString("name").trim(); require(name.isNotEmpty() && name.length <= 100); check(!lists.checkPlayListExist(name)) { "已存在同名歌单" }; val songs = args.optJSONArray("songs"); val audioIds = if (songs == null) emptyList() else List(songs.length()) { songs.getString(it).toLong() }; lists.insertPlayList(name, audioIds); refresh() }
                        "playlistSave" -> { val list = lists.observePlayList(args.getString("id").toLong()).first() ?: error("歌单不存在"); val ids = args.getJSONArray("songs"); val audioIds = ArrayList((0 until ids.length()).map { ids.getString(it).toLong() }); lists.updatePlayList(list.copy(name = args.optString("name", list.name), audioIds = audioIds)); refresh() }
                        "playlistDelete" -> { val key = args.getString("id").toLong(); require(key != 1L) { "我的最爱不能删除" }; lists.deletePlayList(key); refresh() }
                        "clearHistory" -> { history.clear(); refresh() }
                        "sleep" -> { val minutes = args.getInt("minutes"); require(minutes in 0..1440); if (SleepTimer.isTicking()) SleepTimer.toggleTimer(1); if (minutes > 0) SleepTimer.toggleTimer(minutes * 60_000L); true }
                        "speed" -> { val speed = args.getDouble("value"); require(speed in 0.25..3.0); prefs.speed = speed.toString(); true }
                        "settings" -> JSONObject(prefs.sp.all.filterKeys { it !in setOf("last_song", "library") })
                        "settingSave" -> {
                            val key = args.getString("key"); val old = prefs.sp.all[key] ?: error("未知设置")
                            require(!key.contains("color") && !key.contains("theme")) { "保留现有黑绿主题" }
                            val edit = prefs.sp.edit()
                            when (old) { is Boolean -> edit.putBoolean(key, args.getBoolean("value")); is Int -> edit.putInt(key, args.getInt("value")); is Float -> edit.putFloat(key, args.getDouble("value").toFloat()); is String -> edit.putString(key, args.getString("value")); else -> error("不支持此设置类型") }
                            edit.apply(); true
                        }
                        "volume" -> { val value = args.getDouble("value"); require(value in 0.0..1.0); MusicServiceRemote.service?.playback?.setVolume(value.toFloat()); true }
                        "eq" -> { EQHelper.init(this@ComposeActivity, MusicServiceRemote.getAudioSessionId() ?: 0, true); JSONObject().put("bands", EQHelper.bandNumber.toInt()).put("min", EQHelper.minLevel.toInt()).put("max", EQHelper.maxLevel.toInt()).put("enabled", EQHelper.enable).put("values", JSONArray((0 until EQHelper.bandNumber.toInt()).map { JSONObject().put("hz", EQHelper.getCenterFreq(it)).put("level", EQHelper.getBandLevel(it).toInt()) })) }
                        "eqSave" -> { EQHelper.updateEnable(args.getBoolean("enabled")); if (args.has("band")) EQHelper.setBandLevel(args.getInt("band"), args.getInt("level")); true }
                        "eqSystem" -> { EQHelper.startEqualizer(this@ComposeActivity) { }; true }
                        "desktopLyrics" -> { lyrics.setDesktopLyricEnabled(args.getBoolean("enabled"), this@ComposeActivity); true }
                        "tagRead" -> {
                            val song = resolve(args.getString("id"))
                            val embedded = withContext(Dispatchers.IO) {
                                runCatching { EmbeddedProvider.extractLyric(song) }.getOrNull()
                            }
                            songJson(song).put("lyrics", embedded.orEmpty())
                        }
                        "tagSave" -> {
                            val song = resolve(args.getString("id"))
                            val metadata = withContext(Dispatchers.IO) { AudioTagFile.readMetadata(File(song.data), readPictures = false)?.propertyMap }
                            val oldLyrics = withContext(Dispatchers.IO) { runCatching { EmbeddedProvider.extractLyric(song) }.getOrDefault("") }
                            AudioTagWriter.requestSaveAudioTag(this@ComposeActivity, song, args.getString("title"), args.getString("album"), args.getString("artist"),
                                AudioTagFile.firstValue(metadata, AudioTagFile.ALBUM_ARTIST), AudioTagFile.firstValue(metadata, AudioTagFile.COMPOSER),
                                args.optString("genre", song.genre), song.year, song.track ?: "", AudioTagFile.firstValue(metadata, AudioTagFile.DISC_NUMBER), args.optString("lyrics", oldLyrics))
                            JSONObject().put("pending", true).put("message", "请在系统授权框确认，保存结果以媒体库刷新为准")
                        }
                        "navidromeState" -> withContext(Dispatchers.IO) {
                            Navidrome.current(this@ComposeActivity)?.info()
                                ?.put("download", NavidromeDownloads.enabled(this@ComposeActivity)) ?: JSONObject()
                        }
                        "navidromeDownloadSetting" -> withContext(Dispatchers.IO) {
                            NavidromeDownloads.setEnabled(this@ComposeActivity, args.getBoolean("enabled"))
                            true
                        }
                        "navidromeDownloads" -> withContext(Dispatchers.IO) {
                            NavidromeDownloads.list(this@ComposeActivity, navidrome(), args.optBoolean("summary"))
                        }
                        "navidromeClearDownloads" -> withContext(Dispatchers.IO) {
                            NavidromeDownloads.clear(this@ComposeActivity, navidrome())
                            true
                        }
                        "navidromePing" -> withContext(Dispatchers.IO) {
                            navidrome().api("ping")
                            true
                        }
                        "navidromeConnect" -> withContext(Dispatchers.IO) {
                            Navidrome.connect(this@ComposeActivity,args.getString("address"),args.getString("user"),
                                args.getString("password"))
                        }
                        "navidromeDisconnect" -> {
                            if (MusicStateSource.currentPlaybackUiState.song.contentUri.scheme==Navidrome.scheme) {
                                MusicServiceRemote.service?.playback?.pause()
                            }
                            withContext(Dispatchers.IO) { Navidrome.disconnect(this@ComposeActivity) }
                            remoteSongs.values.removeAll { it.contentUri.scheme == Navidrome.scheme }
                            true
                        }
                        "navidromeSongPage" -> {
                            val session = navidrome()
                            val (page, sources) = withContext(Dispatchers.IO) {
                                val page = session.songPage(args.optString("query").trim(), args.optInt("offset"))
                                val rows = page.getJSONArray("songs")
                                val sources = if (args.optBoolean("home")) {
                                    val ids = List(rows.length()) { rows.getJSONObject(it).getString("id") }
                                    session.queue(ids).onEachIndexed { index, song ->
                                        // 保留服务端 ID 用于串流，分轨与录音沿用播放器的歌曲 ID。
                                        rows.getJSONObject(index).put("sourceId", song.id.toString())
                                            .put("accompaniment", separation.result(song))
                                    }
                                } else emptyList()
                                page to sources
                            }
                            check(session === navidrome()) { "账号已切换，请刷新曲库" }
                            sources.forEach { remoteSongs[it.id.toString()] = it }
                            page
                        }
                        "navidromeAlbums" -> withContext(Dispatchers.IO) {
                            navidrome().albums(args.optInt("offset"))
                        }
                        "navidromeArtists" -> withContext(Dispatchers.IO) {
                            navidrome().artists(args.optInt("offset"))
                        }
                        "navidromeArtist" -> withContext(Dispatchers.IO) {
                            navidrome().artist(args.getString("id"))
                        }
                        "navidromeGenres" -> withContext(Dispatchers.IO) { navidrome().genres() }
                        "navidromeGenreSongs" -> withContext(Dispatchers.IO) {
                            navidrome().genreSongs(args.getString("genre"), args.optInt("offset"))
                        }
                        "navidromeAlbum" -> withContext(Dispatchers.IO) { navidrome().album(args.getString("id")) }
                        "navidromeSearch" -> withContext(Dispatchers.IO) {
                            val query=args.getString("query").trim()
                            require(query.length in 1..200) { "请输入有效的搜索关键词" }
                            navidrome().search(query)
                        }
                        "navidromePlay" -> {
                            val items=args.getJSONArray("ids")
                            require(items.length() in 1..500)
                            val offline=args.optBoolean("offline")
                            val songs=withContext(Dispatchers.IO) {
                                val ids=List(items.length()) { items.getString(it) }
                                if (offline) NavidromeDownloads.queue(this@ComposeActivity, navidrome(), ids)
                                else navidrome().queue(ids)
                            }
                            val position=songs.indexOfFirst {
                                (if (offline) it.data else it.contentUri.lastPathSegment)==args.getString("id")
                            }
                            check(position>=0) { "歌曲已不在当前列表，请重新打开专辑" }
                            songs.forEach { remoteSongs[it.id.toString()]=it }
                            val service=MusicServiceRemote.service ?: error("播放服务尚未就绪")
                            service.setPlayQueue(songs,Intent().putExtra(MusicService.EXTRA_COMMAND,Command.PLAY_AT)
                                .putExtra(MusicService.EXTRA_POSITION,position))
                            true
                        }
                        "remoteList" -> withContext(Dispatchers.IO) {
                            val server = args.getString("url"); require(Uri.parse(server).scheme == "https") { "远程地址请使用HTTPS" }
                            val client = OkHttpSardine(); client.setCredentials(args.optString("user"), args.optString("password"))
                            JSONArray(client.list(server).drop(1).map { JSONObject().put("name", it.name).put("path", it.path).put("directory", it.isDirectory) })
                        }
                        "remotePlay" -> {
                            val url = args.getString("url")
                            require(Uri.parse(url).scheme == "https") { "远程地址请使用HTTPS" }
                            val song = Song.Remote(args.getString("title"), "远程音乐", "未知歌手", 0, url, 0, "", "", "", System.currentTimeMillis(), args.optString("user"), args.optString("password"))
                            remoteSongs[song.id.toString()] = song
                            val service = MusicServiceRemote.service ?: error("播放服务尚未就绪")
                            service.setPlayQueue(listOf(song), Intent().putExtra(MusicService.EXTRA_COMMAND, Command.PLAY_AT).putExtra(MusicService.EXTRA_POSITION, 0)); true
                        }
                        "remoteAccounts" -> withContext(Dispatchers.IO) {
                            JSONArray(dav.allWebDav().first().map { JSONObject().put("id", it.id).put("name", it.alias).put("url", it.server).put("user", it.account) })
                        }
                        "remoteSave" -> withContext(Dispatchers.IO) {
                            val url = args.getString("url"); require(Uri.parse(url).scheme == "https")
                            dav.insertOrReplace(WebDav(args.optString("name", "我的网盘"), args.optString("user"), args.optString("password"), url, url)); true
                        }
                        "remoteBrowseSaved" -> withContext(Dispatchers.IO) {
                            val account = dav.allWebDav().first().firstOrNull { it.id == args.getInt("id") } ?: error("账号不存在")
                            val url = args.optString("url", account.server)
                            require(Uri.parse(url).host == Uri.parse(account.server).host && Uri.parse(url).scheme == "https")
                            val client = OkHttpSardine(); client.setCredentials(account.account, account.pwd)
                            JSONArray(client.list(url).drop(1).map { JSONObject().put("name", it.name).put("path", it.path).put("directory", it.isDirectory) })
                        }
                        "remotePlaySaved" -> {
                            val account = dav.allWebDav().first().firstOrNull { it.id == args.getInt("id") } ?: error("账号不存在")
                            val url = args.getString("url"); require(Uri.parse(url).host == Uri.parse(account.server).host && Uri.parse(url).scheme == "https")
                            val song = Song.Remote(args.getString("title"), account.alias, "远程音乐", 0, url, 0, "", "", "", System.currentTimeMillis(), account.account, account.pwd)
                            remoteSongs[song.id.toString()] = song
                            MusicServiceRemote.service?.setPlayQueue(listOf(song), Intent().putExtra(MusicService.EXTRA_COMMAND, Command.PLAY_AT).putExtra(MusicService.EXTRA_POSITION, 0)) ?: error("播放服务尚未就绪")
                            true
                        }
                        "lyricsReload" -> { lyrics.updateLyrics(MusicStateSource.currentPlaybackUiState.song); true }
                        "lyricSources" -> JSONArray(lyricProviders.map { JSONObject().put("id", it.id).put("name", it.displayName) })
                        "lyricSource" -> { val source = lyricProviders.firstOrNull { it.id == args.getString("id") } ?: error("歌词源不存在"); lyrics.updateLyrics(MusicStateSource.currentPlaybackUiState.song, source); true }
                        "lyricPriority" -> JSONArray(lyrics.lyricPrefs.generalLyricOrder)
                        "lyricPrioritySave" -> {
                            val order = args.getJSONArray("sources")
                            require(order.length() in 1..6)
                            val valid = setOf("Embedded", "Local", "Kugou", "Netease", "Qq", "Ignore")
                            val ids = (0 until order.length()).map { order.getString(it) }
                            require(ids.toSet().size == ids.size && ids.all { it in valid })
                            lyrics.lyricPrefs.generalLyricOrder = order.toString(); true
                        }
                        "scanDirectories" -> {
                            val root = android.os.Environment.getExternalStorageDirectory().canonicalFile
                            val folder = File(args.optString("path", prefs.sp.getString("web_scan_folder", root.path) ?: root.path)).canonicalFile
                            require(folder == root || folder.path.startsWith(root.path + File.separator)) { "请选择手机共享存储目录" }
                            require(folder.isDirectory && folder.canRead()) { "无法读取此文件夹，请检查音乐权限" }
                            JSONObject().put("path", folder.path)
                                .put("parent", if (folder == root) JSONObject.NULL else folder.parent)
                                .put("folders", JSONArray(folder.listFiles().orEmpty()
                                    .filter { it.isDirectory && it.canRead() && !it.name.startsWith(".") }
                                    .sortedBy { it.name.lowercase() }
                                    .map { JSONObject().put("name", it.name).put("path", it.path) }))
                        }
                        "scanFolder" -> { val folder = File(args.getString("path")); require(folder.isDirectory && folder.canonicalPath.startsWith(android.os.Environment.getExternalStorageDirectory().canonicalPath + File.separator)); prefs.sp.edit().putString("web_scan_folder", folder.path).apply(); check(withContext(Dispatchers.IO) { mediaScanner.scan(folder) }) { "扫描失败，请检查文件夹访问权限后重试" }; refresh() }
                        "smbList" -> {
                            val server = args.getString("server"); require(!server.contains('@') && !server.contains(".."))
                            val smb = Smb("网络共享", args.optString("domain"), args.optString("user"), args.optString("password"), server, args.getString("share"), "")
                            val delegate = smbProvider.getDelegate() ?: error("SMB模块尚未安装")
                            JSONArray(delegate.listFiles(smb, args.optString("path", smb.getRoot())).filter { it.isDirectory || it.isAudio }.map { JSONObject().put("name", it.name).put("path", it.path).put("directory", it.isDirectory) })
                        }
                        "smbPlay" -> {
                            val smb = Smb("网络共享", args.optString("domain"), args.optString("user"), args.optString("password"), args.getString("server"), args.getString("share"), "")
                            val song = Song.Remote(args.getString("title"), smb.generateUri(args.getString("path")), smb.account, smb.pwd)
                            remoteSongs[song.id.toString()] = song
                            MusicServiceRemote.service?.setPlayQueue(listOf(song), Intent().putExtra(MusicService.EXTRA_COMMAND, Command.PLAY_AT).putExtra(MusicService.EXTRA_POSITION, 0)) ?: error("播放服务尚未就绪"); true
                        }
                        "smbSave" -> {
                            val smb = Smb(args.getString("name"), args.optString("domain"), args.optString("user"), args.optString("password"), args.getString("server"), args.getString("share"), "")
                            val delegate = smbProvider.getDelegate() ?: error("SMB模块尚未安装")
                            delegate.checkConnection(smb); smbRepo.insertOrReplace(smb); true
                        }
                        "smbAccounts" -> JSONArray(smbRepo.allSmb().first().map { JSONObject().put("id", it.id).put("name", it.alias).put("root", it.getRoot()) })
                        "smbSavedList" -> {
                            val account = smbRepo.allSmb().first().firstOrNull { it.id == args.getInt("id") } ?: error("账号不存在")
                            val path = args.optString("path", account.getRoot())
                            require(path.startsWith(account.getRoot()))
                            val delegate = smbProvider.getDelegate() ?: error("SMB模块尚未安装")
                            JSONArray(delegate.listFiles(account, path).filter { it.isDirectory || it.isAudio }.map { JSONObject().put("name", it.name).put("path", it.path).put("directory", it.isDirectory) })
                        }
                        "smbSavedPlay" -> {
                            val account = smbRepo.allSmb().first().firstOrNull { it.id == args.getInt("id") } ?: error("账号不存在")
                            val song = Song.Remote(args.getString("title"), account.generateUri(args.getString("path")), account.account, account.pwd)
                            remoteSongs[song.id.toString()] = song
                            MusicServiceRemote.service?.setPlayQueue(listOf(song), Intent().putExtra(MusicService.EXTRA_COMMAND, Command.PLAY_AT).putExtra(MusicService.EXTRA_POSITION, 0)) ?: error("播放服务尚未就绪"); true
                        }
                        "queueSave" -> {
                            val ids = args.getJSONArray("songs"); val queue = (0 until ids.length()).map { resolve(ids.getString(it)) }
                            require(queue.isNotEmpty()); val service = MusicServiceRemote.service ?: error("播放服务尚未就绪")
                            val previous = MusicStateSource.currentPlaybackUiState; val position = MusicStateSource.currentProgressState.position
                            service.setPlayQueue(queue)
                            service.playback.skipTo(queue.indexOfFirst { it.id == previous.song.id }.coerceAtLeast(0))
                            service.playback.seek(position)
                            if (previous.isPlaying) service.playback.start() else service.playback.pause()
                            true
                        }
                        "statusLyrics" -> { lyrics.isStatusBarLyricEnabled = args.getBoolean("enabled"); true }
                        "deleteAudio" -> {
                            val song = resolve(args.getString("id")); require(song.isLocal())
                            if (Build.VERSION.SDK_INT >= 30) {
                                deleteSongLauncher.launch(androidx.activity.result.IntentSenderRequest.Builder(MediaStore.createDeleteRequest(contentResolver, listOf(song.contentUri)).intentSender).build())
                                JSONObject().put("pending", true).put("message", "请在系统确认框中确认，取消不会删除原文件")
                            } else error("此版本请在系统文件管理器删除原文件后刷新曲库")
                        }
                        "lyricsImport" -> {
                            val song = lyricOriginal()
                            withContext(Dispatchers.IO) { lyrics.lyricSearcher.importText(song, args.getString("text")) }
                            lyrics.updateLyrics(song); true
                        }
                        "lyricsOffset" -> {
                            val seconds = args.getDouble("seconds"); require(seconds.isFinite() && seconds in -600.0..600.0)
                            val song = lyricOriginal()
                            withContext(Dispatchers.IO) { lyrics.lyricSearcher.saveOffset(song, (seconds * 1000).toLong()) }
                            lyrics.updateLyrics(song); true
                        }
                        "webSettings" -> JSONObject().put("blacklist", JSONArray(prefs.blacklist.toList())).put("hiddenIds", JSONArray(prefs.deleteIds.toList()))
                            .put("language", prefs.language).put("fontScale", prefs.uiFontScale).put("ignoreFocus", prefs.ignoreAudioFocus)
                            .put("sourceAction", prefs.sourceOpenAction).put("background", prefs.playingScreenBackground).put("bottom", prefs.playingScreenBottom)
                            .put("animation", prefs.playingCoverAnimationStyle).put("animationSpeed", prefs.playingCoverAnimationSpeed)
                            .put("ignoreMediaStore", prefs.ignoreMediaStore).put("coverSource", prefs.downloadSource).put("notifyBackground", prefs.notifyUseSystemBackground)
                            .put("darkTheme", themePrefs.darkTheme).put("blackTheme", themePrefs.blackTheme).put("primaryColor", String.format("#%06X", themePrefs.primaryColor and 0xffffff)).put("secondaryColor", String.format("#%06X", themePrefs.secondaryColor and 0xffffff)).put("coloredNaviBar", themePrefs.coloredNaviBar)
                        "webSettingSave" -> {
                            when (args.getString("name")) {
                                "darkTheme" -> { val v=args.getString("value"); require(v in setOf("always_off","always_on","follow_system")); themePrefs.darkTheme=v }
                                "blackTheme" -> themePrefs.blackTheme=args.getBoolean("value")
                                "primaryColor", "secondaryColor" -> { val v=args.getString("value"); require(v.matches(Regex("#[0-9a-fA-F]{6}"))); if(args.getString("name")=="primaryColor")themePrefs.primaryColor=Color.parseColor(v) else themePrefs.secondaryColor=Color.parseColor(v); if(themePrefs.coloredNaviBar)applyLegacyNavigationColor() }
                                "coloredNaviBar" -> { themePrefs.coloredNaviBar=args.getBoolean("value"); applyLegacyNavigationColor() }
                                "blacklist" -> { val a=args.getJSONArray("value"); require(a.length() <= 500); prefs.blacklist=(0 until a.length()).map { a.getString(it).trim().also { path -> require(path.length in 1..4096) } }.toSet(); if(hasPermission)refresh() }
                                "hiddenIds" -> { val a=args.getJSONArray("value"); prefs.deleteIds=(0 until a.length()).map { a.getString(it).also { id -> require(id.toLongOrNull()!=null) } }.toSet(); if(hasPermission)refresh() }
                                "language" -> { val v=args.getInt("value"); require(v in 0..4); remix.myplayer.helper.LanguageHelper.saveSelectLanguage(this@ComposeActivity,v) }
                                "fontScale" -> { val v=args.getDouble("value").toFloat(); require(v in .85f..1.5f); prefs.uiFontScale=v }
                                "ignoreFocus" -> prefs.ignoreAudioFocus=args.getBoolean("value")
                                "sourceAction" -> { val v=args.getInt("value"); require(v in 0..2); prefs.sourceOpenAction=v }
                                "background" -> { val v=args.getInt("value"); require(v in 0..1); prefs.playingScreenBackground=v }
                                "bottom" -> { val v=args.getInt("value"); require(v in 0..3); prefs.playingScreenBottom=v }
                                "animation" -> { val v=args.getString("value"); require(v in setOf("classic","parallax_push","card_squeeze","page_turn","slice_stagger","dissolve_zoom")); prefs.playingCoverAnimationStyle=v }
                                "animationSpeed" -> { val v=args.getDouble("value").toFloat(); require(v in .5f..2f); prefs.playingCoverAnimationSpeed=v }
                                "ignoreMediaStore" -> prefs.ignoreMediaStore=args.getBoolean("value")
                                "coverSource" -> { val v=args.getInt("value"); require(v in 0..1); prefs.downloadSource=v }
                                "notifyBackground" -> { require(prefs.classicNotify) { "请先打开经典通知栏样式" }; prefs.notifyUseSystemBackground=args.getBoolean("value") }
                                else -> error("未知设置")
                            }; true
                        }
                        "coverRefresh" -> { Glide.get(this@ComposeActivity).clearMemory(); withContext(Dispatchers.IO) { Glide.get(this@ComposeActivity).clearDiskCache() }; true }
                        "cacheInfo" -> withContext(Dispatchers.IO) { cacheDir.walkTopDown().filter { it.isFile }.sumOf { it.length() } + (externalCacheDir?.walkTopDown()?.filter { it.isFile }?.sumOf { it.length() } ?: 0L) }
                        "cacheClear" -> {
                            Glide.get(this@ComposeActivity).clearMemory()
                            withContext(Dispatchers.IO) {
                                // 仅消费缓存，保留数据库、音频和用户选择的歌词。
                                cacheDir.listFiles()?.forEach { it.deleteRecursively() }
                                externalCacheDir?.listFiles()?.forEach { it.deleteRecursively() }
                                Glide.get(this@ComposeActivity).clearDiskCache()
                                lyrics.clearAllCache(includePersistent = false)
                            }; web.clearCache(true); if(hasPermission)refresh(); true
                        }
                        "playbackSettings" -> JSONObject().put("断点续播", prefs.playAtBreakPoint).put("淡入淡出", prefs.crossFade)
                            .put("回放增益", prefs.replayGainEnabled).put("增益峰值保护", prefs.replayGainPeakProtection)
                            .put("摇动切歌", prefs.shake).put("屏幕常亮", prefs.keepScreenOn).put("显示文件名", prefs.showDisplayName)
                            .put("循环播放列表", prefs.listLoop).put("定时后播完当前歌曲", prefs.exitAfterTimerFinish)
                            .put("经典通知样式", prefs.classicNotify).put("显示歌词翻译", lyrics.isTranslationEnabled)
                        "playbackSettingSave" -> {
                            val value = args.getBoolean("value")
                            when (args.getString("name")) {
                                "断点续播" -> prefs.playAtBreakPoint = value
                                "淡入淡出" -> prefs.crossFade = value
                                "回放增益" -> prefs.replayGainEnabled = value
                                "增益峰值保护" -> prefs.replayGainPeakProtection = value
                                "摇动切歌" -> prefs.shake = value
                                "屏幕常亮" -> { prefs.keepScreenOn = value; web.keepScreenOn = value }
                                "显示文件名" -> prefs.showDisplayName = value
                                "循环播放列表" -> prefs.listLoop = value
                                "定时后播完当前歌曲" -> prefs.exitAfterTimerFinish = value
                                "经典通知样式" -> prefs.classicNotify = value
                                "显示歌词翻译" -> { lyrics.isTranslationEnabled = value; lyrics.updateLyrics(MusicStateSource.currentPlaybackUiState.song) }
                                else -> error("未知设置")
                            }; true
                        }
                        "playbackOptions" -> JSONObject().put("自动播放", prefs.autoPlay).put("封面下载", prefs.autoDownloadCover)
                            .put("解码器", prefs.decoderMode).put("锁屏控制", prefs.lockScreen).put("扫描最小大小KB", prefs.scanSize / 1024)
                            .put("回放增益模式", prefs.replayGainMode).put("前置增益dB", prefs.replayGainPreampDb).put("无标签默认增益dB", prefs.replayGainMissingGainDb).put("低音增强", EQHelper.bassBoostStrength)
                        "playbackOptionSave" -> {
                            when (args.getString("name")) {
                                "自动播放" -> { val v = args.getInt("value"); require(v in 0..2); prefs.autoPlay = v }
                                "封面下载" -> { val v = args.getInt("value"); require(v in 0..2); prefs.autoDownloadCover = v }
                                "解码器" -> { val v = args.getInt("value"); require(v in 0..1); prefs.decoderMode = v }
                                "锁屏控制" -> { val v = args.getInt("value"); require(v in 0..2); prefs.lockScreen = v }
                                "扫描最小大小KB" -> { val v = args.getInt("value"); require(v in 0..102400); prefs.scanSize = v * 1024 }
                                "回放增益模式" -> { val v = args.getInt("value"); require(v in 0..1); prefs.replayGainMode = v }
                                "无标签默认增益dB" -> { val v=args.getDouble("value").toFloat(); require(v in -15f..15f); prefs.replayGainMissingGainDb=v }
                                "前置增益dB" -> { val v = args.getDouble("value"); require(v.isFinite() && v in -15.0..15.0); prefs.replayGainPreampDb = v.toFloat() }
                                "低音增强" -> { val v = args.getInt("value"); require(v in 0..1000); EQHelper.bassBoostStrength = v }
                                else -> error("未知设置")
                            }; true
                        }
                        else -> error("不支持的操作")
                    }
                    emit("reply", JSONObject().put("id", id).put("ok", true).put("data", result))
                    android.util.Log.i("听歌正常", "操作完成：" + request.getString("action"))
                } catch (e: Exception) {
                    // 不记录请求正文或凭据；错误日志只包含操作结果。
                    android.util.Log.e("听歌错误", e.javaClass.simpleName)
                    val message = when (e) {
                        is IllegalArgumentException, is IllegalStateException, is Navidrome.RequestException ->
                            e.message ?: "操作失败"
                        else -> "操作失败，请检查权限、网络或文件"
                    }
                    emit("reply", JSONObject().put("id", id).put("ok", false).put("error", message))
                }
            }
        }
    }
}
