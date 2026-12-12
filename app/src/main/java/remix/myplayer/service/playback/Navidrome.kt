package remix.myplayer.service.playback

import android.content.Context
import android.net.Uri
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.media3.datasource.DataSpec
import androidx.media3.datasource.ResolvingDataSource
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONArray
import org.json.JSONObject
import remix.myplayer.data.model.audio.Song
import java.io.IOException
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Navidrome 使用 Subsonic 1.16.1。播放队列只保存无凭据的歌曲标识。 */
internal object Navidrome {
    class RequestException(message: String) : IOException(message)

    const val scheme = "navidrome"
    private const val storage = "navidrome_connection"
    private const val keyAlias = "navidrome-login"
    private val random = SecureRandom()
    private val http = OkHttpClient.Builder().followRedirects(false).callTimeout(15, TimeUnit.SECONDS).build()
    @Volatile private var session: Session? = null

    private fun digest(name: String, text: String): String =
        MessageDigest.getInstance(name).digest(text.toByteArray(Charsets.UTF_8)).joinToString("") {
            "%02x".format(it.toInt() and 255)
        }

    private fun base(text: String): HttpUrl {
        val url = text.trim().toHttpUrlOrNull() ?: throw RequestException("请输入 Navidrome 的完整地址")
        require(url.username.isEmpty() && url.password.isEmpty() && url.query == null && url.fragment == null) {
            "地址中请勿包含账号、密码或查询参数"
        }
        if (!url.isHttps) {
            val octets = url.host.split('.').map { it.toIntOrNull() ?: -1 }
            val local = url.host == "localhost" || url.host == "::1" ||
                (octets.size == 4 && octets.all { it in 0..255 } && (
                    octets[0] in setOf(10, 127) ||
                    (octets[0] == 192 && octets[1] == 168) ||
                    (octets[0] == 172 && octets[1] in 16..31)))
            require(local) { "非局域网地址需使用 HTTPS" }
        }
        return url
    }

    internal class Session(val url: HttpUrl, val user: String, val password: String, val remember: Boolean) {
        private val key = digest("SHA-256", url.toString() + "\n" + user).take(24)
        private val tracks = object : LinkedHashMap<String, JSONObject>(128, .75f, true) {
            override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, JSONObject>?) = size > 1200
        }
        fun info() = JSONObject().put("address",url.toString()).put("user",user).put("remember",remember)
        fun owns(uri: Uri): Boolean = uri.host == key

        private fun request(method: String, vararg args: Pair<String, String>): HttpUrl {
            val root = url.toString().trimEnd('/').toHttpUrlOrNull() ?: error("Navidrome 地址无效")
            val salt = ByteArray(16).also { random.nextBytes(it) }.joinToString("") { "%02x".format(it.toInt() and 255) }
            val builder = root.newBuilder().addPathSegment("rest").addPathSegment("$method.view")
                .addQueryParameter("u",user).addQueryParameter("t",digest("MD5",password + salt))
                .addQueryParameter("s",salt).addQueryParameter("v","1.16.1")
                .addQueryParameter("c","ren-sheng-fen-li").addQueryParameter("f","json")
            args.forEach { (name,value) -> builder.addQueryParameter(name,value) }
            return builder.build()
        }

        fun api(method: String, vararg args: Pair<String, String>): JSONObject {
            try {
                http.newCall(Request.Builder().url(request(method,*args)).build()).execute().use { response ->
                    if (!response.isSuccessful) throw RequestException("Navidrome 返回 HTTP ${response.code}")
                    val body = response.body ?: throw RequestException("Navidrome 返回空响应")
                    if (body.contentLength() > 2_000_000 || body.source().request(2_000_001)) {
                        throw RequestException("Navidrome 响应过大，请缩小查询范围")
                    }
                    val result = JSONObject(body.string()).getJSONObject("subsonic-response")
                    if (result.optString("status") != "ok") {
                        val msg = when(result.optJSONObject("error")?.optInt("code")) {
                            40, 41 -> "Navidrome 账号或密码不正确"
                            50 -> "这个 Navidrome 账号没有所需权限"
                            70 -> "Navidrome 中找不到这项内容"
                            else -> "Navidrome 未能完成请求"
                        }
                        throw RequestException(msg)
                    }
                    return result
                }
            } catch (error: RequestException) {
                throw error
            } catch (_: Exception) {
                throw RequestException("无法读取 Navidrome，请检查地址、网络和证书")
            }
        }

        private fun values(array: JSONArray?): List<JSONObject> =
            if (array == null) emptyList() else List(array.length()) { array.getJSONObject(it) }

        private fun coverPath(row: JSONObject) = row.optString("coverArt").takeIf { it.isNotBlank() }
            ?.let { "/navidrome-cover/$key/${Uri.encode(it)}" }.orEmpty()

        fun albums(offset: Int, order: String): JSONObject {
            require(order in setOf("newest", "alphabeticalByName", "alphabeticalByArtist"))
            require(offset in 0..1_000_000)
            val rows = values(api("getAlbumList2", "type" to order, "size" to "41", "offset" to "$offset")
                .getJSONObject("albumList2").optJSONArray("album"))
            return browsePage("albums", rows, offset, 40, ::albumCard)
        }

        fun artists(offset: Int): JSONObject {
            require(offset in 0..1_000_000)
            val rows = values(api("search3", "query" to "", "artistCount" to "81", "artistOffset" to "$offset",
                "albumCount" to "0", "songCount" to "0").getJSONObject("searchResult3").optJSONArray("artist"))
            return browsePage("artists", rows, offset, 80) { artist ->
                JSONObject().put("id", artist.getString("id")).put("name", artist.optString("name"))
                    .put("albumCount", artist.optInt("albumCount")).put("cover", coverPath(artist))
            }
        }

        fun artist(id: String): JSONArray =
            JSONArray(values(api("getArtist", "id" to id).getJSONObject("artist").optJSONArray("album")).map(::albumCard))

        fun genres(): JSONArray = JSONArray(values(api("getGenres").getJSONObject("genres")
            .optJSONArray("genre")).map { genre ->
            JSONObject().put("name", genre.optString("value")).put("songCount", genre.optInt("songCount"))
        })

        fun genreSongs(genre: String, offset: Int): JSONObject {
            require(genre.isNotBlank() && offset in 0..1_000_000)
            val rows = values(api("getSongsByGenre", "genre" to genre, "count" to "81", "offset" to "$offset")
                .getJSONObject("songsByGenre").optJSONArray("song"))
            return songPage(rows, offset)
        }

        private fun albumCard(album: JSONObject) =
            JSONObject().put("id", album.getString("id")).put("name", album.optString("name"))
                .put("artist", album.optString("artist")).put("cover", coverPath(album))
                .put("songCount", album.optInt("songCount", -1))

        private fun browsePage(field: String, rows: List<JSONObject>, offset: Int, size: Int,
            convert: (JSONObject) -> JSONObject): JSONObject =
            pageOffsets(rows.size, offset, size).put(field, JSONArray(rows.take(size).map(convert)))

        private fun pageOffsets(count: Int, offset: Int, size: Int): JSONObject =
            JSONObject().put("previousOffset", if (offset > 0) (offset - size).coerceAtLeast(0) else JSONObject.NULL)
                .put("nextOffset", if (count > size) offset + size else JSONObject.NULL)

        fun album(id: String): JSONObject {
            val row = api("getAlbum","id" to id).getJSONObject("album")
            return JSONObject().put("name",row.optString("name")).put("songs",register(row.optJSONArray("song")))
        }

        fun search(query: String): JSONArray = register(searchSongs(query, 0, 50))

        fun songPage(query: String, offset: Int): JSONObject {
            require(query.length <= 200 && offset in 0..1_000_000)
            return songPage(values(searchSongs(query, offset, 81)), offset)
        }

        private fun songPage(rows: List<JSONObject>, offset: Int): JSONObject =
            pageOffsets(rows.size, offset, 80).put("songs", register(JSONArray(rows.take(80))))

        private fun searchSongs(query: String, offset: Int, count: Int): JSONArray? =
            api("search3", "query" to query, "artistCount" to "0", "albumCount" to "0",
                "songCount" to "$count", "songOffset" to "$offset")
                .getJSONObject("searchResult3").optJSONArray("song")

        @Synchronized private fun register(rows: JSONArray?): JSONArray = JSONArray(values(rows).map { row ->
            val id = row.getString("id")
            tracks[id] = row
            JSONObject().put("id", id).put("title", row.optString("title")).put("artist", row.optString("artist"))
                .put("album", row.optString("album")).put("duration", row.optLong("duration"))
                .put("cover", coverPath(row))
        })

        @Synchronized fun queue(ids: List<String>, bitRate: Int): List<Song> = ids.mapNotNull { id ->
            val row = tracks[id] ?: return@mapNotNull null
            val uri = Uri.Builder().scheme(scheme).authority(key).appendPath(id)
                .appendQueryParameter("cover",row.optString("coverArt"))
                .apply { if (bitRate > 0) appendQueryParameter("bitRate", bitRate.toString()) }.build()
            Song.Remote(row.optString("title","未命名歌曲"),row.optString("album"),row.optString("artist"),
                row.optLong("duration").coerceIn(0,86_400_000L)*1000,uri.toString(),row.optLong("size"),
                row.optString("year"),row.optString("genre"),row.optString("track"),0,"","")
        }

        fun stream(uri: Uri): Uri {
            if (!owns(uri) || uri.pathSegments.size != 1) throw IOException("请重新连接 Navidrome")
            val id = "id" to uri.pathSegments.single()
            val target = when (val limit = uri.getQueryParameter("bitRate")) {
                "128", "192", "320" -> request("stream", id, "format" to "mp3", "maxBitRate" to limit)
                else -> request("stream", id, "format" to "raw")
            }
            return Uri.parse(target.toString())
        }

        fun cover(connection: String, id: String): Pair<String, ByteArray>? {
            if (connection != key || id.isBlank()) return null
            return runCatching {
                http.newCall(Request.Builder().url(request("getCoverArt","id" to id,"size" to "384")).build())
                    .execute().use { response ->
                        if (!response.isSuccessful) return null
                        val body = response.body ?: return null
                        val mime = body.contentType()?.toString()?.substringBefore(';') ?: return null
                        if (mime !in setOf("image/jpeg","image/png","image/webp") || body.source().request(2_000_001)) return null
                        mime to body.bytes()
                    }
            }.getOrNull()
        }
    }

    @Synchronized fun connect(context: Context, address: String, user: String, password: String, remember: Boolean): JSONObject {
        require(user.isNotBlank() && user.length <= 200 && password.isNotEmpty() && password.length <= 1000) {
            "请填写 Navidrome 账号和密码"
        }
        val next = Session(base(address),user.trim(),password,remember)
        next.api("ping")
        val prefs = context.getSharedPreferences(storage,Context.MODE_PRIVATE)
        if (remember) {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, secretKey())
            val data = next.info().put("password",password).toString().toByteArray(Charsets.UTF_8)
            val payload = Base64.encodeToString(cipher.iv + cipher.doFinal(data),Base64.NO_WRAP)
            check(prefs.edit().putString("login",payload).commit()) { "无法保存 Navidrome 连接" }
        } else prefs.edit().remove("login").apply()
        session = next
        return next.info()
    }

    @Synchronized fun current(context: Context): Session? {
        session?.let { return it }
        val p = context.getSharedPreferences(storage,Context.MODE_PRIVATE).getString("login",null) ?: return null
        return runCatching {
            val data = Base64.decode(p,Base64.NO_WRAP)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE,secretKey(),GCMParameterSpec(128,data.copyOfRange(0,12)))
            val row = JSONObject(cipher.doFinal(data.copyOfRange(12,data.size)).toString(Charsets.UTF_8))
            Session(base(row.getString("address")),row.getString("user"),row.getString("password"),true).also { session=it }
        }.getOrNull()
    }

    @Synchronized fun disconnect(context: Context) {
        context.getSharedPreferences(storage,Context.MODE_PRIVATE).edit().remove("login").apply()
        session = null
    }

    fun isConnectedTo(uri: Uri): Boolean = session?.owns(uri) == true

    private fun secretKey(): SecretKey {
        check(Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) { "此系统版本无法加密保存连接，请取消记住连接" }
        val keys = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (keys.getKey(keyAlias,null) as? SecretKey)?.let { return it }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES,"AndroidKeyStore").run {
            init(KeyGenParameterSpec.Builder(keyAlias,KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256).build())
            generateKey()
        }
    }

    fun resolver(ctx: Context, safeUri: Uri) = object : ResolvingDataSource.Resolver {
        override fun resolveDataSpec(dataSpec: DataSpec): DataSpec =
            dataSpec.withUri((current(ctx) ?: throw IOException("请先连接 Navidrome")).stream(safeUri))
        override fun resolveReportedUri(uri: Uri): Uri = safeUri
    }
}
