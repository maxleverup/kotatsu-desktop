// parser-bridge/src/main/kotlin/desktop/kotatsu/BridgeServer.kt
// Kotlin / authenticated loopback IPC / JVM 17 / Windows
package desktop.kotatsu

import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress
import java.security.MessageDigest
import java.nio.ByteBuffer
import java.util.concurrent.*
import java.util.concurrent.atomic.AtomicReference
import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.koitharu.kotatsu.parsers.model.ParserMangaSource
import org.koitharu.kotatsu.reader.domain.erase.PageResolution
import org.koitharu.kotatsu.reader.domain.erase.SourceRegion
import kotlinx.serialization.json.*
import okhttp3.OkHttpClient
import kotlinx.coroutines.runBlocking
import org.koitharu.kotatsu.parsers.model.Manga
import org.koitharu.kotatsu.parsers.model.*
import org.koitharu.kotatsu.parsers.MangaParser

private fun HttpExchange.send(status: Int, payload: JsonElement) {
    val bytes = payload.toString().toByteArray(Charsets.UTF_8)
    responseHeaders.set("Content-Type", "application/json; charset=utf-8")
    responseHeaders.set("Cache-Control", "no-store")
    responseHeaders.set("X-Content-Type-Options", "nosniff")
    sendResponseHeaders(status, bytes.size.toLong())
    responseBody.use { it.write(bytes) }
}

private class Handles<T>(private val limit: Int) {
    private val entries = LinkedHashMap<String, Pair<String,T>>(16, .75f, true)
    @Synchronized fun issue(source: String, value: T): String {
        val key = java.util.UUID.randomUUID().toString()
        entries[key] = source to value
        if (entries.size > limit) entries.remove(entries.keys.first())
        return key
    }
    @Synchronized fun get(key: String): Pair<String,T>? = entries[key]
}

private fun problem(code: String, verifyUrl: String? = null, source: String? = null) = buildJsonObject {
    put("error", code)
    verifyUrl?.let { put("verifyUrl", it) }
    source?.let { put("source", it) }
}
private fun HttpExchange.sendError(e: Exception, verifyFallback: String? = null, source: String? = null) {
    if (responseCode != -1) return
    val err = classifyError(e)
    send(err.status, buildJsonObject {
        put("error", err.code)
        put("message", err.message)
        if (err.status in setOf(401, 403, 503)) {
            blockedUrlFrom(e, verifyFallback)?.let { put("verifyUrl", it) }
        }
        source?.let { put("source", it) }
    })
}

private class PageCache<T>(
    private val maxEntries: Int = 80,
    private val maxBytes: Long = 120L * 1024 * 1024,
    private val sizeOf: (T) -> Int,
) {
    private val entries = LinkedHashMap<String, T>(16, .75f, true)
    private var bytes = 0L
    @Synchronized operator fun get(key: String): T? = entries[key]
    @Synchronized operator fun set(key: String, value: T) {
        entries.put(key, value)?.let { bytes -= sizeOf(it) }
        bytes += sizeOf(value)
        while (entries.size > maxEntries || bytes > maxBytes) {
            val iterator = entries.entries.iterator()
            bytes -= sizeOf(iterator.next().value)
            iterator.remove()
        }
    }
    @Synchronized fun clear() { entries.clear(); bytes = 0L }
}

private val imageTypes = setOf("image/png", "image/jpeg", "image/webp", "image/gif", "image/avif")
private fun rect(value: SourceRegion) = buildJsonObject {
    put("left", value.left); put("top", value.top); put("right", value.right); put("bottom", value.bottom)
}

private fun HttpExchange.readObject(limit: Int = 8192): JsonObject {
    val bytes = requestBody.readNBytes(limit + 1)
    require(bytes.size <= limit)
    return Json.parseToJsonElement(bytes.toString(Charsets.UTF_8)).jsonObject
}

private fun JsonObject.stringList(key: String, limit: Int): List<String> = this[key]?.jsonArray
    ?.also { require(it.size <= limit) }
    ?.map { element -> element.jsonPrimitive.content.also { require(element.jsonPrimitive.isString && it.length in 1..80) } }
    ?.distinct().orEmpty()

private fun descriptionText(html: String): String {
    val body = org.jsoup.Jsoup.parseBodyFragment(html).body()
    body.select("script,style,template").remove()
    body.select("br,p,div,li").forEach { it.after(org.jsoup.nodes.TextNode("\n")) }
    return body.wholeText().lineSequence().map { it.trim().replace(Regex("[\\t ]+"), " ") }
        .filter { it.isNotEmpty() }.joinToString("\n\n")
}

private fun isPublicAddress(address: java.net.InetAddress): Boolean = isPublicIpAddress(address)

private fun expiringPool(core: Int, max: Int, queueCapacity: Int): ThreadPoolExecutor =
    ThreadPoolExecutor(core, max, 30L, TimeUnit.SECONDS, ArrayBlockingQueue(queueCapacity)).apply {
        allowCoreThreadTimeOut(true)
    }

fun main(args: Array<String>) {
    require(args.size == 2 && args[0] == "--port") { "Usage: --port PORT" }
    val port = args[1].toInt().also { require(it in 0..65535) }
    val token = requireNotNull(System.getenv("KOTATSU_BRIDGE_TOKEN"))
    require(token.matches(Regex("[0-9a-fA-F]{64}"))) { "Invalid bridge token format" }
    val key = token.toByteArray(Charsets.US_ASCII)
    val domainState = AtomicReference(DomainSnapshot())
    lateinit var context: DesktopMangaLoaderContext
    val capabilityCache = ParserCapabilityCache()
    val sourceScores = SourceScoreTracker()
    lateinit var mirrorSwitcher: DesktopMirrorSwitcher
    val dohDns = CachingDohDns(preferSystemDnsFirst = false)
    val cookieJar = DesktopCookieJar()
    val verifiedUserAgents = VerifiedUserAgentStore()
    val lastBlockedUrlBySource = ConcurrentHashMap<String, String>()
    val wvPort = System.getenv("KOTATSU_WEBVIEW_FETCH_PORT")?.toIntOrNull()?.takeIf { it in 1..65535 }
    val wvToken = System.getenv("KOTATSU_WEBVIEW_FETCH_TOKEN")?.takeIf { it.matches(Regex("[0-9a-fA-F]{64}")) }
    val webViewFetchClient = if (wvPort != null && wvToken != null) WebViewFetchClient(wvPort, wvToken) else null
    val qaMeHentaiBase = if (System.getenv("KOTATSU_QA_ALLOW_LOOPBACK_SOURCE") == "1") {
        System.getenv("KOTATSU_QA_MEHENTAIVN_URL")?.trim()?.takeIf { it.startsWith("http://127.0.0.1:") }?.toHttpUrlOrNull()
    } else null
    val cacheBaseDir = System.getenv("KOTATSU_PROFILE_DIR")?.trim()?.takeIf { it.isNotEmpty() }?.let { java.io.File(it) }
        ?: System.getenv("LOCALAPPDATA")?.trim()?.takeIf { it.isNotEmpty() }?.let { java.io.File(it, "app.kotatsu.desktop") }
        ?: java.io.File(System.getProperty("java.io.tmpdir"), "kotatsu-bridge-cache")
    val httpCacheDir = java.io.File(cacheBaseDir, "http-cache").apply { runCatching { mkdirs() } }
    val httpCache = runCatching { okhttp3.Cache(httpCacheDir, 64L * 1024 * 1024) }.getOrElse {
        runCatching {
            okhttp3.Cache(java.io.File(System.getProperty("java.io.tmpdir"), "kotatsu-bridge-http-cache-$port"), 32L * 1024 * 1024)
        }.getOrNull()
    }
    val client = OkHttpClient.Builder()
        .cookieJar(cookieJar)
        .applyUpstreamSslBypass()
        .apply { if (httpCache != null) cache(httpCache) }
        .addInterceptor(RateLimitInterceptor())
        .apply {
            if (qaMeHentaiBase != null) {
                addInterceptor { chain ->
                    val orig = chain.request()
                    val rewritten = if (orig.url.host.equals("www.hentaivnx.autos", ignoreCase = true)) {
                        orig.newBuilder().url(
                            orig.url.newBuilder()
                                .scheme(qaMeHentaiBase.scheme)
                                .host(qaMeHentaiBase.host)
                                .port(qaMeHentaiBase.port)
                                .build()
                        ).build()
                    } else orig
                    chain.proceed(rewritten)
                }
            }
        }
        .addInterceptor(
            CommonHeadersInterceptor(
                contextProvider = { context.withDomains(mirrorSwitcher.effectiveDomains(domainState.get())) },
                verifiedUserAgents = verifiedUserAgents,
                lastBlockedUrlBySource = lastBlockedUrlBySource,
            )
        )
        .addInterceptor(WebViewFallbackInterceptor(webViewFetchClient, verifiedUserAgents))
        .addNetworkInterceptor(CacheLimitInterceptor())
        .proxySelector(object : java.net.ProxySelector() {
            override fun select(uri: java.net.URI): List<java.net.Proxy> {
                val proxies = getDefault()?.select(uri) ?: listOf(java.net.Proxy.NO_PROXY)
                check(proxies.firstOrNull() == java.net.Proxy.NO_PROXY) { "Configured proxy is not supported by this connector" }
                return listOf(java.net.Proxy.NO_PROXY)
            }
            override fun connectFailed(uri: java.net.URI, address: java.net.SocketAddress, error: java.io.IOException) {
                getDefault()?.connectFailed(uri, address, error)
            }
        })
        .dns(dohDns)
        .addNetworkInterceptor { chain ->
            val request = chain.request()
            check(request.url.scheme == "https" || request.url.scheme == "http")
            chain.proceed(request)
        }
        .dispatcher(Dispatcher().apply { maxRequests = 96; maxRequestsPerHost = 16 })
        .connectionPool(ConnectionPool(36, 5, TimeUnit.MINUTES))
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(18, TimeUnit.SECONDS)
        .callTimeout(25, TimeUnit.SECONDS)
        .build()
    val mirrorProbeClient = client.newBuilder()
        .addInterceptor { chain ->
            chain.proceed(chain.request().newBuilder().header("X-Skip-Webview-Fallback", "1").build())
        }
        .connectTimeout(3, TimeUnit.SECONDS)
        .readTimeout(3, TimeUnit.SECONDS)
        .callTimeout(4, TimeUnit.SECONDS)
        .build()
    mirrorSwitcher = DesktopMirrorSwitcher(mirrorProbeClient, capabilityCache)
    val communitySimilar = CommunitySimilarClient(client)
    val publicCovers = client.newBuilder().followRedirects(false).followSslRedirects(false)
        .addInterceptor { chain -> chain.proceed(chain.request().newBuilder().header("X-Webview-Resource", "image").build()) }
        .cookieJar(okhttp3.CookieJar.NO_COOKIES).build()
    val coverClient = client.newBuilder()
        .addInterceptor { chain -> chain.proceed(chain.request().newBuilder().header("X-Webview-Resource", "image").build()) }
        .connectTimeout(5, TimeUnit.SECONDS)
        .readTimeout(10, TimeUnit.SECONDS)
        .callTimeout(12, TimeUnit.SECONDS)
        .build()
    val hashCoverClient = client.newBuilder().followRedirects(false).followSslRedirects(false)
        .addInterceptor { chain ->
            chain.proceed(
                chain.request().newBuilder()
                    .header("X-Webview-Resource", "image")
                    .header("X-Skip-Webview-Fallback", "1")
                    .build()
            )
        }
        .connectTimeout(2500, TimeUnit.MILLISECONDS)
        .readTimeout(3000, TimeUnit.MILLISECONDS)
        .callTimeout(3500, TimeUnit.MILLISECONDS)
        .build()
    val coverStore = Handles<String>(6000)
    data class RawCover(val bytes: ByteArray, val mime: String)
    val coverCache = PageCache<RawCover>(maxEntries = 240, maxBytes = 24L * 1024 * 1024) { it.bytes.size }
    val faviconCache = PageCache<RawCover>(maxEntries = 300, maxBytes = 6L * 1024 * 1024) { it.bytes.size }
    val fetchingFavicons = ConcurrentHashMap<String, CompletableFuture<RawCover>>()
    val faviconMissing = ConcurrentHashMap<String, Long>()
    val coverHashes = java.util.Collections.synchronizedMap(object : LinkedHashMap<String, Long>(64, .75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Long>?) = size > 600
    })
    val fetchingCovers = ConcurrentHashMap<String, CompletableFuture<RawCover>>()
    fun publicCover(raw: String): okhttp3.HttpUrl? {
        val uri = runCatching { java.net.URI(raw) }.getOrNull() ?: return null
        val allowedPort = uri.port in setOf(-1, 80, 443) ||
            (qaMeHentaiBase != null && uri.host == qaMeHentaiBase.host && uri.port == qaMeHentaiBase.port)
        if (uri.host == null || uri.rawUserInfo != null || !allowedPort ||
            uri.scheme?.lowercase() !in setOf("http", "https")) return null
        return runCatching { okhttp3.Request.Builder().url(raw).build().url }.getOrNull()
    }
    fun <T> coalesce(key: String, pending: ConcurrentHashMap<String, CompletableFuture<T>>, load: () -> T): T {
        val flight = CompletableFuture<T>()
        pending.putIfAbsent(key, flight)?.let {
            return try { it.get() } catch (e: ExecutionException) { throw e.cause ?: e }
        }
        try {
            return load().also { flight.complete(it) }
        } catch (e: Throwable) {
            flight.completeExceptionally(e)
            throw e
        } finally { pending.remove(key, flight) }
    }
    fun fetchPublicCoverBytes(sourceName: String, raw: String): RawCover {
        val cacheKey = "pub:$sourceName:$raw"
        coverCache[cacheKey]?.let { return it }
        return coalesce(cacheKey, fetchingCovers) {
            coverCache[cacheKey]?.let { return@coalesce it }
            var url = requireNotNull(publicCover(raw))
            val source = context.parsers.findSource(sourceName)
            repeat(4) { hop ->
                val request = okhttp3.Request.Builder()
                    .url(url)
                    .apply { if (source != null) tag(org.koitharu.kotatsu.parsers.model.MangaSource::class.java, source) }
                    .build()
                publicCovers.newCall(request).execute().use { response ->
                    if (response.code == 403 || response.header("cf-mitigated").equals("challenge", true)) throw ProtectedSourceException(raw)
                    if (response.code in setOf(301, 302, 303, 307, 308)) {
                        check(hop < 3)
                        val next = url.resolve(requireNotNull(response.header("Location")))
                        url = requireNotNull(next?.takeIf { it.username.isEmpty() && it.password.isEmpty() }
                            ?.let { publicCover(it.toString()) })
                    } else {
                        if (response.code in setOf(404, 410)) throw UnavailableCover("cover_missing")
                        if (!response.isSuccessful) throw UpstreamStatus(response.code)
                        val declared = response.body.contentType()?.let { "${it.type}/${it.subtype}" }
                        val limit = 5 * 1024 * 1024
                        val data = response.body.byteStream().readNBytes(limit + 1)
                        if (data.size > limit) throw UnavailableCover("cover_unrecognized")
                        val media = sniffCoverMime(declared, data) ?: throw UnavailableCover(unavailableCoverCode(declared))
                        return@coalesce RawCover(data, media).also { coverCache[cacheKey] = it }
                    }
                }
            }
            throw UnavailableCover("cover_unrecognized")
        }
    }
    fun fetchSourceCoverBytes(sourceName: String, raw: String): RawCover {
        val cacheKey = "src:$sourceName:$raw"
        coverCache[cacheKey]?.let { return it }
        return coalesce(cacheKey, fetchingCovers) {
            coverCache[cacheKey]?.let { return@coalesce it }
            val source = context.parsers.findSource(sourceName) ?: throw NoSuchElementException()
            fun tryCall(targetUrl: String, referer: String? = null): Result<RawCover> {
                val request = okhttp3.Request.Builder()
                    .url(targetUrl)
                    .tag(org.koitharu.kotatsu.parsers.model.MangaSource::class.java, source)
                    .apply { if (referer != null) header("Referer", referer) }
                    .build()
                return coverClient.newCall(request).execute().use { response ->
                    if (response.code == 403 || response.header("cf-mitigated").equals("challenge", true)) {
                        return@use Result.failure(ProtectedSourceException(targetUrl))
                    }
                    if (response.code in setOf(404, 410)) {
                        return@use Result.failure(UnavailableCover("cover_missing"))
                    }
                    if (!response.isSuccessful) {
                        return@use Result.failure(UpstreamStatus(response.code))
                    }
                    val declared = response.body.contentType()?.let { "${it.type}/${it.subtype}" }
                    val data = response.body.byteStream().readNBytes(20 * 1024 * 1024 + 1)
                    check(data.size <= 20 * 1024 * 1024)
                    val media = sniffCoverMime(declared, data) ?: return@use Result.failure(UnavailableCover(unavailableCoverCode(declared)))
                    Result.success(RawCover(data, media))
                }
            }
            val first = tryCall(raw)
            first.getOrNull()?.let { return@coalesce it.also { coverCache[cacheKey] = it } }
            val firstErr = first.exceptionOrNull()!!
            if (sourceName == "TRUYENQQ" && (firstErr is ProtectedSourceException || (firstErr as? UnavailableCover)?.message == "cover_missing")) {
                val candidates = buildList {
                    add(raw to "https://truyenqqko.com/")
                    add(raw to "https://truyenqqgo.com/")
                    if ((firstErr as? UnavailableCover)?.message == "cover_missing") {
                        val parsed = runCatching { okhttp3.Request.Builder().url(raw).build().url }.getOrNull()
                        if (parsed != null && parsed.host.lowercase() in setOf("i178.hinhhinh.com", "i178.truyenvua.com", "111.tintruyen.net")) {
                            val alt = parsed.newBuilder().host("i.hinhhinh.com").build().toString()
                            add(alt to "https://truyenqqko.com/")
                            add(alt to "https://truyenqqgo.com/")
                        }
                    }
                }
                for ((candidateUrl, referer) in candidates) {
                    val attempt = tryCall(candidateUrl, referer)
                    attempt.getOrNull()?.let { return@coalesce it.also { coverCache[cacheKey] = it } }
                }
            }
            throw firstErr
        }
    }
    fun fetchHashCoverBytes(sourceName: String, raw: String): RawCover {
        coverCache["src:$sourceName:$raw"]?.let { return it }
        val cacheKey = "pub:$sourceName:$raw"
        coverCache[cacheKey]?.let { return it }
        return coalesce("hash:$cacheKey", fetchingCovers) {
            coverCache["src:$sourceName:$raw"]?.let { return@coalesce it }
            coverCache[cacheKey]?.let { return@coalesce it }
            var url = requireNotNull(publicCover(raw))
            val source = context.parsers.findSource(sourceName)
            repeat(4) { hop ->
                val request = okhttp3.Request.Builder()
                    .url(url)
                    .apply { if (source != null) tag(org.koitharu.kotatsu.parsers.model.MangaSource::class.java, source) }
                    .build()
                hashCoverClient.newCall(request).execute().use { response ->
                    if (response.code == 403 || response.header("cf-mitigated").equals("challenge", true)) throw ProtectedSourceException(raw)
                    if (response.code in setOf(301, 302, 303, 307, 308)) {
                        check(hop < 3)
                        val next = url.resolve(requireNotNull(response.header("Location")))
                        url = requireNotNull(next?.takeIf { it.username.isEmpty() && it.password.isEmpty() }
                            ?.let { publicCover(it.toString()) })
                    } else {
                        if (response.code in setOf(404, 410)) throw UnavailableCover("cover_missing")
                        if (!response.isSuccessful) throw UpstreamStatus(response.code)
                        val declared = response.body.contentType()?.let { "${it.type}/${it.subtype}" }
                        val limit = 5 * 1024 * 1024
                        val data = response.body.byteStream().readNBytes(limit + 1)
                        if (data.size > limit) throw UnavailableCover("cover_unrecognized")
                        val media = sniffCoverMime(declared, data) ?: throw UnavailableCover(unavailableCoverCode(declared))
                        return@coalesce RawCover(data, media).also { coverCache[cacheKey] = it }
                    }
                }
            }
            throw UnavailableCover("cover_unrecognized")
        }
    }
    fun computeCoverHash(sourceName: String, raw: String): Long? {
        coverHashes[raw]?.let { return it }
        val cover = fetchHashCoverBytes(sourceName, raw)
        return CoverHash.compute(cover.bytes)?.also { coverHashes[raw] = it }
    }
    fun writeCoverResponse(exchange: HttpExchange, cover: RawCover) {
        exchange.responseHeaders.set("Content-Type", cover.mime)
        exchange.responseHeaders.set("X-Content-Type-Options", "nosniff")
        exchange.sendResponseHeaders(200, cover.bytes.size.toLong())
        exchange.responseBody.use { it.write(cover.bytes) }
    }
    context = DesktopMangaLoaderContext(client)
    val listParsers = ListParserPool()
    val filterOptions = FilterOptionsCache()
    suspend fun loadOptions(source: ParserMangaSource, parser: MangaParser, snapshot: DomainSnapshot): MangaListFilterOptions {
        val key = "${snapshot.generation}:${source.name}"
        filterOptions.get(key)?.let { return it }
        val options = if (source.name == "MANGADEX" && source.name !in snapshot.domains) mangaDexFilterOptions(client, source)
            else withTransientRetry { parser.getFilterOptions() }
        filterOptions.put(key, options)
        return options
    }
    val searchContext = DesktopMangaLoaderContext(client.newBuilder()
        .addInterceptor { chain -> chain.proceed(chain.request().newBuilder().header("X-Skip-Webview-Fallback", "1").build()) }
        .connectTimeout(4, TimeUnit.SECONDS)
        .readTimeout(5, TimeUnit.SECONDS)
        .callTimeout(6, TimeUnit.SECONDS)
        .build())
    val savedCovers = java.util.Collections.synchronizedMap(object : LinkedHashMap<String, String>(16, .75f, true) { override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, String>?) = size > 10000 })
    val mangaStore = Handles<org.koitharu.kotatsu.parsers.model.Manga>(10000)
    val chapterStore = Handles<org.koitharu.kotatsu.parsers.model.MangaChapter>(20000)
    val pageStore = Handles<org.koitharu.kotatsu.parsers.model.MangaPage>(20000)
    val imageStore = Handles<String>(50000)
    val server = HttpServer.create(InetSocketAddress("127.0.0.1", port), 256)
    val workers = ThreadPoolExecutor(32, 32, 30L, TimeUnit.SECONDS, LinkedBlockingQueue(512)).apply { allowCoreThreadTimeOut(true) }
    val searchWorkers = expiringPool(10, 10, 40)
    val alternativesWorkers = expiringPool(16, 16, 64)
    val countWorkers = expiringPool(8, 8, 64)
    val countPermit = Semaphore(4)
    val countContext = DesktopMangaLoaderContext(client.newBuilder()
        .addInterceptor { chain -> chain.proceed(chain.request().newBuilder().header("X-Skip-Webview-Fallback", "1").build()) }
        .connectTimeout(3, TimeUnit.SECONDS).readTimeout(4, TimeUnit.SECONDS).callTimeout(5, TimeUnit.SECONDS).build())
    val chapterCounts = ChapterCountCache(limit = 6_000, ttlNanos = TimeUnit.MINUTES.toNanos(60))
    fun captureContext(base: DesktopMangaLoaderContext, interceptor: ScopedListCaptureInterceptor) =
        DesktopMangaLoaderContext(base.httpClient.newBuilder().addInterceptor(interceptor).build(), base.domainOverrides)
    fun recordCapturedCounts(sourceName: String, items: Collection<Manga>, captured: List<CapturedListResponse>) {
        if (items.isEmpty() || captured.isEmpty()) return
        val extracted = ListResponseChapterExtractor.extractCounts(items as? List<Manga> ?: items.toList(), captured)
        extracted.forEach { (id, count) -> chapterCounts.put(sourceName, id, count) }
    }
    fun <T : Collection<Manga>> captureListCounts(
        sourceName: String,
        base: DesktopMangaLoaderContext,
        block: (DesktopMangaLoaderContext) -> T,
    ): T {
        val interceptor = ScopedListCaptureInterceptor()
        val result = block(captureContext(base, interceptor))
        recordCapturedCounts(sourceName, result, interceptor.captured.toList())
        return result
    }
    val countBlocked = ConcurrentHashMap.newKeySet<String>()
    val prefetchWorkers = expiringPool(6, 6, 64)
    val searchPermit = Semaphore(2)
    val globalSearchPermit = Semaphore(1)
    val suggestPermit = Semaphore(2)
    val suggestGeneration = java.util.concurrent.atomic.AtomicInteger(0)
    val probePermit = Semaphore(1)
    val discoverContext = DesktopMangaLoaderContext(client.newBuilder()
        .addInterceptor { chain -> chain.proceed(chain.request().newBuilder().header("X-Skip-Webview-Fallback", "1").build()) }
        .connectTimeout(3, TimeUnit.SECONDS)
        .readTimeout(4, TimeUnit.SECONDS)
        .callTimeout(4500, TimeUnit.MILLISECONDS)
        .build())
    val discoverEngine = DiscoverEngine(
        context = context,
        fetchContext = discoverContext,
        mirrorSwitcher = mirrorSwitcher,
        communitySimilar = communitySimilar,
        captureListCounts = { srcName, ctx, fn -> captureListCounts(srcName, ctx, fn) },
        loadOptions = ::loadOptions,
    )
    fun mangaJson(name: String, manga: Manga, score: Double? = null, coverMatch: Boolean? = null, explicitCount: Int? = null) = buildJsonObject {
        put("mangaHandle", mangaStore.issue(name, manga)); put("id", manga.id.toString())
        (explicitCount ?: manga.chapters?.size ?: chapterCounts.get(name, manga.id))?.let { put("chaptersCount", it) }
        put("title", cleanMangaTitle(manga.title)); put("source", name); put("url", manga.url); put("publicUrl", manga.publicUrl)
        put("coverUrl", manga.coverUrl); put("largeCoverUrl", manga.largeCoverUrl)
        put("coverHandle", sequenceOf(manga.coverUrl, manga.largeCoverUrl).filterNotNull()
            .firstOrNull { it.startsWith("https://") || it.startsWith("http://") }?.let { imageStore.issue(name, it) })
        put("rating", manga.rating.takeIf { it.isFinite() && it >= 0 }); put("state", manga.state?.name)
        put("contentRating", manga.contentRating?.name); score?.let { put("matchScore", it) }
        if (coverMatch == true) put("coverMatch", true)
        put("altTitles", JsonArray(manga.altTitles.map(::JsonPrimitive)))
        put("authors", JsonArray(manga.authors.map(::JsonPrimitive)))
        put("tags", buildJsonArray { manga.tags.forEach { tag -> add(buildJsonObject { put("key", tag.key); put("title", tag.title) }) } })
    }
    val imageHider = DesktopImageHider()
    data class RawPage(val id: Long, val bytes: ByteArray, val mime: String)
    data class ResolvedPage(val metadata: JsonObject, val bytes: ByteArray)
    data class CachedDetail(val manga: Manga, val catalogTags: Set<MangaTag>, val tagsRepaired: Boolean, val storedAt: Long)
    data class CachedPages(val pages: List<MangaPage>, val storedAt: Long)
    data class CachedRelated(val strategy: String, val searchedSources: Int, val ranked: List<RankedRelated>, val storedAt: Long)
    val rawPages = PageCache<RawPage>(maxEntries = 64, maxBytes = 80L * 1024 * 1024) { it.bytes.size }
    val resolvedPages = PageCache<ResolvedPage>(maxEntries = 64, maxBytes = 80L * 1024 * 1024) { it.bytes.size }
    val detailsCache = java.util.Collections.synchronizedMap(object : LinkedHashMap<String, CachedDetail>(32, .75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, CachedDetail>?) = size > 200
    })
    val pagesCache = java.util.Collections.synchronizedMap(object : LinkedHashMap<String, CachedPages>(64, .75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, CachedPages>?) = size > 400
    })
    val relatedCacheTtlNs = TimeUnit.MINUTES.toNanos(10)
    val relatedCache = java.util.Collections.synchronizedMap(object : LinkedHashMap<String, CachedRelated>(32, .75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, CachedRelated>?) = size > 200
    })
    val fetching = ConcurrentHashMap<String, CompletableFuture<RawPage>>()
    val resolving = ConcurrentHashMap<String, CompletableFuture<ResolvedPage>>()
    val fetchingDetails = ConcurrentHashMap<String, CompletableFuture<Triple<Manga, MangaParser?, DomainSnapshot>>>()
    val fetchingPages = ConcurrentHashMap<String, CompletableFuture<List<MangaPage>>>()
    val fetchingRelated = ConcurrentHashMap<String, CompletableFuture<CachedRelated>>()
    val prefetching = ConcurrentHashMap.newKeySet<String>()
    val decodePermits = Semaphore(minOf(4, Runtime.getRuntime().availableProcessors().coerceAtLeast(2)))
    // Parsers are also interceptors and can keep mutable source state. Reuse them
    // within one worker, without sharing an interceptor between page downloads.
    val imageClients = ThreadLocal.withInitial { HashMap<String, Pair<org.koitharu.kotatsu.parsers.MangaParser, OkHttpClient>>() }
    val imageGeneration = ThreadLocal.withInitial { -1L }
    fun imageClient(name: String, snapshot: DomainSnapshot): Pair<MangaParser, OkHttpClient> {
        val entries = imageClients.get()
        if (imageGeneration.get() != snapshot.generation) {
            entries.clear()
            imageGeneration.set(snapshot.generation)
        }
        return entries.getOrPut(name) {
            val parser = context.withDomains(mirrorSwitcher.effectiveDomains(snapshot)).newParserInstance(context.parsers.findSource(name) ?: throw NoSuchElementException())
            parser to client
        }
    }
    fun normalizePageUrl(raw: String, parser: MangaParser): String {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) throw UpstreamStatus(404)
        val resolved = when {
            trimmed.startsWith("//") -> "https:$trimmed"
            trimmed.startsWith("/") -> "https://${parser.domain}/${trimmed.trimStart('/')}"
            else -> trimmed
        }
        val parsed = resolved.toHttpUrlOrNull() ?: resolved.replace(" ", "%20").toHttpUrlOrNull() ?: throw UpstreamStatus(502)
        return parsed.toString()
    }
    fun encodeMaskedImage(masked: java.awt.image.BufferedImage, sourceMime: String, maxBytes: Int): Pair<String, ByteArray>? {
        val useJpeg = (sourceMime == "image/jpeg" || masked.width.toLong() * masked.height > 4_000_000L) && !masked.colorModel.hasAlpha()
        val out = java.io.ByteArrayOutputStream()
        if (useJpeg) {
            val rgb = if (masked.type == java.awt.image.BufferedImage.TYPE_INT_RGB) masked else {
                java.awt.image.BufferedImage(masked.width, masked.height, java.awt.image.BufferedImage.TYPE_INT_RGB).also { dst ->
                    val g = dst.createGraphics()
                    try { g.drawImage(masked, 0, 0, null) } finally { g.dispose() }
                }
            }
            val writer = javax.imageio.ImageIO.getImageWritersByFormatName("jpeg").asSequence().firstOrNull()
            if (writer != null) {
                try {
                    javax.imageio.stream.MemoryCacheImageOutputStream(out).use { imgOut ->
                        val param = writer.defaultWriteParam.apply {
                            if (canWriteCompressed()) {
                                compressionMode = javax.imageio.ImageWriteParam.MODE_EXPLICIT
                                compressionQuality = 0.92f
                            }
                        }
                        writer.output = imgOut
                        writer.write(null, javax.imageio.IIOImage(rgb, null, null), param)
                        imgOut.flush()
                    }
                    if (out.size() in 1..maxBytes) return "image/jpeg" to out.toByteArray()
                } finally {
                    writer.dispose()
                }
            }
            out.reset()
        }
        if (!javax.imageio.ImageIO.write(masked, "png", out) || out.size() !in 1..maxBytes) return null
        return "image/png" to out.toByteArray()
    }
    fun fetchPage(handle: String, snapshot: DomainSnapshot): RawPage = rawPages[handle] ?: coalesce(handle, fetching) {
        rawPages[handle]?.let { return@coalesce it }
        val (name, page) = pageStore.get(handle) ?: throw NoSuchElementException()
        val (parser, network) = imageClient(name, snapshot)
        val rawUrl = runBlocking { parser.getPageUrl(page) }
        val url = normalizePageUrl(rawUrl, parser)
        val request = Request.Builder()
            .url(url)
            .tag(org.koitharu.kotatsu.parsers.model.MangaSource::class.java, parser.source)
            .build()
        val item = network.newCall(request).execute().use { response ->
            if (response.code == 403) throw ProtectedSourceException(url)
            if (!response.isSuccessful) throw UpstreamStatus(response.code)
            val declared = response.body.contentType()?.let { "${it.type}/${it.subtype}" }
            val limit = 32 * 1024 * 1024
            val bytes = response.body.byteStream().readNBytes(limit + 1)
            if (bytes.isEmpty()) throw UpstreamStatus(502)
            if (bytes.size > limit) throw UnavailableCover("image_too_large")
            val mime = sniffCoverMime(declared, bytes) ?: throw UnavailableCover(unavailableCoverCode(declared))
            RawPage(page.id, bytes, mime)
        }
        rawPages[handle] = item
        item
    }
    fun pageKey(handle: String, applyErase: Boolean, revision: Long) = "$handle:$applyErase:${if (applyErase) revision else 0L}"
    fun resolvePage(handle: String, applyErase: Boolean, snapshot: DomainSnapshot): ResolvedPage {
        val revision = imageHider.version()
        val key = pageKey(handle, applyErase, revision)
        return resolvedPages[key] ?: coalesce(key, resolving) {
            resolvedPages[key]?.let { return@coalesce it }
            val page = fetchPage(handle, snapshot)
            val maxPageBytes = 32 * 1024 * 1024
            val output = if (!applyErase || !imageHider.hasRules()) {
                val dimensions = imageHider.peekDimensions(page.bytes)
                ResolvedPage(buildJsonObject {
                    put("status", "visible"); put("mime", page.mime)
                    put("width", dimensions?.first); put("height", dimensions?.second)
                    put("sourceWidth", dimensions?.first); put("sourceHeight", dimensions?.second)
                    put("bands", JsonArray(emptyList())); put("patches", JsonArray(emptyList()))
                }, page.bytes)
            } else {
                check(decodePermits.tryAcquire(8, TimeUnit.SECONDS))
                try {
                    val (dims, resolution) = imageHider.resolveBytes(page.id, page.bytes)
                    val mask = (resolution as? PageResolution.Masked)?.mask
                    val hidden = resolution is PageResolution.Hidden || (mask != null && mask.visibleHeight <= 0)
                    val image = if (!hidden && mask != null) imageHider.decodeImage(page.bytes) else null
                    val masked = if (image != null && mask != null) imageHider.renderMask(image, mask) else null
                    val encoded = masked?.let { encodeMaskedImage(it, page.mime, maxPageBytes) }
                    when {
                        hidden -> ResolvedPage(buildJsonObject {
                            put("status", "hidden"); put("mime", page.mime)
                            put("width", null as Int?); put("height", null as Int?)
                            put("sourceWidth", dims?.first); put("sourceHeight", dims?.second)
                            put("bands", JsonArray(emptyList())); put("patches", JsonArray(emptyList()))
                        }, ByteArray(0))
                        encoded != null && masked != null && mask != null -> ResolvedPage(buildJsonObject {
                            put("status", "masked"); put("mime", encoded.first)
                            put("width", masked.width); put("height", masked.height)
                            put("sourceWidth", dims?.first ?: image?.width); put("sourceHeight", dims?.second ?: image?.height)
                            put("bands", JsonArray(mask.bands.map(::rect)))
                            put("patches", JsonArray(mask.patches.map(::rect)))
                        }, encoded.second)
                        else -> ResolvedPage(buildJsonObject {
                            put("status", "visible"); put("mime", page.mime)
                            put("width", dims?.first); put("height", dims?.second)
                            put("sourceWidth", dims?.first); put("sourceHeight", dims?.second)
                            put("bands", JsonArray(emptyList())); put("patches", JsonArray(emptyList()))
                        }, page.bytes)
                    }
                } finally { decodePermits.release() }
            }
            if (!applyErase || revision == imageHider.version()) resolvedPages[key] = output
            output
        }
    }
    suspend fun <T> withMirrorFailover(source: ParserMangaSource, snapshot: DomainSnapshot, block: suspend (MangaParser, DomainSnapshot) -> T): T {
        val effective = mirrorSwitcher.effectiveDomains(snapshot)
        val started = System.nanoTime()
        return try {
            val parser = context.withDomains(effective).newParserInstance(source)
            block(parser, effective).also {
                sourceScores.record(source.name, "ok", TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started))
            }
        } catch (e: Exception) {
            if (e is kotlinx.coroutines.CancellationException) throw e
            val status = classifyError(e).status
            sourceScores.record(source.name, if (status == 401 || status == 403) "protected" else "error", TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started))
            if (mirrorSwitcher.shouldTrySwitch(source, snapshot, e) && mirrorSwitcher.trySwitch(context, source, snapshot) != null) {
                val switched = mirrorSwitcher.effectiveDomains(snapshot)
                val retryParser = context.withDomains(switched).newParserInstance(source)
                return block(retryParser, switched).also {
                    sourceScores.record(source.name, "ok", TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started))
                }
            }
            throw e
        }
    }
    data class SourceResult(val source: ParserMangaSource, val status: String, val items: List<Manga>, val latencyMs: Long)
    fun runSourceBatch(sources: List<ParserMangaSource>, query: String?, snapshot: DomainSnapshot): List<SourceResult> {
        val effective = mirrorSwitcher.effectiveDomains(snapshot)
        val completion = ExecutorCompletionService<SourceResult>(searchWorkers)
        val jobs = ArrayList<Future<SourceResult>>()
        val admitted = ArrayList<ParserMangaSource>()
        val results = ArrayList<SourceResult>()
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(12)
        try {
            for (source in sources) {
                try {
                    jobs += completion.submit(Callable {
                        val start = System.nanoTime()
                        val elapsed = { TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start) }
                        try {
                            val filter = if (query == null) MangaListFilter.EMPTY else MangaListFilter(query = query)
                            val items = captureListCounts(source.name, searchContext.withDomains(effective)) { ctx ->
                                val parser = ctx.newParserInstance(source)
                                runBlocking { parser.getList(0, parser.availableSortOrders.first(), filter) }
                            }
                            val st = if (items.isEmpty()) "empty" else "ok"
                            val ms = elapsed()
                            sourceScores.record(source.name, st, ms)
                            SourceResult(source, st, items, ms)
                        } catch (e: Exception) {
                            val status = classifyError(e).status
                            val st = if (status == 403 || status == 401) "protected" else "error"
                            val ms = elapsed()
                            sourceScores.record(source.name, st, ms)
                            SourceResult(source, st, emptyList(), ms)
                        }
                    })
                    admitted += source
                } catch (_: RejectedExecutionException) { /* bounded queue full */ }
            }
            for (i in jobs.indices) {
                val time = deadline - System.nanoTime()
                val finished = (if (time > 0) completion.poll(time, TimeUnit.NANOSECONDS) else completion.poll()) ?: break
                results += finished.get()
            }
        } finally {
            jobs.forEach { if (!it.isDone) it.cancel(true) }
            searchWorkers.purge()
        }
        val completed = results.mapTo(HashSet()) { it.source.name }
        admitted.filter { it.name !in completed }.forEach {
            sourceScores.record(it.name, "error", 12000)
            results += SourceResult(it, "error", emptyList(), 12000)
        }
        return results
    }
    fun SourceResult.healthJson() = buildJsonObject {
        put("source", source.name); put("status", status); put("count", items.size); put("latencyMs", latencyMs)
    }
    fun verifyFallback(sourceName: String?, e: Exception, snap: DomainSnapshot): String? {
        if (sourceName == null) return null
        lastBlockedUrlBySource[sourceName]?.let { return it }
        if (classifyError(e).status == 401) {
            val src = context.parsers.findSource(sourceName) ?: return null
            val authProvider = runCatching { context.withDomains(snap).newParserInstance(src) }
                .getOrNull()?.authorizationProvider
            if (authProvider != null) return authProvider.authUrl
        }
        return null
    }
    server.executor = workers
    server.createContext("/") { exchange ->
        try {
            val snapshot = domainState.get()
            val supplied = exchange.requestHeaders["X-Bridge-Token"]?.singleOrNull()
            if (supplied == null || !MessageDigest.isEqual(key, supplied.toByteArray(Charsets.US_ASCII))) {
                exchange.send(401, problem("unauthorized"))
            } else if (exchange.requestMethod == "POST" && exchange.requestURI.rawPath in setOf("/page-image", "/page-binary", "/prefetch")) {
                var errorSourceName: String? = null
                try {
                    val body = exchange.readObject()
                    val applyErase = body["applyErase"]?.jsonPrimitive?.booleanOrNull != false
                    val route = exchange.requestURI.rawPath
                    if (route == "/prefetch") {
                        var queued = 0
                        val revision = imageHider.version()
                        for (handle in body.stringList("pageHandles", 12)) {
                            val key = pageKey(handle, applyErase, revision)
                            if (pageStore.get(handle) == null || resolvedPages[key] != null || resolving.containsKey(key) || !prefetching.add(key)) continue
                            try {
                                prefetchWorkers.execute {
                                    try {
                                        if (!applyErase || revision == imageHider.version()) resolvePage(handle, applyErase, snapshot)
                                    } catch (_: Exception) { /* foreground can retry */ }
                                    finally { prefetching.remove(key) }
                                }
                                queued++
                            } catch (_: RejectedExecutionException) { prefetching.remove(key) }
                        }
                        exchange.send(200, buildJsonObject { put("queued", queued) })
                    } else {
                        val handle = body.getValue("pageHandle").jsonPrimitive.content
                        errorSourceName = pageStore.get(handle)?.first
                        val page = resolvePage(handle, applyErase, snapshot)
                        if (route == "/page-image") {
                            exchange.send(200, buildJsonObject {
                                page.metadata.forEach { (field, value) -> put(field, value) }
                                if (page.bytes.isNotEmpty()) {
                                    val mime = page.metadata.getValue("mime").jsonPrimitive.content
                                    put("dataUrl", "data:$mime;base64,${java.util.Base64.getEncoder().encodeToString(page.bytes)}")
                                }
                            })
                        } else {
                            val meta = page.metadata.toString().toByteArray(Charsets.UTF_8)
                            require(meta.size in 1..524288)
                            exchange.responseHeaders.set("Content-Type", "application/octet-stream")
                            exchange.responseHeaders.set("Cache-Control", "no-store")
                            exchange.responseHeaders.set("X-Content-Type-Options", "nosniff")
                            exchange.sendResponseHeaders(200, 4L + meta.size + page.bytes.size)
                            exchange.responseBody.use {
                                it.write(ByteBuffer.allocate(4).putInt(meta.size).array())
                                it.write(meta)
                                it.write(page.bytes)
                            }
                        }
                    }
                } catch (e: ProtectedSourceException) {
                    exchange.send(403, problem("protected_source", blockedUrlFrom(e, errorSourceName?.let(lastBlockedUrlBySource::get)), errorSourceName))
                } catch (_: NoSuchElementException) {
                    exchange.send(404, problem("unknown_page_or_field"))
                } catch (_: IllegalArgumentException) {
                    exchange.send(400, problem("invalid_page_request"))
                } catch (e: Exception) {
                    exchange.sendError(e, verifyFallback(errorSourceName, e, snapshot), errorSourceName)
                }
            } else if (exchange.requestMethod == "POST" && exchange.requestURI.rawPath in setOf("/erase/propose", "/erase/remember")) {
                try {
                    val body = exchange.readObject()
                    val handle = body.getValue("pageHandle").jsonPrimitive.content
                    val page = fetchPage(handle, snapshot)
                    val route = exchange.requestURI.rawPath
                    fun region() = SourceRegion(
                        body.getValue("left").jsonPrimitive.int, body.getValue("top").jsonPrimitive.int,
                        body.getValue("right").jsonPrimitive.int, body.getValue("bottom").jsonPrimitive.int)
                    check(decodePermits.tryAcquire(5, TimeUnit.SECONDS))
                    val result = try {
                        val image = imageHider.decodeImage(page.bytes)
                            ?: throw FilterRequestException("unsupported_page_image", "Trang ảnh quá lớn hoặc định dạng không hỗ trợ tẩy vùng.")
                        if (route == "/erase/propose") {
                            val proposal = imageHider.propose(image, region(), body.getValue("viewportAspect").jsonPrimitive.float)
                            buildJsonObject {
                                put("sourceWidth", image.width); put("sourceHeight", image.height)
                                put("region", rect(proposal.region)); put("objectRegion", rect(proposal.objectRegion))
                                put("isStandalone", proposal.isStandalone)
                                proposal.aroundStroke?.let { put("aroundStroke", rect(it)) }
                                put("snapX", JsonArray(proposal.snapX.map(::JsonPrimitive))); put("snapY", JsonArray(proposal.snapY.map(::JsonPrimitive)))
                            }
                        } else {
                            val rule = requireNotNull(imageHider.remember(image, region(), page.id,
                                body["mangaTitle"]?.jsonPrimitive?.contentOrNull?.take(500)))
                            buildJsonObject { put("rule", rule) }
                        }
                    } finally { decodePermits.release() }
                    exchange.send(200, result)
                } catch (e: ProtectedSourceException) {
                    exchange.send(403, problem("protected_source", blockedUrlFrom(e)))
                } catch (_: NoSuchElementException) {
                    exchange.send(404, problem("unknown_page_or_field"))
                } catch (_: IllegalArgumentException) {
                    exchange.send(400, problem("invalid_page_request"))
                } catch (e: Exception) {
                    exchange.sendError(e)
                }
            } else if (exchange.requestMethod == "POST" && exchange.requestURI.rawPath == "/erase/rules") {
                try {
                    val limit = 32 * 1024 * 1024
                    val bytes = exchange.requestBody.readNBytes(limit + 1)
                    require(bytes.size <= limit)
                    val records = Json.parseToJsonElement(bytes.toString(Charsets.UTF_8)).jsonObject.getValue("rules").jsonArray
                    val count = imageHider.loadRules(records)
                    exchange.send(200, buildJsonObject { put("count", count) })
                } catch (_: IllegalArgumentException) {
                    exchange.send(400, problem("invalid_erase_rules"))
                } catch (_: NoSuchElementException) {
                    exchange.send(400, problem("invalid_erase_rules"))
                }
            } else if (exchange.requestMethod == "POST" && exchange.requestURI.rawPath == "/session-cookies") {
                try {
                    val body = exchange.readObject(65536)
                    val rawUrl = body["url"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
                    val httpUrl = runCatching { okhttp3.Request.Builder().url(rawUrl).build().url }.getOrNull()
                        ?: throw IllegalArgumentException("Invalid url")
                    require(httpUrl.scheme == "http" || httpUrl.scheme == "https")
                    val sourceId = body["source"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
                    if (sourceId.isNotEmpty()) require(sourceIdPattern.matches(sourceId))
                    val userAgent = body["userAgent"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
                    if (userAgent.isNotEmpty()) verifiedUserAgents.record(httpUrl.host, userAgent)
                    val arr = body["cookies"]?.jsonArray ?: JsonArray(emptyList())
                    require(arr.size <= 160)
                    val parsed = arr.mapNotNull { el ->
                        val obj = el as? JsonObject ?: return@mapNotNull null
                        val cname = obj["name"]?.jsonPrimitive?.contentOrNull ?: return@mapNotNull null
                        val cval = obj["value"]?.jsonPrimitive?.contentOrNull.orEmpty()
                        DesktopCookieJar.BrowserCookieInput(
                            name = cname,
                            value = cval,
                            domain = obj["domain"]?.jsonPrimitive?.contentOrNull,
                            path = obj["path"]?.jsonPrimitive?.contentOrNull,
                            expiresAtMillis = (obj["expiresAtMillis"] ?: obj["expiresAt"])?.jsonPrimitive?.longOrNull,
                            secure = obj["secure"]?.jsonPrimitive?.booleanOrNull == true,
                            httpOnly = obj["httpOnly"]?.jsonPrimitive?.booleanOrNull == true,
                        )
                    }
                    val imported = cookieJar.importBrowserCookies(httpUrl, parsed)
                    val effectiveSnap = mirrorSwitcher.effectiveDomains(snapshot)
                    val targetReg = registrableDomainKey(httpUrl.host)
                    val clearedSources = linkedSetOf<String>()
                    fun markVerifiedSource(src: ParserMangaSource) {
                        val metaDom = effectiveSnap.domains[src.name] ?: capabilityCache.get(context, src).defaultDomain
                        if (userAgent.isNotEmpty()) verifiedUserAgents.record(metaDom, userAgent)
                        countBlocked.remove(src.name)
                        lastBlockedUrlBySource.remove(src.name)
                        faviconMissing.remove(src.name)
                        clearedSources += src.name
                    }
                    if (sourceId.isNotEmpty()) {
                        context.parsers.findSource(sourceId)?.let(::markVerifiedSource)
                    }
                    for (src in context.parsers.sources) {
                        if (!isCuratedSource(src)) continue
                        val metaDom = effectiveSnap.domains[src.name] ?: capabilityCache.get(context, src).defaultDomain
                        if (registrableDomainKey(metaDom) == targetReg) {
                            markVerifiedSource(src)
                        }
                    }
                    if (clearedSources.isEmpty()) countBlocked.clear()
                    filterOptions.clear()
                    exchange.send(200, buildJsonObject {
                        put("imported", imported)
                        put("clearedSources", JsonArray(clearedSources.map(::JsonPrimitive)))
                    })
                } catch (_: IllegalArgumentException) {
                    exchange.send(400, problem("invalid_session_cookies"))
                } catch (e: Exception) {
                    exchange.sendError(e)
                }
            } else if (exchange.requestMethod == "POST" && exchange.requestURI.rawPath == "/hydrate-verify-cookies") {
                var masterKey: ByteArray? = null
                try {
                    val body = exchange.readObject(262144)
                    val keyB64 = body["masterKeyBase64"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
                    if (keyB64.isNotEmpty()) {
                        masterKey = java.util.Base64.getDecoder().decode(keyB64)
                    }
                    val dbVersion = body["dbVersion"]?.jsonPrimitive?.intOrNull ?: 24
                    val userAgent = body["userAgent"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
                    val rows = body["cookies"]?.jsonArray ?: JsonArray(emptyList())
                    require(rows.size <= 350)
                    val byHost = LinkedHashMap<String, MutableList<DesktopCookieJar.BrowserCookieInput>>()
                    val clearanceNames = setOf("cf_clearance", "__cf_bm", "cf_chl_2", "__ddg1_", "__ddg2_", "ugvycn", "UGVyc2lzdFN0b3JhZ2U", "lxmanga_session", "laravel_session")
                    val verifiedRegs = linkedSetOf<String>()
                    for (el in rows) {
                        val obj = el as? JsonObject ?: continue
                        val hostKey = obj["hostKey"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
                        val cname = obj["name"]?.jsonPrimitive?.contentOrNull ?: continue
                        val plainVal = obj["value"]?.jsonPrimitive?.contentOrNull.orEmpty()
                        val encB64 = obj["encryptedBase64"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
                        val resolvedVal = when {
                            plainVal.isNotEmpty() -> plainVal
                            encB64.isNotEmpty() && masterKey != null -> {
                                val enc = runCatching { java.util.Base64.getDecoder().decode(encB64) }.getOrNull()
                                enc?.let { decryptChromiumGcmCookie(masterKey, it, dbVersion) }
                            }
                            else -> null
                        } ?: continue
                        val reqHost = hostKey.trimStart('.').lowercase(java.util.Locale.ROOT)
                        if (reqHost.isBlank() || '/' in reqHost || ' ' in reqHost) continue
                        byHost.getOrPut(reqHost) { ArrayList() }.add(
                            DesktopCookieJar.BrowserCookieInput(
                                name = cname,
                                value = resolvedVal,
                                domain = hostKey,
                                path = obj["path"]?.jsonPrimitive?.contentOrNull,
                                expiresAtMillis = obj["expiresAtMillis"]?.jsonPrimitive?.longOrNull,
                                secure = obj["secure"]?.jsonPrimitive?.booleanOrNull == true,
                                httpOnly = obj["httpOnly"]?.jsonPrimitive?.booleanOrNull == true,
                            ),
                        )
                        if (cname in clearanceNames || cname.startsWith("cf_chl") || cname.startsWith("__ddg")) {
                            verifiedRegs += registrableDomainKey(reqHost)
                        }
                    }
                    var imported = 0
                    for ((host, list) in byHost) {
                        val target = runCatching { okhttp3.Request.Builder().url("https://$host/").build().url }.getOrNull() ?: continue
                        imported += cookieJar.importBrowserCookies(target, list)
                    }
                    val verifiedSources = linkedSetOf<String>()
                    if (verifiedRegs.isNotEmpty()) {
                        val effectiveSnap = mirrorSwitcher.effectiveDomains(snapshot)
                        for (reg in verifiedRegs) {
                            if (userAgent.isNotEmpty()) verifiedUserAgents.record(reg, userAgent)
                        }
                        for (host in byHost.keys) {
                            if (userAgent.isNotEmpty() && registrableDomainKey(host) in verifiedRegs) {
                                verifiedUserAgents.record(host, userAgent)
                            }
                        }
                        for (src in context.parsers.sources) {
                            if (!isCuratedSource(src)) continue
                            val dom = effectiveSnap.domains[src.name] ?: capabilityCache.get(context, src).defaultDomain
                            if (registrableDomainKey(dom) in verifiedRegs) {
                                if (userAgent.isNotEmpty()) verifiedUserAgents.record(dom, userAgent)
                                countBlocked.remove(src.name)
                                lastBlockedUrlBySource.remove(src.name)
                                faviconMissing.remove(src.name)
                                verifiedSources += src.name
                            }
                        }
                        filterOptions.clear()
                    }
                    exchange.send(200, buildJsonObject {
                        put("imported", imported)
                        put("verifiedSources", JsonArray(verifiedSources.map(::JsonPrimitive)))
                    })
                } catch (_: IllegalArgumentException) {
                    exchange.send(400, problem("invalid_hydrate_cookies"))
                } catch (e: Exception) {
                    exchange.sendError(e)
                } finally {
                    masterKey?.fill(0)
                }
            } else if (exchange.requestMethod == "POST" && exchange.requestURI.rawPath in setOf("/discover/for-you", "/discover/top")) {
                try {
                    val body = exchange.readObject(512 * 1024)
                    val isTop = exchange.requestURI.rawPath == "/discover/top"
                    val force = body["force"]?.jsonPrimitive?.booleanOrNull == true
                    val sourcesReq = body.stringList("sources", 60)
                    val typeRaw = body["type"]?.jsonPrimitive?.contentOrNull?.trim()?.uppercase(java.util.Locale.ROOT)
                    val typeFilter = typeRaw?.takeIf { it.isNotEmpty() }?.let { runCatching { ContentType.valueOf(it) }.getOrNull() }
                    val genreFilter = body["genre"]?.jsonPrimitive?.contentOrNull?.trim()?.takeIf { it.isNotEmpty() && it.length <= 120 }
                    val filter = DiscoverFilter(type = typeFilter, genre = genreFilter)
                    val libraryRows = body["library"]?.jsonArray.orEmpty().take(500).mapNotNull { el ->
                        val obj = el as? JsonObject ?: return@mapNotNull null
                        val src = obj["source"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
                        val id = obj["id"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
                        val title = obj["title"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
                        if (src.isEmpty() || id.isEmpty() || title.isEmpty()) return@mapNotNull null
                        val alts = obj["altTitles"]?.jsonArray?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull?.trim()?.takeIf(String::isNotEmpty) }.orEmpty()
                        val tags = obj["tags"]?.jsonArray?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull?.trim()?.takeIf(String::isNotEmpty) }.orEmpty()
                        LibraryInputRow(
                            source = src,
                            id = id,
                            url = obj["url"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty(),
                            publicUrl = obj["publicUrl"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty(),
                            coverUrl = obj["coverUrl"]?.jsonPrimitive?.contentOrNull?.trim()?.takeIf(String::isNotEmpty),
                            title = title,
                            altTitles = alts,
                            tags = tags,
                            percent = obj["percent"]?.jsonPrimitive?.floatOrNull,
                            chapters = obj["chapters"]?.jsonPrimitive?.intOrNull,
                            updatedAt = obj["updatedAt"]?.jsonPrimitive?.longOrNull ?: 0L,
                            isFavourite = obj["isFavourite"]?.jsonPrimitive?.booleanOrNull == true,
                        )
                    }
                    val dismissedRows = body["dismissed"]?.jsonArray.orEmpty().take(500).mapNotNull { el ->
                        val obj = el as? JsonObject ?: return@mapNotNull null
                        val src = obj["source"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
                        val id = (obj["mangaId"] ?: obj["id"])?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
                        val title = obj["title"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
                        if (title.isEmpty() && id.isEmpty()) return@mapNotNull null
                        val tags = obj["tags"]?.jsonArray?.mapNotNull { (it as? JsonPrimitive)?.contentOrNull?.trim()?.takeIf(String::isNotEmpty) }.orEmpty()
                        DismissedInputRow(source = src, mangaId = id, title = title, tags = tags)
                    }
                    if (!isTop) {
                        val res = discoverEngine.buildForYou(sourcesReq, libraryRows, dismissedRows, filter, force, snapshot)
                        exchange.send(200, buildJsonObject {
                            put("genres", JsonArray(res.genres.map(::JsonPrimitive)))
                            put("rows", buildJsonArray {
                                res.rows.forEach { row ->
                                    add(buildJsonObject {
                                        put("id", row.id)
                                        put("kind", row.kind)
                                        put("title", row.title)
                                        row.subtitle?.let { put("subtitle", it) }
                                        put("items", buildJsonArray { row.items.forEach { m -> add(mangaJson(m.source.name, m)) } })
                                    })
                                }
                            })
                            put("more", buildJsonArray { res.more.forEach { m -> add(mangaJson(m.source.name, m)) } })
                        })
                    } else {
                        val window = DiscoverWindow.parse(body["window"]?.jsonPrimitive?.contentOrNull)
                        val res = discoverEngine.buildTop(sourcesReq, libraryRows, dismissedRows, window, filter, force, snapshot)
                        exchange.send(200, buildJsonObject {
                            put("genres", JsonArray(res.genres.map(::JsonPrimitive)))
                            put("window", res.window.wireName)
                            put("items", buildJsonArray {
                                res.items.forEach { entry ->
                                    add(buildJsonObject {
                                        put("rank", entry.rank)
                                        put("manga", mangaJson(entry.manga.source.name, entry.manga))
                                    })
                                }
                            })
                        })
                    }
                } catch (_: IllegalArgumentException) {
                    exchange.send(400, problem("invalid_discover_request"))
                } catch (e: Exception) {
                    exchange.sendError(e)
                }
            } else if (exchange.requestMethod == "POST" && exchange.requestURI.rawPath == "/search-suggest") {
                val myGen = suggestGeneration.incrementAndGet()
                if (!suggestPermit.tryAcquire()) {
                    exchange.send(200, buildJsonObject { put("items", JsonArray(emptyList())) })
                    return@createContext
                }
                try {
                    val body = exchange.readObject(8192)
                    val query = body["query"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
                    if (query.length < 2 || query.length > 200) {
                        exchange.send(200, buildJsonObject { put("items", JsonArray(emptyList())) })
                        return@createContext
                    }
                    val adult = body["includeHentai"]?.jsonPrimitive?.booleanOrNull == true
                    val limit = (body["limit"]?.jsonPrimitive?.intOrNull ?: 10).coerceIn(1, 16)
                    val explicitNames = body.stringList("sources", 30)
                    val curated = context.parsers.sources.filter { src ->
                        isCuratedSource(src) &&
                            (adult || src.contentType.name !in setOf("HENTAI", "DOUJINSHI", "ARTIST_CG", "GAME_CG")) &&
                            capabilityCache.get(context, src).capabilities.isSearchSupported
                    }
                    val byName = curated.associateBy { it.name }
                    val ordered = (explicitNames.mapNotNull(byName::get) +
                        preferredCatalogSources.mapNotNull(byName::get) +
                        curated.sortedByDescending { sourceScores.compositeScore(it.name) })
                        .distinctBy { it.name }
                        .sortedWith(
                            compareByDescending<ParserMangaSource> { it.name in explicitNames }
                                .thenByDescending { sourceScores.compositeScore(it.name) }
                        )
                        .take(6)
                    val effectiveSnap = mirrorSwitcher.effectiveDomains(snapshot)
                    data class SuggestHit(val source: String, val manga: Manga, val score: Double)
                    val jobs = mutableListOf<Future<List<SuggestHit>>>()
                    val hits = mutableListOf<SuggestHit>()
                    val queue = ExecutorCompletionService<List<SuggestHit>>(searchWorkers)
                    val started = System.nanoTime()
                    var deadline = started + TimeUnit.MILLISECONDS.toNanos(2600)
                    var finishedCount = 0
                    try {
                        ordered.forEach { src ->
                            if (suggestGeneration.get() != myGen) return@forEach
                            try {
                                jobs += queue.submit(Callable {
                                    if (suggestGeneration.get() != myGen) return@Callable emptyList()
                                    val s0 = System.nanoTime()
                                    val raw = captureListCounts(src.name, searchContext.withDomains(effectiveSnap)) { ctx ->
                                        val parser = ctx.newParserInstance(src)
                                        runBlocking { parser.getList(0, parser.availableSortOrders.first(), MangaListFilter(query = query)) }
                                    }
                                    sourceScores.record(src.name, if (raw.isEmpty()) "empty" else "ok", TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - s0))
                                    raw.asSequence().take(40).distinctBy { it.id }.mapNotNull { item ->
                                        val sc = (listOf(item.title) + item.altTitles.take(6)).maxOf { titleMatch(query, it.take(250)) }
                                        if (sc < 0.36) null else SuggestHit(src.name, item, sc)
                                    }.sortedByDescending { it.score }.take(4).toList()
                                })
                            } catch (_: RejectedExecutionException) { }
                        }
                        repeat(jobs.size) {
                            if (suggestGeneration.get() != myGen) return@repeat
                            val left = deadline - System.nanoTime()
                            val done = if (left > 0) queue.poll(left, TimeUnit.NANOSECONDS) else queue.poll()
                            if (done == null) return@repeat
                            runCatching { hits += done.get() }
                            finishedCount++
                            if (finishedCount >= (jobs.size - 1).coerceAtLeast(1) && hits.count { it.score >= 0.55 } >= 6) {
                                deadline = minOf(deadline, System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(300))
                            }
                        }
                    } finally {
                        jobs.forEach { if (!it.isDone) it.cancel(true) }
                    }
                    val sortedHits = hits
                        .sortedWith(
                            compareByDescending<SuggestHit> { it.score }
                                .thenByDescending { sourceScores.compositeScore(it.source) }
                                .thenBy { it.manga.title }
                        )
                        .distinctBy { "${it.source}:${it.manga.id}" }
                        .take(limit)
                    exchange.send(200, buildJsonObject {
                        put("items", buildJsonArray { sortedHits.forEach { add(mangaJson(it.source, it.manga, it.score)) } })
                    })
                } catch (_: IllegalArgumentException) {
                    exchange.send(400, problem("invalid_request"))
                } catch (e: Exception) {
                    exchange.sendError(e)
                } finally { suggestPermit.release() }
            } else if (exchange.requestMethod == "POST" && exchange.requestURI.rawPath == "/source-domains") {
                try {
                    val domains = exchange.readObject(65536)
                    require(domains.size <= 500)
                    val hosts = mutableMapOf<String, String>()
                    val suffixes = mutableMapOf<String, String>()
                    fun overrideText(value: JsonElement?): String? {
                        if (value == null || value == JsonNull) return null
                        require(value is JsonPrimitive && value.isString)
                        return value.content
                    }
                    for ((name, value) in domains) {
                        require(sourceIdPattern.matches(name))
                        val host = if (value is JsonObject) overrideText(value["domain"]) else requireNotNull(overrideText(value))
                        host?.let { hosts[name] = requireNotNull(normalizeSourceDomain(it)) }
                        if (value is JsonObject) overrideText(value["suffix"])?.let { suffixes[name] = requireNotNull(normalizeSourceSuffix(it)) }
                    }
                    val applied = domainState.updateAndGet { current ->
                        if (current.domains == hosts && current.suffixes == suffixes) current
                        else DomainSnapshot(current.generation + 1, hosts, suffixes)
                    }
                    if (applied.generation != snapshot.generation) {
                        hosts.keys.forEach(mirrorSwitcher::clearForManualChange)
                        faviconMissing.keys.forEach { if (it in hosts) faviconMissing.remove(it) }
                        listParsers.clear()
                        filterOptions.clear()
                    }
                    exchange.send(200, buildJsonObject { put("count", (applied.domains.keys + applied.suffixes.keys).size) })
                } catch (_: IllegalArgumentException) {
                    exchange.send(400, problem("invalid_source_domains"))
                }
            } else if (exchange.requestMethod == "POST" && exchange.requestURI.rawPath == "/cover-handles") {
                try {
                    val body = exchange.requestBody.readNBytes(131073)
                    require(body.size <= 131072)
                    val records = Json.parseToJsonElement(body.toString(Charsets.UTF_8)).jsonArray
                    require(records.size <= 100)
                    exchange.send(200, buildJsonArray {
                        for (item in records) {
                            val record = item.jsonObject
                            val source = record["source"]?.jsonPrimitive?.contentOrNull.orEmpty()
                            val url = record["coverUrl"]?.jsonPrimitive?.contentOrNull.orEmpty()
                            val cover = if (source.length <= 80 && url.length <= 4096 && context.parsers.findSource(source) != null) publicCover(url) else null
                            add(buildJsonObject { put("coverHandle", cover?.let { coverStore.issue(source, it.toString()) }) })
                        }
                    })
                } catch (_: IllegalArgumentException) {
                    exchange.send(400, problem("invalid_request"))
                }
            } else if (exchange.requestURI.rawPath.matches(Regex("/sources/[A-Z0-9_]{1,80}/(resolve-saved|filter-options|domain)"))) {
                val (_, _, name, route) = exchange.requestURI.rawPath.split('/')
                try {
                    val source = context.parsers.findSource(name) ?: throw NoSuchElementException()
                    val parser = context.withDomains(snapshot).newParserInstance(source)
                    if (route == "domain" && exchange.requestMethod == "GET") {
                        val config = parser.configKeyDomain
                        val presets = VietnameseSourceMirrors.effectivePresets(name, config.presetValues)
                        exchange.send(200, buildJsonObject {
                            put("source", name); put("domain", parser.domain); put("defaultDomain", VietnameseSourceMirrors.defaultDomains[name] ?: config.defaultValue)
                            put("presetDomains", JsonArray(presets.map(::JsonPrimitive)))
                            put("customDomain", snapshot.domains[name])
                            put("customSuffix", snapshot.suffixes[name])
                        })
                    } else if (route == "filter-options" && exchange.requestMethod == "GET") {
                        val options = runBlocking { loadOptions(source, parser, snapshot) }
                        val caps = parser.filterCapabilities
                        val nativeMinChapters = caps.isMinChaptersSupported || supportsNativeMinChapters(name)
                        exchange.send(200, buildJsonObject {
                            put("sortOrders", buildJsonArray { parser.availableSortOrders.forEach { add(JsonPrimitive(it.name)) } })
                            put("defaultSortOrder", parser.availableSortOrders.firstOrNull()?.name)
                            put("nativeChapterFilter", nativeMinChapters)
                            if (nativeMinChapters) put("nativeChapterPresets", buildJsonArray {
                                nativeChapterPresets.forEach { add(JsonPrimitive(it)) }
                            })
                            put("tags", buildJsonArray { options.availableTags.filter { it.key.isNotBlank() && it.title.isNotBlank() }.distinctBy { it.key }.forEach { tag -> add(buildJsonObject { put("key", tag.key); put("title", tag.title) }) } })
                            put("states", buildJsonArray { options.availableStates.forEach { add(JsonPrimitive(it.name)) } })
                            put("contentRatings", buildJsonArray { options.availableContentRating.forEach { add(JsonPrimitive(it.name)) } })
                            put("contentTypes", buildJsonArray { options.availableContentTypes.forEach { add(JsonPrimitive(it.name)) } })
                            put("demographics", buildJsonArray { options.availableDemographics.forEach { add(JsonPrimitive(it.name)) } })
                            put("locales", buildJsonArray { options.availableLocales.map { it.toLanguageTag() }.distinct().forEach { add(JsonPrimitive(it)) } })
                            put("capabilities", buildJsonObject {
                                put("multipleTags", caps.isMultipleTagsSupported); put("tagsExclusion", caps.isTagsExclusionSupported)
                                put("search", caps.isSearchSupported); put("searchWithFilters", caps.isSearchWithFiltersSupported)
                                put("authorSearch", caps.isAuthorSearchSupported)
                                put("year", caps.isYearSupported); put("yearRange", caps.isYearRangeSupported)
                                put("originalLocale", caps.isOriginalLocaleSupported)
                            })
                        })
                    } else if (route == "resolve-saved" && exchange.requestMethod == "POST") {
                        val bytes = exchange.requestBody.readNBytes(16385)
                        require(bytes.size <= 16384)
                        val body = Json.parseToJsonElement(bytes.toString(Charsets.UTF_8)).jsonObject
                        fun field(key: String) = body[key]?.jsonPrimitive?.contentOrNull.orEmpty()
                        val domain = parser.domain.lowercase().trimEnd('.')
                        val knownHosts = (setOf(domain, parser.configKeyDomain.defaultValue.lowercase().trimEnd('.')) +
                            VietnameseSourceMirrors.effectivePresets(name, parser.configKeyDomain.presetValues))
                            .filter(String::isNotBlank).toSet()
                        fun matchesHost(host: String, candidate: String) =
                            host == candidate || host.endsWith(".$candidate")
                        fun owned(raw: String): Boolean {
                            if (raw.isBlank() || raw.any { it <= ' ' || it == '\\' }) return false
                            val uri = runCatching { java.net.URI(raw) }.getOrNull() ?: return false
                            if (!uri.isAbsolute) return !raw.startsWith("//") && uri.rawAuthority == null
                            val host = uri.host?.lowercase()?.trimEnd('.') ?: return false
                            return uri.scheme.lowercase() in setOf("http", "https") && uri.rawUserInfo == null &&
                                uri.port in setOf(-1, 80, 443) && knownHosts.any { matchesHost(host, it) }
                        }
                        fun migrateSavedHost(raw: String): String {
                            val parsed = raw.toHttpUrlOrNull() ?: return raw
                            val host = parsed.host.lowercase().trimEnd('.')
                            return if (!matchesHost(host, domain) && knownHosts.any { matchesHost(host, it) }) {
                                parsed.newBuilder().scheme("https").host(domain).build().toString()
                            } else raw
                        }
                        val rawUrl = field("url")
                        val url = migrateSavedHost(rawUrl)
                        val relative = !url.startsWith("//") && runCatching {
                            val uri = java.net.URI(url)
                            !uri.isAbsolute && uri.rawAuthority == null && !uri.path.isNullOrBlank() &&
                                '\\' !in uri.path && uri.path.split('/').none { it == "." || it == ".." }
                        }.getOrDefault(false)
                        require(owned(url) && (relative || java.net.URI(url).isAbsolute))
                        val storedPublic = migrateSavedHost(field("publicUrl"))
                        val publicUrl = when {
                            owned(storedPublic) && java.net.URI(storedPublic).isAbsolute -> storedPublic
                            relative -> "https://$domain/${url.trimStart('/')}".also { require(owned(it)) }
                            else -> url
                        }
                        val cover = field("coverUrl").takeIf(::owned)?.let(::migrateSavedHost)
                        val manga = org.koitharu.kotatsu.parsers.model.Manga(id = field("id").toLong(), title = field("title"), url = url,
                            publicUrl = publicUrl, coverUrl = cover, source = source, altTitles = emptySet(),
                            rating = org.koitharu.kotatsu.parsers.model.RATING_UNKNOWN, contentRating = null,
                            tags = emptySet(), state = null, authors = emptySet())
                        exchange.send(200, buildJsonObject {
                            val handle = mangaStore.issue(name, manga)
                            val coverHandle = publicCover(cover ?: field("coverUrl"))?.let { coverStore.issue(name, it.toString()) }
                            if (coverHandle != null) savedCovers[handle] = coverHandle
                            put("mangaHandle", handle); put("coverHandle", coverHandle)
                        })
                    } else exchange.send(405, problem("method_not_allowed"))
                } catch (e: ProtectedSourceException) {
                    exchange.send(403, problem("protected_source", blockedUrlFrom(e, lastBlockedUrlBySource[name])))
                } catch (e: NoSuchElementException) {
                    exchange.send(404, problem("unknown_source"))
                } catch (e: IllegalArgumentException) {
                    exchange.send(400, problem("invalid_saved_record"))
                } catch (e: Exception) {
                    exchange.sendError(e, verifyFallback(name, e, snapshot), name)
                }
            } else if (exchange.requestMethod == "POST" && exchange.requestURI.rawPath == "/chapter-counts") {
                if (!countPermit.tryAcquire()) {
                    exchange.send(503, problem("chapter_count_busy"))
                    return@createContext
                }
                data class Answer(val status: String, val count: Int? = null)
                val tickets = mutableListOf<Future<Pair<Int, Answer>>>()
                try {
                    val handles = exchange.readObject(4096).stringList("mangaHandles", 20).also { require(it.isNotEmpty()) }
                    val targets = handles.map { mangaStore.get(it) ?: throw NoSuchElementException() }
                    val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(12)
                    val completed = ExecutorCompletionService<Pair<Int, Answer>>(countWorkers)
                    val answers = arrayOfNulls<Answer>(targets.size)
                    var pending = 0
                    fun start(index: Int) {
                        val (name, manga) = targets[index]
                        val known = manga.chapters?.size ?: chapterCounts.get(name, manga.id)
                        if (known != null) { answers[index] = Answer("ok", known); return }
                        if (name in countBlocked) { answers[index] = Answer("blocked"); return }
                        val source = context.parsers.findSource(name)
                        if (source == null) { answers[index] = Answer("error"); return }
                        tickets += completed.submit(Callable {
                            index to try {
                                if (name in countBlocked) Answer("blocked")
                                else {
                                    val parser = countContext.withDomains(snapshot).newParserInstance(source)
                                    val result = runBlocking { parser.getDetails(manga) }
                                    val count = result.chapters?.size
                                    if (count == null) Answer("error") else {
                                        chapterCounts.put(name, manga.id, count)
                                        if (result.id != manga.id) chapterCounts.put(name, result.id, count)
                                        Answer("ok", count)
                                    }
                                }
                            } catch (e: Exception) {
                                val status = chapterCountFailure(e)
                                if (status == "blocked") countBlocked.add(name)
                                Answer(status)
                            }
                        })
                        pending++
                    }
                    // Keep up to eight outstanding jobs per batch and consult the block list before starting more.
                    var next = 0
                    while (next < targets.size && pending < 8) start(next++)
                    while (pending > 0) {
                        val remaining = deadline - System.nanoTime()
                        if (remaining <= 0) break
                        val future = completed.poll(remaining, TimeUnit.NANOSECONDS) ?: break
                        val (index, answer) = future.get()
                        answers[index] = answer
                        pending--
                        while (next < targets.size && pending < 8 && System.nanoTime() < deadline) start(next++)
                    }
                    exchange.send(200, buildJsonObject {
                        put("items", buildJsonArray {
                            for (i in handles.indices) {
                                val (name, manga) = targets[i]
                                val answer = answers[i] ?: Answer(if (name in countBlocked) "blocked" else "timeout")
                                add(buildJsonObject {
                                    put("mangaHandle", handles[i]); put("id", manga.id.toString())
                                    put("status", answer.status); answer.count?.let { put("chaptersCount", it) }
                                })
                            }
                        })
                    })
                } catch (e: Exception) {
                    exchange.sendError(e)
                } finally {
                    tickets.forEach { if (!it.isDone) it.cancel(true) }
                    countPermit.release()
                }
            } else if (exchange.requestMethod == "POST" && exchange.requestURI.rawPath in setOf("/related", "/alternatives")) {
                try {
                    val bytes = exchange.requestBody.readNBytes(8193)
                    require(bytes.size <= 8192)
                    val body = Json.parseToJsonElement(bytes.toString(Charsets.UTF_8)).jsonObject
                    fun text(key: String) = body[key]?.jsonPrimitive?.contentOrNull.orEmpty()
                    fun strings(key: String, count: Int, length: Int) = body[key]?.jsonArray?.also { require(it.size <= count) }
                        ?.map { it.jsonPrimitive.content.trim().also { value -> require(value.length <= length) } }
                        ?.filter(String::isNotBlank).orEmpty()
                    if (exchange.requestURI.rawPath == "/related") {
                        val effectiveSnap = mirrorSwitcher.effectiveDomains(snapshot)
                        val handle = text("mangaHandle")
                        val stored = handle.takeIf { it.isNotEmpty() }?.let { mangaStore.get(it) }
                        val name = stored?.first ?: text("source").also { require(sourceIdPattern.matches(it)) }
                        val source = context.parsers.findSource(name) ?: throw NoSuchElementException()
                        val manga = stored?.second
                        val seedTitle = manga?.title ?: text("title").trim().also { require(it.length <= 250) }
                        val seedAltTitles = manga?.altTitles?.toList().orEmpty().ifEmpty { strings("altTitles", 8, 250) }
                        val seedAuthors = (manga?.authors ?: emptySet()).ifEmpty { strings("authors", 10, 120).toSet() }
                        val bodyTags = body["tags"]?.jsonArray?.take(40)?.mapNotNull { el ->
                            val obj = el as? JsonObject ?: return@mapNotNull null
                            val t = obj["title"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
                            val k = obj["key"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
                            if (t.isNotEmpty() || k.isNotEmpty()) k to t else null
                        }.orEmpty()
                        val seedTags = manga?.tags?.map { it.key to it.title }?.ifEmpty { bodyTags } ?: bodyTags
                        val seedContentRating = manga?.contentRating ?: text("contentRating").let { raw ->
                            ContentRating.entries.firstOrNull { it.name == raw }
                        }
                        val seedAdult = seedContentRating == ContentRating.ADULT
                        val excludeKeys = strings("excludeKeys", 500, 120).toSet()
                        val preferredSources = strings("sources", 45, 80)
                        val requestedLocale = primarySourceLocale(text("locale").ifEmpty { source.locale })
                        val mangaKeyUrl = manga?.url ?: text("url").trim()
                        val relatedKey = "${effectiveSnap.generation}:$name:${mangaKeyUrl.ifEmpty { seedTitle.lowercase(java.util.Locale.ROOT) }}:$requestedLocale:$seedAdult"

                        fun sendRelatedResponse(entry: CachedRelated) {
                            val filtered = if (excludeKeys.isEmpty()) entry.ranked else entry.ranked.filterNot { "${it.source}:${it.manga.id}" in excludeKeys }
                            exchange.send(200, buildJsonObject {
                                put("strategy", entry.strategy)
                                put("searchedSources", entry.searchedSources)
                                put("items", buildJsonArray {
                                    filtered.forEach { hit ->
                                        add(buildJsonObject {
                                            mangaJson(hit.source, hit.manga, hit.score).forEach { (k, v) -> put(k, v) }
                                            put("matchReason", hit.reason)
                                        })
                                    }
                                })
                            })
                        }

                        val cachedHit = relatedCache[relatedKey]?.takeIf { System.nanoTime() - it.storedAt < relatedCacheTtlNs }
                        if (cachedHit != null) {
                            sendRelatedResponse(cachedHit)
                            return@createContext
                        }

                        val mine = CompletableFuture<CachedRelated>()
                        val inFlight = fetchingRelated.putIfAbsent(relatedKey, mine)
                        val resolved = if (inFlight != null) {
                            try {
                                inFlight.get(6, TimeUnit.SECONDS)
                            } catch (e: ExecutionException) {
                                throw (e.cause as? Exception) ?: e
                            }
                        } else {
                            try {
                                val computed = run {
                                    val candidates = CopyOnWriteArrayList<RelatedCandidate>()
                                    val strategyRef = AtomicReference("related")
                                    val primaryFailure = AtomicReference<Exception?>(null)
                                    val searchedSources = ConcurrentHashMap.newKeySet<String>().apply { add(name) }

                                    fun pickOrder(orders: Set<SortOrder>): SortOrder? =
                                        listOf(SortOrder.UPDATED, SortOrder.NEWEST, SortOrder.RATING, SortOrder.POPULARITY)
                                            .firstOrNull { it in orders } ?: orders.firstOrNull()

                                    fun distinctCandidateCount(): Int = candidates.asSequence()
                                        .filter { !(it.source == name && manga != null && it.manga.id == manga.id) }
                                        .map { "${it.source}:${it.manga.id}" }.distinct().count()

                                    // Phase A: parallel speculative execution (direct + parallel community resolve + same-source tags/author)
                                    val phaseStart = System.nanoTime()
                                    val phaseACompletion = ExecutorCompletionService<String>(searchWorkers)
                                    val phaseAFutures = mutableListOf<Future<String>>()
                                    fun submitPhaseA(label: String, work: () -> Unit) {
                                        try {
                                            phaseAFutures += phaseACompletion.submit(Callable {
                                                work()
                                                label
                                            })
                                        } catch (_: RejectedExecutionException) { }
                                    }

                                    if (manga != null) {
                                        submitPhaseA("direct") {
                                            val start = System.nanoTime()
                                            try {
                                                val direct = captureListCounts(name, searchContext.withDomains(effectiveSnap)) { ctx ->
                                                    val parser = ctx.newParserInstance(source)
                                                    runBlocking { parser.getRelatedManga(manga) }
                                                }.filter { it.id != manga.id }
                                                sourceScores.record(name, if (direct.isEmpty()) "empty" else "ok", TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start))
                                                direct.forEach { candidates += RelatedCandidate(name, it, directRelated = true) }
                                            } catch (e: Exception) {
                                                primaryFailure.compareAndSet(null, e)
                                            }
                                        }
                                    }

                                    if (mangaKeyUrl.isNotEmpty()) {
                                        submitPhaseA("community") {
                                            val hints = communitySimilar.fetchPublicSimilar(name, mangaKeyUrl)
                                                .filter { seedAdult || !it.nsfw }
                                            if (hints.isNotEmpty()) {
                                                val curatedByName = context.parsers.sources.filter(::isCuratedSource).associateBy { it.name }
                                                val preferredSet = preferredSources.toSet()
                                                val resolveTasks = mutableListOf<Future<Unit>>()
                                                val resolveDeadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(1600)
                                                for (hint in hints.take(6)) {
                                                    val linkPair = hint.sourceLinks.firstOrNull { it.first in preferredSet && it.first in curatedByName }
                                                        ?: hint.sourceLinks.firstOrNull { it.first == name && it.first in curatedByName }
                                                        ?: hint.sourceLinks.firstOrNull { it.first in curatedByName && primarySourceLocale(curatedByName[it.first]?.locale) == requestedLocale }
                                                        ?: hint.sourceLinks.firstOrNull { it.first in curatedByName }
                                                    if (linkPair != null) {
                                                        val (linkSource, linkKey) = linkPair
                                                        try {
                                                            resolveTasks += alternativesWorkers.submit(Callable {
                                                                val res = runCatching {
                                                                    val full = if (linkKey.startsWith("http://") || linkKey.startsWith("https://")) linkKey else {
                                                                        val dom = context.withDomains(effectiveSnap).newParserInstance(curatedByName.getValue(linkSource)).domain
                                                                        "https://$dom/${linkKey.trimStart('/')}"
                                                                    }
                                                                    runBlocking { searchContext.withDomains(effectiveSnap).resolveLink(full) }
                                                                }.getOrNull()
                                                                if (res != null) {
                                                                    searchedSources += linkSource
                                                                    candidates += RelatedCandidate(linkSource, res, communityScore = hint.score.coerceAtLeast(0.6))
                                                                }
                                                            })
                                                        } catch (_: RejectedExecutionException) { }
                                                    }
                                                }
                                                resolveTasks.forEach { rf ->
                                                    val rem = (resolveDeadline - System.nanoTime()).coerceAtLeast(60_000_000L)
                                                    try { rf.get(rem, TimeUnit.NANOSECONDS) } catch (_: Exception) { rf.cancel(true) }
                                                }
                                            }
                                        }
                                    }

                                    if (seedTags.isNotEmpty() || seedAuthors.isNotEmpty()) {
                                        submitPhaseA("same_source") {
                                            val meta = capabilityCache.get(context, source)
                                            val order = pickOrder(meta.sortOrders)
                                            if (order != null) {
                                                val caps = meta.capabilities
                                                val parser = searchContext.withDomains(effectiveSnap).newParserInstance(source)
                                                val matchedTags = try {
                                                    runBlocking { selectSimilarTags(seedTags, loadOptions(source, parser, effectiveSnap).availableTags) }
                                                } catch (e: Exception) {
                                                    primaryFailure.compareAndSet(null, e)
                                                    emptyList()
                                                }
                                                val tagTasks = mutableListOf<Future<Unit>>()
                                                val tagDeadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(1800)
                                                fun submitTag(work: () -> Unit) {
                                                    try { tagTasks += alternativesWorkers.submit(Callable { work() }) } catch (_: RejectedExecutionException) { }
                                                }
                                                if (caps.isMultipleTagsSupported && matchedTags.size >= 2) {
                                                    submitTag {
                                                        captureListCounts(name, searchContext.withDomains(effectiveSnap)) { ctx ->
                                                            val p = ctx.newParserInstance(source)
                                                            runBlocking { p.getList(0, order, MangaListFilter(tags = matchedTags.take(2).toSet())) }
                                                        }.forEach { candidates += RelatedCandidate(name, it) }
                                                    }
                                                } else if (matchedTags.isNotEmpty()) {
                                                    submitTag {
                                                        captureListCounts(name, searchContext.withDomains(effectiveSnap)) { ctx ->
                                                            val p = ctx.newParserInstance(source)
                                                            runBlocking { p.getList(0, order, MangaListFilter(tags = setOf(matchedTags.first()))) }
                                                        }.forEach { candidates += RelatedCandidate(name, it) }
                                                    }
                                                }
                                                if (seedAuthors.isNotEmpty() && caps.isAuthorSearchSupported) {
                                                    submitTag {
                                                        captureListCounts(name, searchContext.withDomains(effectiveSnap)) { ctx ->
                                                            val p = ctx.newParserInstance(source)
                                                            runBlocking { p.getList(0, order, MangaListFilter(author = seedAuthors.first())) }
                                                        }.forEach { candidates += RelatedCandidate(name, it, authorHit = true) }
                                                    }
                                                } else if (caps.isMultipleTagsSupported && matchedTags.size >= 2) {
                                                    submitTag {
                                                        captureListCounts(name, searchContext.withDomains(effectiveSnap)) { ctx ->
                                                            val p = ctx.newParserInstance(source)
                                                            runBlocking { p.getList(0, order, MangaListFilter(tags = setOf(matchedTags.first()))) }
                                                        }.forEach { candidates += RelatedCandidate(name, it) }
                                                    }
                                                }
                                                tagTasks.forEach { tf ->
                                                    val rem = (tagDeadline - System.nanoTime()).coerceAtLeast(60_000_000L)
                                                    try { tf.get(rem, TimeUnit.NANOSECONDS) } catch (_: Exception) { tf.cancel(true) }
                                                }
                                            }
                                        }
                                    }

                                    var pendingA = phaseAFutures.size
                                    var directDone = manga == null
                                    var phaseADeadline = phaseStart + TimeUnit.MILLISECONDS.toNanos(2500)
                                    while (pendingA > 0) {
                                        val rem = phaseADeadline - System.nanoTime()
                                        if (rem <= 0L) break
                                        val finished = try {
                                            phaseACompletion.poll(rem, TimeUnit.NANOSECONDS)
                                        } catch (_: InterruptedException) {
                                            null
                                        } ?: break
                                        pendingA--
                                        val label = runCatching { finished.get() }.getOrNull()
                                        if (label == "direct") {
                                            directDone = true
                                            val directDistinct = candidates.asSequence()
                                                .filter { it.directRelated && !(it.source == name && manga != null && it.manga.id == manga.id) }
                                                .map { "${it.source}:${it.manga.id}" }.distinct().count()
                                            if (directDistinct >= 8) {
                                                phaseADeadline = minOf(phaseADeadline, System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(200))
                                            }
                                        }
                                        val nowDistinct = distinctCandidateCount()
                                        if (nowDistinct >= 12 && (directDone || System.nanoTime() - phaseStart >= TimeUnit.MILLISECONDS.toNanos(900))) {
                                            phaseADeadline = minOf(phaseADeadline, System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(200))
                                        }
                                    }
                                    phaseAFutures.forEach { if (!it.isDone) it.cancel(true) }

                                    if (candidates.none { it.directRelated } && candidates.isNotEmpty()) {
                                        strategyRef.set("tags")
                                    }

                                    // Phase B: multi-source fallback only if Phase A yielded < 10 distinct candidates
                                    val distinctSoFar = distinctCandidateCount()
                                    if (distinctSoFar < 10) {
                                        val available = context.parsers.sources.filter { it.name != name && isCuratedSource(it) }
                                            .sortedWith(
                                                compareByDescending<ParserMangaSource> { filterOptions.get("${effectiveSnap.generation}:${it.name}") != null }
                                                    .thenByDescending { sourceScores.compositeScore(it.name) }
                                            )
                                        val byName = available.associateBy { it.name }
                                        val adultOrigin = source.contentType in setOf(ContentType.HENTAI, ContentType.DOUJINSHI, ContentType.ARTIST_CG, ContentType.GAME_CG)
                                        val sameTypeAndLocale = available.filter {
                                            (primarySourceLocale(it.locale) == requestedLocale) &&
                                                (adultOrigin == (it.contentType in setOf(ContentType.HENTAI, ContentType.DOUJINSHI, ContentType.ARTIST_CG, ContentType.GAME_CG)))
                                        }
                                        val sameLocale = available.filter { primarySourceLocale(it.locale) == requestedLocale }
                                        val extraSources = (preferredSources.mapNotNull(byName::get).filter {
                                            primarySourceLocale(it.locale) == requestedLocale && (!adultOrigin || it.contentType in setOf(ContentType.HENTAI, ContentType.DOUJINSHI, ContentType.ARTIST_CG))
                                        } + sameTypeAndLocale + sameLocale).distinctBy { it.name }.take(4)

                                        if (extraSources.isNotEmpty()) {
                                            if (candidates.none { it.directRelated }) strategyRef.set("multi_source")
                                            val phaseBCompletion = ExecutorCompletionService<Int>(searchWorkers)
                                            val phaseBFutures = mutableListOf<Future<Int>>()
                                            var phaseBDeadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(2200)
                                            extraSources.forEach { extra ->
                                                try {
                                                    phaseBFutures += phaseBCompletion.submit(Callable {
                                                        val start = System.nanoTime()
                                                        var added = 0
                                                        try {
                                                            val meta = capabilityCache.get(context, extra)
                                                            val order = pickOrder(meta.sortOrders) ?: return@Callable 0
                                                            val caps = meta.capabilities
                                                            val p = searchContext.withDomains(effectiveSnap).newParserInstance(extra)
                                                            val matched = runCatching {
                                                                runBlocking { selectSimilarTags(seedTags, loadOptions(extra, p, effectiveSnap).availableTags) }
                                                            }.getOrDefault(emptyList())
                                                            val list = captureListCounts(extra.name, searchContext.withDomains(effectiveSnap)) { ctx ->
                                                                val p2 = ctx.newParserInstance(extra)
                                                                when {
                                                                    caps.isMultipleTagsSupported && matched.size >= 2 ->
                                                                        runBlocking { p2.getList(0, order, MangaListFilter(tags = matched.take(2).toSet())) }
                                                                    matched.isNotEmpty() ->
                                                                        runBlocking { p2.getList(0, order, MangaListFilter(tags = setOf(matched.first()))) }
                                                                    seedAuthors.isNotEmpty() && caps.isAuthorSearchSupported ->
                                                                        runBlocking { p2.getList(0, order, MangaListFilter(author = seedAuthors.first())) }
                                                                    else -> emptyList()
                                                                }
                                                            }
                                                            sourceScores.record(extra.name, if (list.isEmpty()) "empty" else "ok", TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start))
                                                            searchedSources += extra.name
                                                            val topItems = list.take(15)
                                                            topItems.forEach { candidates += RelatedCandidate(extra.name, it) }
                                                            added = topItems.size
                                                        } catch (e: Exception) {
                                                            val st = if (classifyError(e).status in setOf(401, 403)) "protected" else "error"
                                                            sourceScores.record(extra.name, st, TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start))
                                                        }
                                                        added
                                                    })
                                                } catch (_: RejectedExecutionException) { }
                                            }
                                            var pendingB = phaseBFutures.size
                                            while (pendingB > 0) {
                                                val rem = phaseBDeadline - System.nanoTime()
                                                if (rem <= 0L) break
                                                val doneB = try {
                                                    phaseBCompletion.poll(rem, TimeUnit.NANOSECONDS)
                                                } catch (_: InterruptedException) {
                                                    null
                                                } ?: break
                                                pendingB--
                                                val added = runCatching { doneB.get() }.getOrDefault(0)
                                                if (added > 0 && distinctCandidateCount() >= 12) {
                                                    phaseBDeadline = minOf(phaseBDeadline, System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(250))
                                                }
                                            }
                                            phaseBFutures.forEach { if (!it.isDone) it.cancel(true) }
                                        }
                                    }

                                    val err = primaryFailure.get()
                                    if (candidates.isEmpty() && err != null && classifyError(err).status in setOf(401, 403, 429)) {
                                        throw err
                                    }
                                    val ranked = rankRelatedCandidates(
                                        seedId = manga?.id ?: Long.MIN_VALUE,
                                        seedSource = name,
                                        seedTitle = seedTitle,
                                        seedAltTitles = seedAltTitles,
                                        seedAuthors = seedAuthors,
                                        seedTags = seedTags,
                                        seedAdult = seedAdult,
                                        excludeKeys = emptySet(),
                                        candidates = candidates.toList(),
                                        sourceQuality = sourceScores::compositeScore,
                                    )
                                    CachedRelated(
                                        strategy = strategyRef.get(),
                                        searchedSources = searchedSources.size,
                                        ranked = ranked,
                                        storedAt = System.nanoTime(),
                                    )
                                }
                                if (computed.ranked.isNotEmpty()) {
                                    relatedCache[relatedKey] = computed
                                }
                                mine.complete(computed)
                                computed
                            } catch (e: Exception) {
                                mine.completeExceptionally(e)
                                throw e
                            } finally {
                                fetchingRelated.remove(relatedKey, mine)
                            }
                        }
                        sendRelatedResponse(resolved)
                    } else {
                        val effectiveSnap = mirrorSwitcher.effectiveDomains(snapshot)
                        val title = text("title").trim()
                        val exclude = text("excludeSource")
                        val locale = text("locale")
                        val sortOrder = text("sortOrder").ifEmpty { "BEST_MATCH" }
                        val referenceChapters = body["referenceChapters"]?.jsonPrimitive?.intOrNull?.takeIf { it > 0 }
                        val seedCoverUrl = text("seedCoverUrl").takeIf { it.length <= 2048 }
                        require(title.isNotEmpty() && title.length <= 250 && exclude.length <= 80 && locale.length <= 20 && sortOrder.length <= 40)
                        val altTitles = strings("altTitles", 8, 250)
                        val titles = (listOf(title) + altTitles).distinct()
                        val preferred = strings("sources", 45, 80)
                        val available = context.parsers.sources.filter { it.name != exclude && isCuratedSource(it) }
                        val byName = available.associateBy { it.name }
                        val preferredSources = preferred.mapNotNull(byName::get)
                        val origin = context.parsers.findSource(exclude)
                        val sameType = available.filter { origin == null || it.contentType == origin.contentType }
                            .sortedByDescending { sourceScores.compositeScore(it.name) }
                        val preferredSame = preferredSources.filter { origin == null || it.contentType == origin.contentType }
                        val general = setOf("MANGAHERE", "MANGATOWN", "MANGAPILL", "MANGAFREAK", "MANGAPARK",
                            "MANGAKATANA", "BATOTO", "MANGABUDDY", "CUUTRUYEN", "OTRUYEN", "HANGTRUYEN", "TRUYENQQ",
                            "TRUYENGG", "CMANGA", "TOPTRUYEN", "GOCTRUYENTRANH", "MANGABALL_VI")
                        val reqLoc = primarySourceLocale(locale)
                        val matching = if (reqLoc.isNotEmpty()) {
                            sameType.filter { primarySourceLocale(it.locale) == reqLoc }
                        } else {
                            sameType.filter { primarySourceLocale(it.locale) == "en" || it.locale.isNullOrEmpty() }
                        }
                        val priority = if (reqLoc.isNotEmpty()) {
                            preferredSame.filter { primarySourceLocale(it.locale) == reqLoc || it.locale.isNullOrEmpty() }.take(8) +
                                matching.filter { it.name in general } + matching
                        } else {
                            preferredSame.filter { primarySourceLocale(it.locale) == "en" || it.locale.isNullOrEmpty() }.take(6) +
                                matching.filter { it.name in general } + preferredSame.take(6) + matching
                        }
                        val sources = (priority + preferredSame + sameType + preferredSources + available)
                            .asSequence().distinctBy { it.name }
                            .filter { capabilityCache.get(context, it).capabilities.isSearchSupported }
                            .take(16).toList()
                        if (!searchPermit.tryAcquire(6, TimeUnit.SECONDS)) { exchange.send(429, problem("search_busy")); return@createContext }
                        val jobs = mutableListOf<Future<List<AlternativeCandidate>>>()
                        val hits = mutableListOf<AlternativeCandidate>()
                        var completed = 0
                        val searchStarted = System.nanoTime()
                        val seedHashFuture: Future<Long?>? = seedCoverUrl?.let { url ->
                            coverHashes[url]?.let { CompletableFuture.completedFuture(it) } ?: runCatching {
                                countWorkers.submit(Callable {
                                    runCatching {
                                        if (exclude.isNotEmpty()) computeCoverHash(exclude, url) else null
                                    }.getOrNull()
                                })
                            }.getOrNull()
                        }
                        try {
                            val queue = ExecutorCompletionService<List<AlternativeCandidate>>(alternativesWorkers)
                            val hardDeadline = searchStarted + TimeUnit.MILLISECONDS.toNanos(9_000)
                            sources.forEach { source ->
                                try {
                                    jobs += queue.submit(Callable {
                                        val srcStart = System.nanoTime()
                                        try {
                                            val parser = searchContext.withDomains(effectiveSnap).newParserInstance(source)
                                            val order = parser.availableSortOrders.first()
                                            val queries = selectAlternativeQueries(title, altTitles, source.locale ?: locale)
                                            var bestItems = emptyList<AlternativeCandidate>()
                                            for (q in queries) {
                                                val rawItems = captureListCounts(source.name, searchContext.withDomains(effectiveSnap)) { ctx ->
                                                    ctx.newParserInstance(source).let { qp ->
                                                        runBlocking { qp.getList(0, order, MangaListFilter(query = q)) }
                                                    }
                                                }
                                                val matched = rawItems.asSequence().take(80).distinctBy { it.id }.mapNotNull { item ->
                                                    val score = titles.maxOf { ref ->
                                                        (listOf(item.title) + item.altTitles.take(12)).maxOf { titleMatch(ref, it.take(250)) }
                                                    }
                                                    if (score < 0.38) null else AlternativeCandidate(
                                                        source = source.name,
                                                        manga = item,
                                                        matchScore = score,
                                                        chaptersCount = item.chapters?.size ?: chapterCounts.get(source.name, item.id),
                                                        sourceQuality = sourceScores.compositeScore(source.name),
                                                    )
                                                }.sortedByDescending { it.matchScore }.take(3).toList()
                                                if (matched.isNotEmpty()) {
                                                    bestItems = (bestItems + matched).distinctBy { it.manga.id }.sortedByDescending { it.matchScore }.take(3)
                                                }
                                                if (bestItems.any { it.matchScore >= 0.48 }) break
                                            }
                                            sourceScores.record(source.name, if (bestItems.isEmpty()) "empty" else "ok", TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - srcStart))
                                            bestItems
                                        } catch (e: Exception) {
                                            val st = if (classifyError(e).status in setOf(401, 403)) "protected" else "error"
                                            sourceScores.record(source.name, st, TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - srcStart))
                                            throw e
                                        }
                                    })
                                } catch (_: RejectedExecutionException) { /* bounded queue full */ }
                            }
                            var dynamicDeadline = hardDeadline
                            repeat(jobs.size) {
                                val now = System.nanoTime()
                                val left = dynamicDeadline - now
                                val done = if (left > 0) queue.poll(left, TimeUnit.NANOSECONDS) else queue.poll()
                                if (done == null) return@repeat
                                try {
                                    hits += done.get()
                                    completed++
                                } catch (_: ExecutionException) { }
                                val elapsedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - searchStarted)
                                if (completed >= (jobs.size * 3 / 4).coerceAtLeast(1) && hits.count { it.matchScore >= 0.72 } >= 5 && elapsedMs >= 2500) {
                                    dynamicDeadline = minOf(dynamicDeadline, System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(750))
                                }
                            }
                        } finally {
                            jobs.forEach { if (!it.isDone) it.cancel(true) }
                            alternativesWorkers.purge()
                            searchPermit.release()
                        }

                        val prelim = sortAlternativeCandidates(hits, "BEST_MATCH", referenceChapters).take(36)
                        val seedHash = seedHashFuture?.let { fut ->
                            runCatching { fut.get(400, TimeUnit.MILLISECONDS) }.getOrNull().also {
                                if (!fut.isDone) fut.cancel(true)
                            }
                        }
                        val enrichDeadline = minOf(
                            System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(2_000),
                            searchStarted + TimeUnit.MILLISECONDS.toNanos(11_500),
                        )
                        val enrichTasks = prelim.take(6).mapIndexed { idx, cand ->
                            idx to if (cand.chaptersCount != null && (seedHash == null || sequenceOf(cand.manga.largeCoverUrl, cand.manga.coverUrl).filterNotNull().firstOrNull()?.let { coverHashes[it] } != null)) {
                                CompletableFuture.completedFuture(cand)
                            } else {
                                val fut = CompletableFuture<AlternativeCandidate>()
                                try {
                                    countWorkers.execute {
                                        var count = cand.chaptersCount ?: chapterCounts.get(cand.source, cand.manga.id)
                                        if (count == null && cand.source !in countBlocked && System.nanoTime() < enrichDeadline) {
                                            val srcObj = context.parsers.findSource(cand.source)
                                            if (srcObj != null) {
                                                runCatching {
                                                    val p = countContext.withDomains(effectiveSnap).newParserInstance(srcObj)
                                                    val det = runBlocking { p.getDetails(cand.manga) }
                                                    det.chapters?.size?.let { c ->
                                                        count = c
                                                        chapterCounts.put(cand.source, cand.manga.id, c)
                                                    }
                                                }.onFailure { err ->
                                                    if (chapterCountFailure(err) == "blocked") countBlocked.add(cand.source)
                                                }
                                            }
                                        }
                                        val candCoverUrl = sequenceOf(cand.manga.largeCoverUrl, cand.manga.coverUrl).filterNotNull().firstOrNull()
                                        val candHash = if (seedHash != null && candCoverUrl != null && System.nanoTime() < enrichDeadline) {
                                            coverHashes[candCoverUrl] ?: runCatching { computeCoverHash(cand.source, candCoverUrl) }.getOrNull()
                                        } else null
                                        val isCoverMatch = seedHash != null && candHash != null && CoverHash.similarity(seedHash, candHash) >= 0.82
                                        fut.complete(cand.copy(chaptersCount = count, coverMatch = isCoverMatch))
                                    }
                                } catch (_: RejectedExecutionException) {
                                    fut.complete(cand)
                                }
                                fut
                            }
                        }
                        val enriched = prelim.toMutableList()
                        try {
                            for ((idx, fut) in enrichTasks) {
                                val rem = (enrichDeadline - System.nanoTime()).coerceAtLeast(40_000_000L)
                                runCatching { enriched[idx] = fut.get(rem, TimeUnit.NANOSECONDS) }
                            }
                        } finally {
                            for ((_, fut) in enrichTasks) {
                                if (!fut.isDone) fut.cancel(true)
                            }
                        }
                        val sortedOut = sortAlternativeCandidates(enriched, sortOrder, referenceChapters)
                        exchange.send(200, buildJsonObject {
                            put("searchedSources", sources.size); put("failedSources", sources.size - completed)
                            put("items", buildJsonArray {
                                sortedOut.forEach { add(mangaJson(it.source, it.manga, it.matchScore, it.coverMatch, it.chaptersCount)) }
                            })
                        })
                    }
                } catch (e: ProtectedSourceException) {
                    exchange.send(403, problem("protected_source", blockedUrlFrom(e)))
                } catch (_: NoSuchElementException) {
                    exchange.send(404, problem("unknown_handle"))
                } catch (_: IllegalArgumentException) {
                    exchange.send(400, problem("invalid_request"))
                } catch (e: Exception) {
                    exchange.sendError(e)
                }
            } else if (exchange.requestMethod == "POST" && exchange.requestURI.rawPath in setOf("/global-search", "/sources/probe")) {
                val global = exchange.requestURI.rawPath == "/global-search"
                val permit = if (global) globalSearchPermit else probePermit
                if (!permit.tryAcquire()) { exchange.send(429, problem("search_busy")); return@createContext }
                try {
                    val body = exchange.readObject()
                    val names = body.stringList("sources", if (global) 40 else 25)
                    val explicit = names.mapNotNull { context.parsers.findSource(it) }.filter { !it.isBroken }
                    if (!global) {
                        require(names.isNotEmpty() && explicit.size == names.size)
                        val results = runSourceBatch(explicit, null, snapshot)
                        exchange.send(200, buildJsonObject { put("results", JsonArray(results.map { it.healthJson() })) })
                    } else {
                        val query = body.getValue("query").jsonPrimitive.content.trim().also { require(it.length in 1..250) }
                        val locale = body["locale"]?.jsonPrimitive?.contentOrNull.orEmpty().also { require(it.length <= 25) }
                        val adult = body["includeHentai"]?.jsonPrimitive?.booleanOrNull == true
                        val general = preferredCatalogSources
                        val candidates = if ("sources" in body) explicit else context.parsers.sources.sortedWith(
                            compareByDescending<ParserMangaSource> { locale.isNotEmpty() && primarySourceLocale(it.locale) == primarySourceLocale(locale) && it.name in general }
                                .thenBy { general.indexOf(it.name).takeIf { index -> index >= 0 } ?: Int.MAX_VALUE }
                                .thenByDescending { primarySourceLocale(it.locale) == primarySourceLocale(locale) }
                                .thenByDescending { sourceScores.compositeScore(it.name) })
                        val sources = candidates.asSequence().filter { source ->
                            isCuratedSource(source) && (adult || source.contentType.name !in setOf("HENTAI", "DOUJINSHI", "ARTIST_CG", "GAME_CG")) &&
                                capabilityCache.get(context, source).capabilities.isSearchSupported
                        }.take(20).toList()
                        val results = runSourceBatch(sources, query, snapshot)
                        val reachable = results.filter { it.status == "ok" || it.status == "empty" }
                        val groups = reachable.filter { it.items.isNotEmpty() }.map { row ->
                            val ranked = row.items.take(100).distinctBy { it.id }.map { item ->
                                item to titleMatch(query, item.title.take(250))
                            }.sortedByDescending { it.second }.take(12)
                            row to ranked
                        }.sortedByDescending { it.second.first().second }
                        exchange.send(200, buildJsonObject {
                            put("searched", results.size); put("reachable", reachable.size)
                            put("unreachableSources", JsonArray(results.filter { it.status == "error" || it.status == "protected" }.map { JsonPrimitive(it.source.name) }))
                            put("results", JsonArray(results.map { it.healthJson() }))
                            put("groups", buildJsonArray { groups.forEach { (row, items) -> add(buildJsonObject {
                                put("source", row.source.name); put("title", row.source.title); put("locale", row.source.locale)
                                put("items", JsonArray(items.map { (manga, score) -> mangaJson(row.source.name, manga, score) }))
                            }) } })
                        })
                    }
                } catch (_: NoSuchElementException) {
                    exchange.send(400, problem("invalid_request"))
                } catch (_: IllegalArgumentException) {
                    exchange.send(400, problem("invalid_request"))
                } catch (e: Exception) {
                    exchange.sendError(e)
                } finally { permit.release() }
            } else if (exchange.requestMethod == "POST" && exchange.requestURI.rawPath in setOf("/details", "/pages", "/page-url", "/image", "/cover")) {
                var errorSourceName: String? = null
                try {
                    val bytes = exchange.requestBody.readNBytes(6145)
                    require(bytes.size <= 6144)
                    val body = Json.parseToJsonElement(bytes.toString(Charsets.UTF_8)).jsonObject
                    val route = exchange.requestURI.rawPath
                    if (route == "/cover") {
                        val handle = body["imageHandle"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
                        if (handle.isNotEmpty()) {
                            coverStore.get(handle)?.let { (sourceName, coverUrl) ->
                                errorSourceName = sourceName
                                writeCoverResponse(exchange, fetchPublicCoverBytes(sourceName, coverUrl))
                                return@createContext
                            }
                            val (name, url) = imageStore.get(handle) ?: throw NoSuchElementException()
                            errorSourceName = name
                            writeCoverResponse(exchange, fetchSourceCoverBytes(name, url))
                        } else {
                            val sourceName = body["source"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
                            val rawUrl = body["url"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
                            require(sourceName.isNotEmpty() && sourceIdPattern.matches(sourceName) && rawUrl.length in 8..4096)
                            errorSourceName = sourceName
                            val validUrl = publicCover(rawUrl) ?: throw IllegalArgumentException("Invalid cover url")
                            writeCoverResponse(exchange, fetchSourceCoverBytes(sourceName, validUrl.toString()))
                        }
                        return@createContext
                    }
                    if (route == "/image" || route == "/page-url") {
                        val key = body[if (route == "/image") "imageHandle" else "pageHandle"]?.jsonPrimitive?.contentOrNull.orEmpty()
                        if (route == "/page-url") {
                            val (name, page) = pageStore.get(key) ?: throw NoSuchElementException()
                            errorSourceName = name
                            val srcObj = context.parsers.findSource(name) ?: throw NoSuchElementException()
                            val url = runBlocking { withMirrorFailover(srcObj, snapshot) { parser, _ -> parser.getPageUrl(page) } }
                            exchange.send(200, buildJsonObject { put("imageHandle", imageStore.issue(name, url)) })
                        } else {
                            coverStore.get(key)?.let { (sourceName, coverUrl) ->
                                errorSourceName = sourceName
                                writeCoverResponse(exchange, fetchPublicCoverBytes(sourceName, coverUrl))
                                return@createContext
                            }
                            val (name, url) = imageStore.get(key) ?: throw NoSuchElementException()
                            errorSourceName = name
                            writeCoverResponse(exchange, fetchSourceCoverBytes(name, url))
                        }
                        return@createContext
                    }
                    val details = route == "/details"
                    val key = body[if (details) "mangaHandle" else "chapterHandle"]?.jsonPrimitive?.contentOrNull.orEmpty()
                    if (details) {
                        val (name, manga) = mangaStore.get(key) ?: throw NoSuchElementException()
                        errorSourceName = name
                        val source = context.parsers.findSource(name) ?: throw NoSuchElementException()
                        val fast = body["fast"]?.jsonPrimitive?.booleanOrNull == true
                        val force = body["force"]?.jsonPrimitive?.booleanOrNull == true
                        val effSnap = mirrorSwitcher.effectiveDomains(snapshot)
                        val detailKey = "${effSnap.generation}:$name:${manga.id}:${manga.url}"
                        val cachedEntry = if (!force) {
                            detailsCache[detailKey]?.takeIf { System.nanoTime() - it.storedAt < TimeUnit.MINUTES.toNanos(3) }
                        } else null
                        val (result, activeParser, activeSnap) = if (cachedEntry != null) {
                            Triple(cachedEntry.manga, null as MangaParser?, effSnap)
                        } else {
                            coalesce(detailKey, fetchingDetails) {
                                if (!force) {
                                    detailsCache[detailKey]?.takeIf { System.nanoTime() - it.storedAt < TimeUnit.MINUTES.toNanos(3) }?.let {
                                        return@coalesce Triple(it.manga, null as MangaParser?, effSnap)
                                    }
                                }
                                runBlocking {
                                    withMirrorFailover(source, snapshot) { parser, eff ->
                                        Triple(withTransientRetry { parser.getDetails(manga) }, parser, eff)
                                    }
                                }
                            }
                        }
                        result.chapters?.size?.let { count ->
                            chapterCounts.put(name, manga.id, count)
                            if (result.id != manga.id) chapterCounts.put(name, result.id, count)
                        }
                        val tags = result.tags.ifEmpty { manga.tags }
                        val cachedCatalog = filterOptions.get("${activeSnap.generation}:${source.name}")?.availableTags
                        val (catalog, tagsRepaired) = if (cachedEntry != null && cachedEntry.tagsRepaired) {
                            cachedEntry.catalogTags to true
                        } else if (!needsDetailTagRepair(tags)) {
                            emptySet<MangaTag>() to true
                        } else if (!cachedCatalog.isNullOrEmpty()) {
                            cachedCatalog to true
                        } else if (fast) {
                            runCatching {
                                searchWorkers.execute {
                                    runCatching {
                                        runBlocking {
                                            val parserForOpts = context.withDomains(activeSnap).newParserInstance(source)
                                            loadOptions(source, parserForOpts, activeSnap)
                                        }
                                    }
                                }
                            }
                            emptySet<MangaTag>() to false
                        } else {
                            val optsCatalog = runBlocking {
                                kotlinx.coroutines.withTimeoutOrNull(3500) {
                                    try {
                                        val parserForOpts = activeParser ?: context.withDomains(activeSnap).newParserInstance(source)
                                        loadOptions(source, parserForOpts, activeSnap).availableTags
                                    } catch (e: kotlinx.coroutines.CancellationException) {
                                        throw e
                                    } catch (_: Exception) {
                                        emptySet()
                                    }
                                }.orEmpty()
                            }
                            optsCatalog to optsCatalog.isNotEmpty()
                        }
                        if (cachedEntry == null || (!cachedEntry.tagsRepaired && tagsRepaired)) {
                            detailsCache[detailKey] = CachedDetail(result, catalog, tagsRepaired, cachedEntry?.storedAt ?: System.nanoTime())
                        }
                        val detailTags = repairDetailTags(tags, catalog)
                        exchange.send(200, buildJsonObject {
                            mangaJson(name, result).forEach { (field, value) -> put(field, value) }
                            put("description", result.description?.let(::descriptionText))
                            put("source", name); put("url", result.url); put("publicUrl", result.publicUrl)
                            put("rating", result.rating.takeIf { it.isFinite() && it >= 0 })
                            put("state", result.state?.name); put("contentRating", result.contentRating?.name)
                            put("altTitles", JsonArray(result.altTitles.map(::JsonPrimitive)))
                            put("authors", JsonArray(result.authors.map(::JsonPrimitive)))
                            put("tags", buildJsonArray { detailTags.forEach { tag -> add(buildJsonObject {
                                put("key", tag.key); put("title", tag.title)
                            }) } })
                            put("coverUrl", result.coverUrl); put("largeCoverUrl", result.largeCoverUrl)
                            put("coverHandle", sequenceOf(result.largeCoverUrl, result.coverUrl, manga.coverUrl)
                                .filterNotNull().firstOrNull { it.startsWith("https://") || it.startsWith("http://") }
                                ?.let { imageStore.issue(name, it) } ?: savedCovers[key])
                            put("chapters", buildJsonArray { result.chapters.orEmpty().forEach { chapter -> add(buildJsonObject {
                                put("chapterHandle", chapterStore.issue(name, chapter)); put("id", chapter.id.toString())
                                put("title", chapter.title); put("number", chapter.number.takeIf { it.isFinite() }); put("branch", chapter.branch)
                                put("uploadDate", chapter.uploadDate.takeIf { it > 0 }); put("scanlator", chapter.scanlator)
                            }) } })
                        })
                    } else {
                        val (name, chapter) = chapterStore.get(key) ?: throw NoSuchElementException()
                        errorSourceName = name
                        val srcObj = context.parsers.findSource(name) ?: throw NoSuchElementException()
                        val effSnap = mirrorSwitcher.effectiveDomains(snapshot)
                        val pagesKey = "${effSnap.generation}:$name:${chapter.id}:${chapter.url}"
                        val cachedPages = pagesCache[pagesKey]?.takeIf { System.nanoTime() - it.storedAt < TimeUnit.MINUTES.toNanos(5) }
                        val result = if (cachedPages != null) {
                            cachedPages.pages
                        } else {
                            val fetched = coalesce(pagesKey, fetchingPages) {
                                pagesCache[pagesKey]?.takeIf { System.nanoTime() - it.storedAt < TimeUnit.MINUTES.toNanos(5) }?.let {
                                    return@coalesce it.pages
                                }
                                runBlocking { withMirrorFailover(srcObj, snapshot) { parser, _ -> withTransientRetry { parser.getPages(chapter) } } }
                            }
                            if (fetched.isNotEmpty()) {
                                pagesCache[pagesKey] = CachedPages(fetched, System.nanoTime())
                            }
                            fetched
                        }
                        exchange.send(200, buildJsonArray { result.forEach { page -> add(buildJsonObject {
                            put("pageHandle", pageStore.issue(name, page)); put("id", page.id.toString())
                        }) } })
                    }
                } catch (e: ProtectedSourceException) {
                    exchange.send(403, problem("protected_source", blockedUrlFrom(e, errorSourceName?.let(lastBlockedUrlBySource::get)), errorSourceName))
                } catch (e: NoSuchElementException) {
                    exchange.send(404, problem("unknown_handle"))
                } catch (e: IllegalArgumentException) {
                    exchange.send(400, problem("invalid_request"))
                } catch (e: Exception) {
                    exchange.sendError(e, verifyFallback(errorSourceName, e, snapshot), errorSourceName)
                }
            } else if (exchange.requestMethod == "GET" && exchange.requestURI.rawPath.matches(Regex("/sources/[A-Z0-9_]{1,80}/favicon"))) {
                val name = exchange.requestURI.rawPath.split('/')[2]
                val source = context.parsers.findSource(name)
                if (source == null) {
                    exchange.send(404, problem("unknown_source"))
                } else {
                    val effectiveSnap = mirrorSwitcher.effectiveDomains(snapshot)
                    val cacheKey = "fav:${effectiveSnap.generation}:$name"
                    val cached = faviconCache[cacheKey]
                    if (cached != null) {
                        writeCoverResponse(exchange, cached)
                        return@createContext
                    }
                    val failedAt = faviconMissing[name]
                    if (failedAt != null && System.nanoTime() - failedAt < TimeUnit.MINUTES.toNanos(5)) {
                        exchange.send(404, problem("favicon_missing"))
                        return@createContext
                    }
                    try {
                        val icon = coalesce(cacheKey, fetchingFavicons) {
                            faviconCache[cacheKey]?.let { return@coalesce it }
                            val parser = searchContext.withDomains(effectiveSnap).newParserInstance(source)
                            val declared = runCatching {
                                runBlocking { kotlinx.coroutines.withTimeout(4500) { parser.getFavicons() } }
                            }.getOrNull()
                            val candidates = buildList {
                                declared?.filter {
                                    val u = it.url.trim()
                                    val lower = u.lowercase(java.util.Locale.ROOT)
                                    (u.startsWith("https://") || u.startsWith("http://")) &&
                                        it.type?.lowercase(java.util.Locale.ROOT) != "svg" &&
                                        !lower.substringBefore('?').endsWith(".svg")
                                }?.sortedWith(
                                    compareBy<org.koitharu.kotatsu.parsers.model.Favicon> {
                                        if (it.size >= 32) 0 else 1
                                    }.thenBy { kotlin.math.abs((if (it.size > 0) it.size else 48) - 64) }
                                )?.map { it.url.trim() }?.let(::addAll)
                                val fallbackHost = runCatching { java.net.IDN.toASCII(parser.domain) }.getOrNull()?.takeIf { it.isNotBlank() }
                                if (fallbackHost != null) add("https://$fallbackHost/favicon.ico")
                            }.distinct().take(3)

                            var loaded: RawCover? = null
                            for (candidateUrl in candidates) {
                                val attempt = runCatching {
                                    val validUrl = publicCover(candidateUrl) ?: return@runCatching null
                                    val req = okhttp3.Request.Builder()
                                        .url(validUrl)
                                        .tag(org.koitharu.kotatsu.parsers.model.MangaSource::class.java, source)
                                        .build()
                                    searchContext.httpClient.newCall(req).execute().use { res ->
                                        if (!res.isSuccessful) return@runCatching null
                                        val mimeDecl = res.body.contentType()?.let { "${it.type}/${it.subtype}" }
                                        val limit = 2 * 1024 * 1024
                                        val bytes = res.body.byteStream().readNBytes(limit + 1)
                                        if (bytes.isEmpty() || bytes.size > limit) return@runCatching null
                                        val media = sniffIconMime(mimeDecl, bytes) ?: return@runCatching null
                                        RawCover(bytes, media)
                                    }
                                }.getOrNull()
                                if (attempt != null) {
                                    loaded = attempt
                                    break
                                }
                            }
                            loaded?.also { faviconCache[cacheKey] = it } ?: throw NoSuchElementException()
                        }
                        faviconMissing.remove(name)
                        writeCoverResponse(exchange, icon)
                    } catch (_: NoSuchElementException) {
                        faviconMissing[name] = System.nanoTime()
                        exchange.send(404, problem("favicon_missing"))
                    } catch (_: Exception) {
                        faviconMissing[name] = System.nanoTime()
                        exchange.send(404, problem("favicon_missing"))
                    }
                }
            } else if (exchange.requestMethod == "POST" && exchange.requestURI.rawPath.matches(Regex("/sources/[A-Z0-9_]{1,80}/list"))) {
                val name = exchange.requestURI.rawPath.split('/')[2]
                val source = context.parsers.findSource(name)
                if (source == null) exchange.send(404, problem("unknown_source"))
                else try {
                    val request = exchange.readObject(16384)
                    val offset = (request["offset"]?.jsonPrimitive?.int ?: 0).also { require(it in 0..50000) }
                    val pageIndex = request["pageIndex"]?.jsonPrimitive?.intOrNull?.also { require(it in 0..2000) }
                    fun text(key: String, limit: Int): String? = request[key]?.jsonPrimitive?.let {
                        require(it.isString && it.content.length <= limit)
                        it.content.trim().takeIf(String::isNotEmpty)
                    }
                    fun selected(key: String): Set<String> = request[key]?.jsonArray?.also { require(it.size <= 50) }
                        ?.map { it.jsonPrimitive.also { v -> require(v.isString && v.content.length in 1..256) }.content }?.toSet().orEmpty()
                    val effectiveSnap = mirrorSwitcher.effectiveDomains(snapshot)
                    val parser = context.withDomains(effectiveSnap).newParserInstance(source)
                    val wanted = text("order", 80)
                    val tolerant = request["tolerant"]?.jsonPrimitive?.booleanOrNull == true
                    val order = if (tolerant) {
                        AdvancedSearchEngine.resolveTolerantSortOrder(wanted, parser.availableSortOrders)
                    } else if (wanted == null) {
                        parser.availableSortOrders.first()
                    } else {
                        requireNotNull(parser.availableSortOrders.find { it.name == wanted })
                    }
                    val query = text("query", 250)
                    val caps = parser.filterCapabilities
                    val minChapters = request["minChapters"]?.jsonPrimitive?.let { value ->
                        require(!value.isString)
                        val threshold = value.int
                        if (tolerant) {
                            threshold.takeIf { it in 1..100_000 }
                        } else {
                            val supported = caps.isMinChaptersSupported || supportsNativeMinChapters(name)
                            if (!supported || threshold !in nativeChapterPresets || query != null) {
                                throw FilterRequestException("chapter_filter_unsupported", "Nguồn không hỗ trợ ngưỡng số chương này hoặc không thể kết hợp với từ khóa.")
                            }
                            threshold
                        }
                    }
                    val author = text("author", 200)
                    fun readYear(key: String): Int? = request[key]?.jsonPrimitive?.let {
                        require(!it.isString)
                        (it.intOrNull ?: throw IllegalArgumentException()).also { year -> require(year in 1900..2100) }
                    }
                    val year = readYear("year")
                    val yearFrom = readYear("yearFrom")
                    val yearTo = readYear("yearTo")
                    val originalLocale = request["originalLocale"]?.jsonPrimitive?.also {
                        require(it.isString && it.content.length in 1..32)
                    }?.content
                    val tags = selected("tags")
                    val excludes = selected("tagsExclude")
                    val genres = selected("genres")
                    val genresExclude = selected("genresExclude")
                    val titles = request["tagTitles"]?.jsonObject.orEmpty().also { map ->
                        require(map.size <= 50 && map.all { (k, v) -> k.length in 1..256 && v is JsonPrimitive && v.isString && v.content.length in 1..256 })
                    }
                    val states = selected("states").map(MangaState::valueOf).toSet()
                    val ratings = selected("contentRatings").map(ContentRating::valueOf).toSet()
                    val types = selected("contentTypes").map(ContentType::valueOf).toSet()
                    val demographics = selected("demographics").map(Demographic::valueOf).toSet()
                    val effectiveMinChapters: Int?
                    val tolerantPlan: AdvancedSearchEngine.TolerantPlan?
                    val filter: MangaListFilter
                    val resolvedLocale: java.util.Locale?
                    if (tolerant) {
                        val needOptions = tags.isNotEmpty() || excludes.isNotEmpty() || genres.isNotEmpty() || genresExclude.isNotEmpty() ||
                            states.isNotEmpty() || ratings.isNotEmpty() || types.isNotEmpty() || demographics.isNotEmpty() ||
                            originalLocale != null || author != null || year != null || yearFrom != null || yearTo != null
                        val options = if (needOptions) runBlocking { runCatching { loadOptions(source, parser, effectiveSnap) }.getOrNull() } else null
                        val titleMap = titles.mapNotNull { (k, v) -> (v as? JsonPrimitive)?.contentOrNull?.let { k to it } }.toMap()
                        val plan = AdvancedSearchEngine.buildTolerantPlan(
                            source = source, parser = parser, options = options, query = query,
                            genres = genres, genresExclude = genresExclude, tagKeys = tags, tagExcludeKeys = excludes,
                            tagTitles = titleMap, states = states, ratings = ratings, types = types,
                            demographics = demographics, author = author, year = year, yearFrom = yearFrom,
                            yearTo = yearTo, originalLocale = originalLocale, minChapters = minChapters,
                        )
                        tolerantPlan = plan
                        effectiveMinChapters = plan.nativeMinChapters
                        filter = plan.filter
                        resolvedLocale = plan.filter.originalLocale
                    } else {
                        tolerantPlan = null
                        effectiveMinChapters = minChapters
                        fun unsupported(code: String, msg: String): Nothing = throw FilterRequestException(code, msg)
                        if (tags.size > 1 && !caps.isMultipleTagsSupported) unsupported("multiple_tags_unsupported", "Nguồn này chỉ hỗ trợ chọn một thể loại.")
                        if (excludes.isNotEmpty() && !caps.isTagsExclusionSupported) unsupported("tags_exclusion_unsupported", "Nguồn này không hỗ trợ loại trừ thể loại.")
                        if (query != null && !caps.isSearchSupported) unsupported("search_unsupported", "Nguồn này không hỗ trợ tìm theo tên.")
                        if (author != null && !caps.isAuthorSearchSupported) unsupported("author_unsupported", "Nguồn này không hỗ trợ lọc tác giả.")
                        if (year != null && !caps.isYearSupported) unsupported("year_unsupported", "Nguồn này không hỗ trợ lọc theo năm.")
                        if ((yearFrom != null || yearTo != null) && !caps.isYearRangeSupported) unsupported("year_range_unsupported", "Nguồn này không hỗ trợ lọc khoảng năm.")
                        if (yearFrom != null && yearTo != null) require(yearFrom <= yearTo)
                        if (originalLocale != null && !caps.isOriginalLocaleSupported) unsupported("original_locale_unsupported", "Nguồn này không hỗ trợ lọc ngôn ngữ gốc.")
                        if (query != null && !caps.isSearchWithFiltersSupported &&
                            (tags.isNotEmpty() || excludes.isNotEmpty() || states.isNotEmpty() || ratings.isNotEmpty() || types.isNotEmpty() || demographics.isNotEmpty() || author != null ||
                                year != null || yearFrom != null || yearTo != null || originalLocale != null)) {
                            unsupported("search_with_filters_unsupported", "Nguồn này không hỗ trợ tìm theo chữ kèm bộ lọc cùng lúc.")
                        }
                        require(tags.intersect(excludes).isEmpty())
                        val selected = tags + excludes
                        val options = if (selected.isEmpty() && originalLocale == null) null else runBlocking { loadOptions(source, parser, effectiveSnap) }
                        val catalog = options?.availableTags.orEmpty()
                        resolvedLocale = originalLocale?.let { tag ->
                            options?.availableLocales?.find { it.toLanguageTag().equals(tag, true) }
                                ?: unsupported("unknown_locale", "Nguồn không có ngôn ngữ gốc này trong bộ lọc.")
                        }
                        val matched = selected.associateWith { key ->
                            catalogTag(catalog, key, titles[key]?.jsonPrimitive?.content)
                        }
                        if (matched.values.any { it == null }) unsupported("unknown_tag", "Nguồn không có thể loại này trong bộ lọc.")
                        fun resolve(keys: Set<String>) = keys.map { requireNotNull(matched[it]) }.toSet()
                        val included = resolve(tags)
                        val excluded = resolve(excludes)
                        require(included.intersect(excluded).isEmpty())
                        filter = MangaListFilter(query = query, tags = included, tagsExclude = excluded,
                            states = states, contentRating = ratings, types = types, demographics = demographics, author = author,
                            year = year ?: 0, yearFrom = yearFrom ?: 0, yearTo = yearTo ?: 0, originalLocale = resolvedLocale,
                            minChapters = effectiveMinChapters ?: 0)
                    }
                    val customSuffix = snapshot.suffixes[name]
                    val hasFilters = filter.query != null || filter.tags.isNotEmpty() || filter.tagsExclude.isNotEmpty() || filter.states.isNotEmpty() ||
                        filter.contentRating.isNotEmpty() || filter.types.isNotEmpty() || filter.demographics.isNotEmpty() || filter.author != null ||
                        filter.year != 0 || filter.yearFrom != 0 || filter.yearTo != 0 || resolvedLocale != null || effectiveMinChapters != null
                    val (entry, reusedEntry) = listParsers.acquireWithCapture(ListSessionKey(name, order.name, filter, effectiveMinChapters, snapshot.generation), offset) { firstPageSuffix, capInterceptor ->
                        val baseHttp = if (effectiveMinChapters == null && customSuffix == null) client else {
                            client.newBuilder().addInterceptor { chain ->
                                val original = chain.request()
                                var url = original.url
                                if (effectiveMinChapters != null) url = rewriteMinChapterUrl(url, effectiveMinChapters)
                                if (customSuffix != null && original.method == "GET" && url.host.equals(parser.domain, true) &&
                                    firstPageSuffix.compareAndSet(true, false)) {
                                    url = applyListStartSuffix(url, parser.domain, customSuffix, replacePath = !hasFilters)
                                }
                                chain.proceed(if (url == original.url) original else original.newBuilder().url(url).build())
                            }.build()
                        }
                        DesktopMangaLoaderContext(baseHttp.newBuilder().addInterceptor(capInterceptor).build())
                            .withDomains(effectiveSnap)
                            .newParserInstance(source)
                    }
                    val listStart = System.nanoTime()
                    val rawItems = synchronized(entry) {
                        try {
                            entry.capture.captured.clear()
                            runBlocking { withTransientRetry {
                                entry.firstPageSuffix.set(offset == 0 && customSuffix != null)
                                invokePagedList(entry.parser, offset, pageIndex, reusedEntry, order, filter)
                            } }.also { res ->
                                recordCapturedCounts(name, res, entry.capture.captured.toList())
                                sourceScores.record(name, if (res.isEmpty()) "empty" else "ok", TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - listStart))
                            }
                        } catch (e: Exception) {
                            val st = if (classifyError(e).status in setOf(401, 403)) "protected" else "error"
                            sourceScores.record(name, st, TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - listStart))
                            if (offset == 0 && effectiveMinChapters == null && customSuffix == null &&
                                mirrorSwitcher.shouldTrySwitch(source, snapshot, e) &&
                                mirrorSwitcher.trySwitch(context, source, snapshot) != null
                            ) {
                                listParsers.clear()
                                val switched = mirrorSwitcher.effectiveDomains(snapshot)
                                captureListCounts(name, context.withDomains(switched)) { ctx ->
                                    val retryParser = ctx.newParserInstance(source)
                                    runBlocking { withTransientRetry { retryParser.getList(offset, order, filter) } }
                                }.also { res ->
                                    sourceScores.record(name, if (res.isEmpty()) "empty" else "ok", TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - listStart))
                                }
                            } else throw e
                        } finally { entry.firstPageSuffix.set(false) }
                    }
                    val items = if (tolerantPlan != null) {
                        AdvancedSearchEngine.postFilterManga(rawItems, source, tolerantPlan) { id -> chapterCounts.get(name, id) }
                    } else rawItems
                    exchange.send(200, buildJsonArray {
                        items.forEach { add(mangaJson(name, it)) }
                    })
                } catch (e: ProtectedSourceException) {
                    exchange.send(403, problem("protected_source", blockedUrlFrom(e, lastBlockedUrlBySource[name]), name))
                } catch (e: IllegalArgumentException) {
                    exchange.send(400, problem("invalid_request"))
                } catch (e: Exception) {
                    exchange.sendError(e, verifyFallback(name, e, snapshot), name)
                }
            } else if (exchange.requestMethod != "GET") {
                exchange.responseHeaders.set("Allow", "GET")
                exchange.send(405, problem("method_not_allowed"))
            } else when (exchange.requestURI.rawPath) {
                "/health" -> exchange.send(200, buildJsonObject {
                    put("ok", true)
                    put("sourcesCount", context.parsers.sources.count(::isCuratedSource))
                })
                "/sources" -> {
                    val includeAll = exchange.requestURI.rawQuery?.contains("all=1") == true
                    val list = if (includeAll) {
                        context.parsers.sources.filter { !it.isBroken }.sortedWith(
                            compareByDescending<ParserMangaSource> { isCuratedSource(it) }
                                .thenBy { preferredCatalogSources.indexOf(it.name).takeIf { i -> i >= 0 } ?: Int.MAX_VALUE }
                                .thenBy { primarySourceLocale(it.locale).ifEmpty { "multi" } }
                        )
                    } else {
                        context.parsers.sources.filter(::isCuratedSource)
                    }
                    exchange.send(200, buildJsonArray {
                        list.forEach { source -> add(buildJsonObject {
                            put("name", source.name)
                            put("title", source.title)
                            put("locale", primarySourceLocale(source.locale).ifEmpty { "multi" })
                            put("contentType", source.contentType.name)
                            put("isBroken", source.isBroken)
                        }) }
                    })
                }
                else -> exchange.send(404, problem("not_found"))
            }
        } catch (t: Throwable) {
            t.printStackTrace(System.err)
            if (t is OutOfMemoryError) {
                rawPages.clear()
                resolvedPages.clear()
                coverCache.clear()
            }
            runCatching {
                if (exchange.responseCode == -1) {
                    exchange.send(500, buildJsonObject {
                        put("error", "bridge_internal_error")
                        put("message", "Bộ giải mã nguồn gặp sự cố tạm thời, vui lòng thử lại.")
                    })
                }
            }
        } finally { exchange.close() }
    }
    Runtime.getRuntime().addShutdownHook(Thread {
        server.stop(0)
        workers.shutdownNow()
        searchWorkers.shutdownNow()
        alternativesWorkers.shutdownNow()
        countWorkers.shutdownNow()
        prefetchWorkers.shutdownNow()
        dohDns.shutdown()
        hashCoverClient.dispatcher.executorService.shutdownNow()
        hashCoverClient.connectionPool.evictAll()
        mirrorProbeClient.dispatcher.executorService.shutdownNow()
        mirrorProbeClient.connectionPool.evictAll()
        client.dispatcher.executorService.shutdownNow()
        client.connectionPool.evictAll()
        runCatching { httpCache?.close() }
    })
    server.start()
    println("KOTATSU_BRIDGE_PORT=${server.address.port}")
    if (System.getenv("KOTATSU_WATCH_STDIN") == "1") {
        Thread {
            runCatching { while (System.`in`.read() != -1) {} }
            server.stop(0)
            Runtime.getRuntime().halt(0)
        }.apply { isDaemon = true }.start()
    }
}
