// parser-bridge/src/main/kotlin/desktop/kotatsu/BridgeSupport.kt
// Kotlin / bridge classification and catalog filters / JVM 17 / Windows
package desktop.kotatsu

import java.io.IOException
import java.net.SocketException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.util.Locale
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.serialization.json.*
import okhttp3.HttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import org.jsoup.HttpStatusException
import org.koitharu.kotatsu.parsers.MangaParser
import org.koitharu.kotatsu.parsers.exception.AuthRequiredException
import org.koitharu.kotatsu.parsers.exception.TooManyRequestExceptions
import org.koitharu.kotatsu.parsers.model.*

internal val curatedSourceLocales = setOf("vi", "en", "ja", "ko", "zh")
internal fun primarySourceLocale(locale: String?): String {
    val primary = locale.orEmpty().trim().lowercase(java.util.Locale.ROOT).replace('_', '-').substringBefore('-')
    return when (primary) { "vn" -> "vi"; "jp" -> "ja"; "kr" -> "ko"; "cn" -> "zh"; "us", "gb" -> "en"; else -> primary }
}
internal fun isCuratedSource(source: ParserMangaSource) = !source.isBroken && primarySourceLocale(source.locale) in curatedSourceLocales
internal val preferredCatalogSources = listOf("TRUYENQQ", "NHATTRUYENVN", "LUOTTRUYEN", "MANGAHERE", "MANGAPILL", "MANGAFREAK", "MANGATOWN", "TRUYENGG", "CUUTRUYEN", "MANGABALL_VI")

internal class ChapterCountCache(
    private val limit: Int = 2_000,
    private val ttlNanos: Long = TimeUnit.MINUTES.toNanos(30),
    private val now: () -> Long = System::nanoTime,
) {
    private data class Entry(val count: Int, val expires: Long)
    private val entries = LinkedHashMap<Pair<String, Long>, Entry>(16, .75f, true)
    @Synchronized fun get(source: String, id: Long): Int? {
        val key = source to id
        val item = entries[key] ?: return null
        if (now() - item.expires >= 0) { entries.remove(key); return null }
        return item.count
    }
    @Synchronized fun put(source: String, id: Long, count: Int) {
        entries[source to id] = Entry(count, now() + ttlNanos)
        while (entries.size > limit) entries.remove(entries.keys.first())
    }
}
internal fun chapterCountFailure(e: Throwable): String = when (classifyError(e).status) {
    401, 403, 429 -> "blocked"
    504 -> "timeout"
    else -> "error"
}

internal data class BridgeError(val status: Int, val code: String, val message: String, val retryable: Boolean = false)
internal class FilterRequestException(code: String, message: String) : RuntimeException() {
    val error = BridgeError(400, code, message)
}
internal class UpstreamStatus(val status: Int) : IOException()
internal class UnavailableCover(val code: String) : RuntimeException()
internal data class DomainSnapshot(val generation: Long = 0, val domains: Map<String, String> = emptyMap(), val suffixes: Map<String, String> = emptyMap())
internal val sourceIdPattern = Regex("[A-Z0-9_]{1,80}")
private val domainLabel = Regex("[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")
internal fun normalizeSourceDomain(input: String): String? {
    if (input.any { it.code < 32 || it.code >= 127 }) return null
    val host = input.trim().lowercase(java.util.Locale.ROOT).removePrefix("https://").removePrefix("http://").trimEnd('/')
    val labels = host.split('.')
    return host.takeIf { it.length <= 253 && labels.size >= 2 && labels.last().any { c -> c in 'a'..'z' } && labels.all(domainLabel::matches) }
}

private val coverMimes = setOf("image/png", "image/jpeg", "image/webp", "image/gif", "image/avif")
internal fun sniffCoverMime(declared: String?, data: ByteArray): String? {
    val mime = declared?.lowercase(java.util.Locale.ROOT)?.let { if (it == "image/jpg") "image/jpeg" else it }
    if (mime in coverMimes) return mime
    if (mime != null && mime != "application/octet-stream" && mime != "binary/octet-stream") return null
    fun starts(at: Int, vararg signature: Int) = data.size >= at + signature.size &&
        signature.indices.all { data[at + it].toInt() and 255 == signature[it] }
    return when {
        starts(0, 0xff, 0xd8, 0xff) -> "image/jpeg"
        starts(0, 137, 80, 78, 71, 13, 10, 26, 10) -> "image/png"
        starts(0, 71, 73, 70, 56, 55, 97) || starts(0, 71, 73, 70, 56, 57, 97) -> "image/gif"
        starts(0, 82, 73, 70, 70) && starts(8, 87, 69, 66, 80) -> "image/webp"
        else -> null
    }
}

// Only explicit missing/unsupported media can select another saved cover. HTML may be a gate.
internal fun unavailableCoverCode(declared: String?): String =
    if (declared?.startsWith("image/") == true && declared != "image/svg+xml") "cover_unsupported" else "cover_unrecognized"

internal fun sniffIconMime(declared: String?, data: ByteArray): String? {
    sniffCoverMime(declared, data)?.let { return it }
    if (data.size < 4) return null
    val head = String(data, 0, minOf(data.size, 64), Charsets.US_ASCII).trimStart().lowercase(Locale.ROOT)
    if (head.startsWith("<html") || head.startsWith("<!doc") || head.startsWith("<script")) return null
    val isIcoMagic = data[0] == 0.toByte() && data[1] == 0.toByte() &&
        (data[2] == 1.toByte() || data[2] == 2.toByte()) && data[3] == 0.toByte()
    if (isIcoMagic) return "image/x-icon"
    val cleanDecl = declared?.lowercase(Locale.ROOT)?.substringBefore(';')?.trim()
    return if (cleanDecl in setOf("image/x-icon", "image/vnd.microsoft.icon", "image/ico")) "image/x-icon" else null
}

internal fun cleanMangaTitle(raw: String): String {
    if ('&' !in raw || ';' !in raw) return raw
    return runCatching {
        org.jsoup.parser.Parser.unescapeEntities(raw, false).trim().ifEmpty { raw }
    }.getOrDefault(raw)
}

internal fun registrableDomainKey(host: String): String {
    val clean = host.trim().trimStart('.').trimEnd('.').lowercase(Locale.ROOT)
    val labels = clean.split('.').filter(String::isNotEmpty)
    if (labels.size <= 2) return clean
    val sld = labels[labels.size - 2]
    val cc = labels[labels.size - 1].length == 2
    return if (cc && sld in setOf("co", "com", "net", "org", "edu", "gov", "ac") && labels.size >= 3) {
        labels.takeLast(3).joinToString(".")
    } else {
        labels.takeLast(2).joinToString(".")
    }
}

internal fun decryptChromiumGcmCookie(masterKey: ByteArray, encrypted: ByteArray, dbVersion: Int = 24): String? {
    if (masterKey.size != 32 || encrypted.size <= 15 + 16) return null
    val prefix = String(encrypted, 0, 3, Charsets.US_ASCII)
    if (prefix != "v10" && prefix != "v20") return null
    val nonce = encrypted.copyOfRange(3, 15)
    val cipherText = encrypted.copyOfRange(15, encrypted.size)
    val plain = runCatching {
        val cipher = javax.crypto.Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(
            javax.crypto.Cipher.DECRYPT_MODE,
            javax.crypto.spec.SecretKeySpec(masterKey, "AES"),
            javax.crypto.spec.GCMParameterSpec(128, nonce),
        )
        cipher.doFinal(cipherText)
    }.getOrNull() ?: return null
    fun isValidCookieOctetSlice(bytes: ByteArray, from: Int): Boolean {
        if (from >= bytes.size) return false
        for (i in from until bytes.size) {
            val b = bytes[i].toInt() and 0xff
            if (b < 0x20 || b == 0x7f || b == ';'.code) return false
        }
        return true
    }
    val payloadOffset = when {
        plain.size > 32 && dbVersion >= 24 && isValidCookieOctetSlice(plain, 32) -> {
            // DB v24+ prepends a 32-byte SHA-256(host_key) digest before the ASCII cookie value.
            val headHasControlOrHigh = (0 until 32).any { idx ->
                val b = plain[idx].toInt() and 0xff
                b < 0x20 || b >= 0x7f
            }
            if (headHasControlOrHigh || !isValidCookieOctetSlice(plain, 0)) 32 else 0
        }
        else -> 0
    }
    val value = String(plain, payloadOffset, plain.size - payloadOffset, Charsets.UTF_8)
    return value.takeIf { it.none { c -> c.code < 0x20 } }
}

internal fun blockedUrlFrom(e: Throwable, fallback: String? = null): String? {
    val candidate = generateSequence(e) { it.cause }.take(8).firstNotNullOfOrNull {
        when (it) {
            is ProtectedSourceException -> it.url
            is HttpStatusException -> if (it.statusCode in setOf(401, 403, 503)) it.url else null
            else -> null
        }
    } ?: fallback
    val clean = candidate?.trim()?.takeIf { it.length in 8..2048 } ?: return null
    val uri = runCatching { java.net.URI(clean) }.getOrNull() ?: return null
    return if (uri.scheme?.lowercase(Locale.ROOT) in setOf("http", "https") &&
        !uri.host.isNullOrBlank() && uri.rawUserInfo == null
    ) clean else null
}

internal fun classifyError(e: Throwable): BridgeError {
    val chain = generateSequence(e) { it.cause }.take(8).toList()
    val status = when {
        chain.any { it is ProtectedSourceException } -> 403
        chain.any { it is AuthRequiredException } -> 401
        chain.any { it is TooManyRequestExceptions } -> 429
        else -> chain.firstNotNullOfOrNull { when (it) {
            is HttpStatusException -> it.statusCode
            is UpstreamStatus -> it.status
            else -> null
        } }
    }
    return when {
        e is UnavailableCover -> BridgeError(if (e.code == "cover_missing") 404 else 415, e.code, "Không tải được định dạng bìa từ nguồn.")
        status == 401 -> BridgeError(401, "auth_required", "Nguồn yêu cầu đăng nhập (HTTP 401).")
        status == 403 -> BridgeError(403, "protected_source", "Nguồn chặn hoặc yêu cầu xác minh truy cập (HTTP 403).")
        status == 404 -> BridgeError(404, "not_found", "Không tìm thấy nội dung trên nguồn (HTTP 404).")
        status == 429 -> BridgeError(429, "rate_limited", "Nguồn giới hạn tần suất truy cập (HTTP 429). Thử lại sau.")
        status != null && status in 500..599 -> BridgeError(502, "upstream_server_error", "Máy chủ nguồn gặp lỗi (HTTP $status).", status in setOf(500, 502, 503, 504))
        status != null -> BridgeError(502, "upstream_client_error", "Nguồn trả về HTTP $status.")
        chain.any { it is UnknownHostException } -> BridgeError(502, "dns_failed", "Không phân giải được tên miền của nguồn.")
        chain.any { it is SSLException } -> BridgeError(502, "tls_failed", "Lỗi kết nối bảo mật TLS tới nguồn.")
        chain.any { it is SocketTimeoutException || it is java.io.InterruptedIOException && it.message == "timeout" } -> BridgeError(504, "source_timeout", "Nguồn phản hồi quá chậm (HTTP 504).", true)
        chain.any { it is SocketException } -> BridgeError(502, "network_error", "Lỗi kết nối mạng tới nguồn.", true)
        chain.any { it is IOException } -> BridgeError(502, "network_error", "Lỗi kết nối mạng tới nguồn.")
        else -> chain.filterIsInstance<FilterRequestException>().firstOrNull()?.error
            ?: BridgeError(502, "source_unavailable", "Không đọc được dữ liệu từ nguồn.")
    }
}

internal suspend fun <T> withTransientRetry(delayMs: Long = 300, block: suspend () -> T): T {
    val started = System.nanoTime()
    return try { block() } catch (e: Exception) {
        // Leave time in the 35-second IPC budget for the next bounded fetch.
        if (e is CancellationException || !classifyError(e).retryable ||
            TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started) > 6500) throw e
        delay(delayMs)
        block()
    }
}

// Sources whose parser directly forwards filter.minChapters to the upstream web endpoint.
internal val nativeMinChapterSources = setOf("NETTRUYENHE", "MEHENTAIVN")

internal fun normalizeSourceSuffix(input: String): String? {
    val value = input.trim().let { if (it.startsWith('?')) "/$it" else it }
    return value.takeIf { it.startsWith('/') && it.length <= 256 && it.all { c -> c.code in 33..126 } &&
        listOf("..", "\\", "://", "@", "#", "//").none(it::contains) }
}

internal fun applyListStartSuffix(url: HttpUrl, parserHost: String, suffix: String, replacePath: Boolean): HttpUrl {
    if (!url.host.equals(parserHost, ignoreCase = true)) return url
    val path = suffix.substringBefore('?')
    val builder = url.newBuilder()
    if (replacePath && path.isNotEmpty() && path != "/") builder.encodedPath(path)
    suffix.substringAfter('?', "").split('&').filter(String::isNotEmpty).forEach { param ->
        builder.setQueryParameter(param.substringBefore('='), param.substringAfter('=', ""))
    }
    return builder.build()
}
internal val nativeChapterPresets = listOf(50, 100, 200, 300, 400, 500)
internal fun supportsNativeMinChapters(sourceName: String) = sourceName in nativeMinChapterSources
private val truyenQQAdvancedPath = Regex("/tim-kiem-nang-cao/trang-[0-9]+\\.html")
internal fun rewriteMinChapterUrl(url: HttpUrl, minChapters: Int): HttpUrl =
    if (minChapters in nativeChapterPresets && url.isHttps && url.host == "truyenqqgo.com" && url.port == 443 &&
        truyenQQAdvancedPath.matches(url.encodedPath) && url.queryParameter("minchapter") == "0") {
        url.newBuilder().setQueryParameter("minchapter", minChapters.toString()).build()
    } else url

internal data class ListSessionKey(val source: String, val order: String, val filter: MangaListFilter, val minChapters: Int? = null, val generation: Long = 0)
internal class ListParserPool(private val limit: Int = 96) {
    class Entry(
        val parser: MangaParser,
        val firstPageSuffix: java.util.concurrent.atomic.AtomicBoolean = java.util.concurrent.atomic.AtomicBoolean(),
        val capture: ScopedListCaptureInterceptor = ScopedListCaptureInterceptor(),
    )
    private val entries = LinkedHashMap<ListSessionKey, Entry>(16, .75f, true)
    @Synchronized fun clear() = entries.clear()
    @Synchronized fun acquire(key: ListSessionKey, offset: Int, factory: (java.util.concurrent.atomic.AtomicBoolean) -> MangaParser): Entry {
        return acquireWithCapture(key, offset) { firstPageSuffix, _ -> factory(firstPageSuffix) }.first
    }
    @Synchronized fun acquireWithCapture(
        key: ListSessionKey,
        offset: Int,
        factory: (java.util.concurrent.atomic.AtomicBoolean, ScopedListCaptureInterceptor) -> MangaParser,
    ): Pair<Entry, Boolean> {
        if (offset > 0) entries[key]?.let { return it to true }
        val firstPageSuffix = java.util.concurrent.atomic.AtomicBoolean()
        val capture = ScopedListCaptureInterceptor()
        val created = Entry(factory(firstPageSuffix, capture), firstPageSuffix, capture).also {
            entries[key] = it
            if (entries.size > limit) entries.remove(entries.keys.first())
        }
        return created to false
    }
}

internal suspend fun invokePagedList(
    parser: MangaParser,
    offset: Int,
    pageIndex: Int?,
    usedSequentialEntry: Boolean,
    order: SortOrder,
    filter: MangaListFilter,
): List<Manga> {
    if (pageIndex == null || pageIndex <= 0 ||
        parser !is org.koitharu.kotatsu.parsers.core.PagedMangaParser
    ) {
        return parser.getList(offset, order, filter)
    }
    val paginator = runCatching {
        val fieldName = if (filter.query.isNullOrEmpty()) "paginator" else "searchPaginator"
        val f = org.koitharu.kotatsu.parsers.core.PagedMangaParser::class.java.getDeclaredField(fieldName)
        f.isAccessible = true
        f.get(parser) as? org.koitharu.kotatsu.parsers.util.Paginator
    }.getOrNull() ?: return parser.getList(offset, order, filter)
    val targetPage = paginator.firstPage + pageIndex
    val items = parser.getListPage(targetPage, order, filter)
    runCatching {
        val m = org.koitharu.kotatsu.parsers.util.Paginator::class.java.declaredMethods.firstOrNull {
            it.name == "onListReceived" || it.name.startsWith("onListReceived\$")
        }
        if (m != null) {
            m.isAccessible = true
            m.invoke(paginator, offset, targetPage, items.size)
        }
    }
    return items
}
internal class FilterOptionsCache(private val limit: Int = 64, ttlMs: Long = 600_000) {
    private val ttl = TimeUnit.MILLISECONDS.toNanos(ttlMs)
    private val entries = LinkedHashMap<String, Pair<Long, MangaListFilterOptions>>(16, .75f, true)
    @Synchronized fun clear() = entries.clear()
    @Synchronized fun get(source: String, now: Long = System.nanoTime()): MangaListFilterOptions? {
        val value = entries[source] ?: return null
        if (now - value.first < ttl) return value.second
        entries.remove(source)
        return null
    }
    @Synchronized fun put(source: String, options: MangaListFilterOptions, now: Long = System.nanoTime()) {
        entries[source] = now to options
        if (entries.size > limit) entries.remove(entries.keys.first())
    }
}

internal fun parseMangaDexTagsJson(text: String, source: ParserMangaSource): Set<MangaTag> {
    val data = Json.parseToJsonElement(text).jsonObject.getValue("data").jsonArray
    require(data.size in 1..1000)
    val uuid = Regex("[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}")
    return data.mapNotNull { row ->
        val entry = row as? JsonObject ?: return@mapNotNull null
        val key = (entry["id"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf(uuid::matches) ?: return@mapNotNull null
        val names = (entry["attributes"] as? JsonObject)?.get("name") as? JsonObject ?: return@mapNotNull null
        val title = sequenceOf(names["en"]).plus(names.values.asSequence()).filterIsInstance<JsonPrimitive>()
            .firstOrNull { it.isString && it.content.isNotBlank() && it.content.length <= 256 }?.content ?: return@mapNotNull null
        MangaTag(title = title, key = key, source = source)
    }.distinctBy { it.key }.toSet().also { require(it.isNotEmpty()) }
}

internal fun mangaDexFilterOptions(client: OkHttpClient, source: ParserMangaSource): MangaListFilterOptions {
    val limit = 2 * 1024 * 1024
    val request = Request.Builder().url("https://api.mangadex.org/manga/tag").build()
    val tags = client.newBuilder().followRedirects(false).followSslRedirects(false).build().newCall(request).execute().use { res ->
        if (!res.isSuccessful) throw UpstreamStatus(res.code)
        val data = res.body.byteStream().readNBytes(limit + 1)
        check(data.size <= limit)
        parseMangaDexTagsJson(data.toString(Charsets.UTF_8), source)
    }
    return MangaListFilterOptions(availableTags = tags,
        availableStates = setOf(MangaState.ONGOING, MangaState.FINISHED, MangaState.PAUSED, MangaState.ABANDONED),
        availableContentRating = ContentRating.entries.toSet(),
        availableDemographics = setOf(Demographic.SHOUNEN, Demographic.SHOUJO, Demographic.SEINEN, Demographic.JOSEI, Demographic.NONE),
        availableLocales = setOf(Locale.JAPANESE, Locale.KOREAN, Locale.CHINESE, Locale.ENGLISH, Locale.forLanguageTag("zh-HK")))
}


private fun normalizedTagTitle(value: String): String =
    java.text.Normalizer.normalize(value, java.text.Normalizer.Form.NFKC).trim().lowercase(java.util.Locale.ROOT)

internal fun catalogTag(tags: Iterable<MangaTag>, key: String, title: String?): MangaTag? {
    val valid = tags.filter { it.key.isNotBlank() && it.title.isNotBlank() }
    val name = title?.let(::normalizedTagTitle)
    return if (name.isNullOrEmpty()) valid.filter { it.key == key }.distinctBy { normalizedTagTitle(it.title) }.singleOrNull()
    else valid.firstOrNull { it.key == key && normalizedTagTitle(it.title) == name }
        ?: valid.filter { normalizedTagTitle(it.title) == name }.distinctBy { it.key }.singleOrNull()
}

internal fun needsDetailTagRepair(tags: Iterable<MangaTag>): Boolean =
    tags.any { it.key.isBlank() } || tags.groupBy { it.key }.values.any { group ->
        group.map { normalizedTagTitle(it.title) }.distinct().size > 1
    }

internal fun repairDetailTags(tags: Iterable<MangaTag>, catalog: Iterable<MangaTag>): List<MangaTag> {
    val collisions = tags.groupBy { it.key }.filterValues { group ->
        group.map { normalizedTagTitle(it.title) }.distinct().size > 1
    }.keys
    return tags.filter { it.title.isNotBlank() }.map { tag ->
        if (tag.key.isBlank() || tag.key in collisions) {
            catalogTag(catalog, tag.key, tag.title) ?: MangaTag(key = "", title = tag.title, source = tag.source)
        } else tag
    }.distinctBy { it.key to normalizedTagTitle(it.title) }
}

private val genericFormatTags = setOf(
    "manga", "manhwa", "manhua", "webtoon", "comic", "comics", "one shot", "oneshot",
    "doujinshi", "full color", "truyen mau", "long strip", "official colored", "adaptation",
    "18", "18+", "nsfw", "series"
)

internal fun normalizeSimilarityKey(value: String): String =
    java.text.Normalizer.normalize(value, java.text.Normalizer.Form.NFKD)
        .replace(Regex("\\p{Mn}+"), "")
        .replace('đ', 'd').replace('Đ', 'D')
        .lowercase(Locale.ROOT)
        .replace(Regex("[^a-z0-9]+"), " ")
        .trim()

internal fun similarityTagWeight(title: String): Double {
    val norm = normalizeSimilarityKey(title)
    return if (norm.isEmpty() || norm in genericFormatTags) 0.35 else 1.6
}

internal fun selectSimilarTags(seedTags: List<Pair<String, String>>, catalog: Iterable<MangaTag>): List<MangaTag> {
    val available = catalog.filter { it.key.isNotBlank() && it.title.isNotBlank() }.distinctBy { it.key }
    if (available.isEmpty()) return emptyList()
    return seedTags.asSequence()
        .mapNotNull { (key, title) ->
            catalogTag(available, key, title)
                ?: available.firstOrNull { normalizeSimilarityKey(it.title) == normalizeSimilarityKey(title) && title.isNotBlank() }
        }
        .distinctBy { it.key }
        .sortedByDescending { similarityTagWeight(it.title) }
        .toList()
}

internal data class RelatedCandidate(
    val source: String,
    val manga: Manga,
    val directRelated: Boolean = false,
    val authorHit: Boolean = false,
    val communityScore: Double = 0.0,
)

internal data class RankedRelated(
    val source: String,
    val manga: Manga,
    val score: Double,
    val reason: String,
)

internal fun selectAlternativeQueries(primary: String, altTitles: List<String>, targetLocale: String): List<String> {
    val cleanPrimary = primary.trim()
    if (cleanPrimary.isEmpty()) return emptyList()
    val distinctAlts = altTitles.map(String::trim)
        .filter { it.length in 2..200 && !it.equals(cleanPrimary, ignoreCase = true) && normalizeSimilarityKey(it) != normalizeSimilarityKey(cleanPrimary) }
        .distinctBy(::normalizeSimilarityKey)
    if (distinctAlts.isEmpty()) return listOf(cleanPrimary)
    fun hasVietnameseDiacritics(s: String) = s.any { it in "ăâđêôơưĂÂĐÊÔƠƯáàảãạấầẩẫậắằẳẵặéèẻẽẹếềểễệíìỉĩịóòỏõọốồổỗộớờởỡợúùủũụứừửữựýỳỷỹỵ" }
    fun hasCjk(s: String) = s.any { Character.UnicodeBlock.of(it) in setOf(
        Character.UnicodeBlock.CJK_UNIFIED_IDEOGRAPHS,
        Character.UnicodeBlock.HIRAGANA,
        Character.UnicodeBlock.KATAKANA,
        Character.UnicodeBlock.HANGUL_SYLLABLES,
    ) }
    val loc = primarySourceLocale(targetLocale)
    val bestAlt = when (loc) {
        "vi" -> distinctAlts.firstOrNull(::hasVietnameseDiacritics) ?: distinctAlts.firstOrNull { !hasCjk(it) }
        "ja", "ko" -> distinctAlts.firstOrNull(::hasCjk) ?: distinctAlts.firstOrNull { !hasVietnameseDiacritics(it) }
        else -> distinctAlts.firstOrNull { !hasVietnameseDiacritics(it) && !hasCjk(it) } ?: distinctAlts.firstOrNull()
    } ?: distinctAlts.first()
    return listOf(cleanPrimary, bestAlt).distinct()
}

internal data class AlternativeCandidate(
    val source: String,
    val manga: Manga,
    val matchScore: Double,
    val chaptersCount: Int? = manga.chapters?.size,
    val coverMatch: Boolean = false,
    val sourceQuality: Double = 0.55,
)

internal fun sortAlternativeCandidates(
    items: List<AlternativeCandidate>,
    sortOrder: String = "BEST_MATCH",
    referenceChapters: Int? = null,
): List<AlternativeCandidate> = when (sortOrder.uppercase(Locale.ROOT)) {
    "MOST_CHAPTERS" -> items.sortedWith(
        compareByDescending<AlternativeCandidate> { it.chaptersCount ?: -1 }
            .thenByDescending { it.coverMatch }
            .thenByDescending { it.matchScore }
            .thenByDescending { it.sourceQuality }
    )
    "CLOSEST_CHAPTER_COUNT" -> {
        val target = referenceChapters?.takeIf { it > 0 }
        if (target == null) items.sortedByDescending { it.matchScore }
        else items.sortedWith(
            compareBy<AlternativeCandidate> { it.chaptersCount?.let { c -> kotlin.math.abs(c - target) } ?: Int.MAX_VALUE }
                .thenByDescending { it.coverMatch }
                .thenByDescending { it.matchScore }
                .thenByDescending { it.sourceQuality }
        )
    }
    else -> items.sortedWith(
        compareByDescending<AlternativeCandidate> {
            it.matchScore + (if (it.coverMatch) 0.16 else 0.0) + (it.sourceQuality - 0.5) * 0.08 +
                (if ((it.chaptersCount ?: 0) > 0) 0.03 else 0.0)
        }.thenByDescending { it.chaptersCount ?: -1 }
    )
}

internal fun rankRelatedCandidates(
    seedId: Long,
    seedSource: String,
    seedTitle: String,
    seedAltTitles: List<String>,
    seedAuthors: Set<String>,
    seedTags: List<Pair<String, String>>,
    seedAdult: Boolean,
    excludeKeys: Set<String>,
    candidates: List<RelatedCandidate>,
    sourceQuality: (String) -> Double = { 0.55 },
): List<RankedRelated> {
    val seedNormTitle = normalizeSimilarityKey(seedTitle)
    val seedAuthorNorms = seedAuthors.map(::normalizeSimilarityKey).filter(String::isNotEmpty).toSet()
    val seedTagNorms = seedTags.map { (k, t) -> k to normalizeSimilarityKey(t) }.filter { it.second.isNotEmpty() || it.first.isNotBlank() }
    val seedWords = (listOf(seedTitle) + seedAltTitles.take(4))
        .flatMap { normalizeSimilarityKey(it).split(' ') }
        .filter { it.length >= 3 }
        .toSet()

    val merged = LinkedHashMap<String, RelatedCandidate>()
    for (c in candidates) {
        val idKey = "${c.source}:${c.manga.id}"
        if ((c.source == seedSource && c.manga.id == seedId) || idKey in excludeKeys) continue
        val prev = merged[idKey]
        merged[idKey] = if (prev == null) c else prev.copy(
            directRelated = prev.directRelated || c.directRelated,
            authorHit = prev.authorHit || c.authorHit,
            communityScore = maxOf(prev.communityScore, c.communityScore),
            manga = if (prev.manga.tags.size >= c.manga.tags.size) prev.manga else c.manga,
        )
    }

    val scored = merged.values.mapNotNull { c ->
        val m = c.manga
        val candNormTitle = normalizeSimilarityKey(m.title)
        if (c.source == seedSource && candNormTitle.isNotEmpty() && candNormTitle == seedNormTitle) return@mapNotNull null
        val candTagTitles = m.tags.map { normalizeSimilarityKey(it.title) }.filter(String::isNotEmpty).toSet()
        val candTagKeys = if (c.source == seedSource) m.tags.map { it.key }.filter(String::isNotBlank).toSet() else emptySet()
        var matchedTags = 0
        var weightedTagScore = 0.0
        for ((key, normTitle) in seedTagNorms) {
            val matched = (normTitle.isNotEmpty() && normTitle in candTagTitles) || (key.isNotBlank() && key in candTagKeys)
            if (matched) {
                matchedTags++
                weightedTagScore += similarityTagWeight(normTitle)
            }
        }
        val candAuthors = m.authors.map(::normalizeSimilarityKey).filter(String::isNotEmpty).toSet()
        val authorOverlap = c.authorHit || (seedAuthorNorms.isNotEmpty() && candAuthors.any { it in seedAuthorNorms })
        val candWords = (listOf(m.title) + m.altTitles.take(4)).flatMap { normalizeSimilarityKey(it).split(' ') }.filter { it.length >= 3 }.toSet()
        val wordOverlap = if (seedWords.isNotEmpty() && candWords.isNotEmpty()) {
            seedWords.count { it in candWords }.toDouble() / minOf(seedWords.size, 6)
        } else 0.0
        val titleScore = maxOf(
            wordOverlap * 1.6,
            (listOf(seedTitle) + seedAltTitles.take(3)).maxOfOrNull { q -> titleMatch(q, m.title) }?.times(1.4) ?: 0.0
        )
        var score = 0.0
        if (c.directRelated) score += 5.0
        if (c.communityScore > 0.0) score += 3.8 + c.communityScore.coerceAtMost(2.5)
        if (authorOverlap) score += 3.2
        if (matchedTags > 0) score += matchedTags * 0.85 + weightedTagScore * 0.9
        score += titleScore
        val candAdult = m.contentRating == ContentRating.ADULT
        if (seedAdult && candAdult) score += 0.6
        else if (!seedAdult && candAdult) score -= 1.8
        if (c.source == seedSource) score += 0.25
        score += (sourceQuality(c.source) - 0.5) * 0.35
        if (!c.directRelated && c.communityScore <= 0.0 && !authorOverlap && matchedTags == 0 && titleScore < 0.35 && score < 0.35) {
            score += 0.3
        }
        val reason = when {
            c.directRelated -> "Liên quan trực tiếp"
            c.communityScore > 0.0 && matchedTags > 0 -> "Cộng đồng · Trùng $matchedTags thể loại"
            c.communityScore > 0.0 -> "Cộng đồng gợi ý"
            authorOverlap -> "Cùng tác giả"
            matchedTags > 0 -> "Trùng $matchedTags thể loại"
            else -> "Gợi ý tương đồng"
        }
        RankedRelated(c.source, m, score, reason)
    }

    // Deduplicate identical titles across mirror sources, keeping highest score (preferring seed source on tie)
    val byTitle = LinkedHashMap<String, RankedRelated>()
    for (item in scored.sortedWith(
        compareByDescending<RankedRelated> { it.score }
            .thenByDescending { it.source == seedSource }
            .thenByDescending { sourceQuality(it.source) }
            .thenBy { it.manga.title }
    )) {
        val titleKey = normalizeSimilarityKey(item.manga.title).ifEmpty { "${item.source}:${item.manga.id}" }
        byTitle.putIfAbsent(titleKey, item)
    }
    return byTitle.values.take(24)
}
