// parser-bridge/src/main/kotlin/desktop/kotatsu/DesktopHttpStack.kt
// Kotlin / Android-parity OkHttp stack (DoH, CookieJar, RateLimit, CacheLimit, MirrorSwitcher, CoverHash, SourceRanker) / JVM 17 / Windows
package desktop.kotatsu

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.IDN
import java.net.InetAddress
import java.net.UnknownHostException
import java.nio.ByteBuffer
import java.security.SecureRandom
import java.security.cert.X509Certificate
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.util.IdentityHashMap
import java.util.Locale
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.ExecutionException
import java.util.concurrent.TimeUnit
import javax.imageio.ImageIO
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import org.jsoup.Jsoup
import org.koitharu.kotatsu.parsers.model.Manga
import java.net.Proxy
import okhttp3.CacheControl
import okhttp3.Cookie
import okhttp3.CookieJar
import okhttp3.Dns
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.koitharu.kotatsu.parsers.MangaParser
import org.koitharu.kotatsu.parsers.exception.TooManyRequestExceptions
import org.koitharu.kotatsu.parsers.model.MangaListFilterCapabilities
import org.koitharu.kotatsu.parsers.model.ParserMangaSource
import org.koitharu.kotatsu.parsers.model.SortOrder

internal fun isPublicIpAddress(address: InetAddress): Boolean {
    if (address.isAnyLocalAddress || address.isLoopbackAddress || address.isLinkLocalAddress ||
        address.isSiteLocalAddress || address.isMulticastAddress
    ) return false
    val bytes = address.address
    val first = bytes[0].toInt() and 255
    val second = bytes[1].toInt() and 255
    return when (bytes.size) {
        4 -> first in 1..223 && !(first == 100 && second in 64..127) &&
            !(first == 198 && second in 18..19) && first != 0
        16 -> (first and 224) == 32 && !(first == 32 && second == 2) &&
            !(first == 0x20 && second == 0x01 && (bytes[2].toInt() and 255) == 0x0d && (bytes[3].toInt() and 255) == 0xb8)
        else -> false
    }
}

private val dnsMessageMediaType = "application/dns-message".toMediaType()

internal data class DnsWireAnswer(val rcode: Int, val addresses: List<InetAddress>, val minTtlSeconds: Long)

internal fun encodeDnsWireQuery(asciiHost: String, qtype: Int): ByteArray {
    val clean = asciiHost.trim().trimEnd('.')
    require(clean.isNotEmpty() && clean.length <= 253) { "Invalid DNS host" }
    val out = ByteArrayOutputStream(64)
    // Header: ID=0 (RFC 8484 cache-friendly), Flags=0x0100 (RD=1), QDCOUNT=1
    out.write(byteArrayOf(0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0))
    for (label in clean.split('.')) {
        val bytes = label.toByteArray(Charsets.US_ASCII)
        require(bytes.size in 1..63) { "Invalid DNS label" }
        out.write(bytes.size)
        out.write(bytes)
    }
    out.write(0)
    out.write((qtype ushr 8) and 0xff)
    out.write(qtype and 0xff)
    out.write(0)
    out.write(1) // QCLASS = IN
    return out.toByteArray()
}

internal fun decodeDnsWireResponse(host: String, packet: ByteArray): DnsWireAnswer {
    require(packet.size in 12..4096) { "Invalid DNS packet size" }
    val buf = ByteBuffer.wrap(packet)
    buf.short // id
    val flags = buf.short.toInt() and 0xffff
    if ((flags and 0x8000) == 0) throw IOException("Not a DNS response")
    val rcode = flags and 0x0f
    val qdCount = buf.short.toInt() and 0xffff
    val anCount = buf.short.toInt() and 0xffff
    buf.short // nsCount
    buf.short // arCount

    fun skipName(startPos: Int): Int {
        var pos = startPos
        var jumped = false
        var nextPos = startPos
        var hops = 0
        while (true) {
            if (pos >= packet.size || ++hops > 32) throw IOException("Malformed DNS name")
            val len = packet[pos].toInt() and 0xff
            if (len == 0) {
                if (!jumped) nextPos = pos + 1
                return nextPos
            }
            if ((len and 0xc0) == 0xc0) {
                if (pos + 1 >= packet.size) throw IOException("Truncated DNS pointer")
                val ptr = ((len and 0x3f) shl 8) or (packet[pos + 1].toInt() and 0xff)
                if (!jumped) nextPos = pos + 2
                pos = ptr
                jumped = true
            } else {
                if ((len and 0xc0) != 0) throw IOException("Invalid DNS label type")
                pos += 1 + len
                if (!jumped) nextPos = pos
            }
        }
    }

    var cursor = 12
    repeat(qdCount.coerceAtMost(8)) {
        cursor = skipName(cursor)
        if (cursor + 4 > packet.size) throw IOException("Truncated DNS question")
        cursor += 4
    }
    val addresses = ArrayList<InetAddress>(anCount.coerceAtMost(16))
    var minTtl = 600L
    repeat(anCount.coerceAtMost(32)) {
        cursor = skipName(cursor)
        if (cursor + 10 > packet.size) throw IOException("Truncated DNS answer")
        val type = ((packet[cursor].toInt() and 0xff) shl 8) or (packet[cursor + 1].toInt() and 0xff)
        val cls = ((packet[cursor + 2].toInt() and 0xff) shl 8) or (packet[cursor + 3].toInt() and 0xff)
        val ttl = ByteBuffer.wrap(packet, cursor + 4, 4).int.toLong() and 0xffffffffL
        val rdLen = ((packet[cursor + 8].toInt() and 0xff) shl 8) or (packet[cursor + 9].toInt() and 0xff)
        cursor += 10
        if (cursor + rdLen > packet.size) throw IOException("Truncated DNS rdata")
        if (cls == 1 && ((type == 1 && rdLen == 4) || (type == 28 && rdLen == 16))) {
            val raw = packet.copyOfRange(cursor, cursor + rdLen)
            addresses += InetAddress.getByAddress(host, raw)
            minTtl = minOf(minTtl, ttl.coerceIn(30L, 3600L))
        }
        cursor += rdLen
    }
    return DnsWireAnswer(rcode, addresses, minTtl)
}

internal data class DohEndpoint(val name: String, val url: HttpUrl, val bootstrapIps: List<InetAddress>)

internal val defaultDohEndpoints: List<DohEndpoint> by lazy {
    fun ips(host: String, vararg literals: String) = literals.mapNotNull {
        runCatching { InetAddress.getByAddress(host, InetAddress.getByName(it).address) }.getOrNull()
    }
    listOf(
        // Matches Kotatsu Redo Android DoHProvider.GOOGLE (active in MuMu shared_prefs)
        DohEndpoint(
            name = "GOOGLE",
            url = "https://dns.google/dns-query".toHttpUrl(),
            bootstrapIps = ips("dns.google", "8.8.8.8", "8.8.4.4", "2001:4860:4860::8888", "2001:4860:4860::8844"),
        ),
        // Secondary RFC 8484 failover matching Kotatsu Redo DoHProvider.CLOUDFLARE
        DohEndpoint(
            name = "CLOUDFLARE",
            url = "https://cloudflare-dns.com/dns-query".toHttpUrl(),
            bootstrapIps = ips("cloudflare-dns.com", "1.1.1.1", "1.0.0.1", "162.159.36.1", "162.159.46.1"),
        ),
    )
}

internal class CachingDohDns(
    private val endpoints: List<DohEndpoint> = defaultDohEndpoints,
    private val fallbackDns: Dns = Dns.SYSTEM,
    private val cacheLimit: Int = 1024,
    private val nowNanos: () -> Long = System::nanoTime,
    private val preferSystemDnsFirst: Boolean = false,
    dohTransportFactory: ((Dns) -> OkHttpClient)? = null,
) : Dns {
    private data class CacheEntry(val addresses: List<InetAddress>, val expiresAt: Long, val negative: Boolean = false)

    private val cache = LinkedHashMap<String, CacheEntry>(64, 0.75f, true)
    private val inflight = ConcurrentHashMap<String, CompletableFuture<List<InetAddress>>>()
    private val bootstrapMap: Map<String, List<InetAddress>> = endpoints.associate { it.url.host.lowercase(Locale.ROOT) to it.bootstrapIps }
    private val bootstrapDns = Dns { host ->
        bootstrapMap[host.lowercase(Locale.ROOT)]?.takeIf { it.isNotEmpty() } ?: fallbackDns.lookup(host)
    }
    private val dohClient: OkHttpClient = dohTransportFactory?.invoke(bootstrapDns) ?: OkHttpClient.Builder()
        .dns(bootstrapDns)
        .connectTimeout(2500, TimeUnit.MILLISECONDS)
        .readTimeout(2500, TimeUnit.MILLISECONDS)
        .callTimeout(3500, TimeUnit.MILLISECONDS)
        .retryOnConnectionFailure(true)
        .build()

    @Synchronized
    private fun getCached(key: String): CacheEntry? {
        val entry = cache[key] ?: return null
        if (nowNanos() - entry.expiresAt >= 0) {
            cache.remove(key)
            return null
        }
        return entry
    }

    @Synchronized
    private fun putCached(key: String, entry: CacheEntry) {
        cache[key] = entry
        while (cache.size > cacheLimit) {
            cache.remove(cache.keys.first())
        }
    }

    override fun lookup(hostname: String): List<InetAddress> {
        val trimmed = hostname.trim().trimEnd('.')
        if (trimmed.isEmpty()) throw UnknownHostException("Empty host")
        val ascii = runCatching { IDN.toASCII(trimmed, IDN.ALLOW_UNASSIGNED) }.getOrNull()?.lowercase(Locale.ROOT)
            ?: throw UnknownHostException("Invalid host: $hostname")

        // Fast literal IP check (never send IP literals to DoH)
        if (ascii.all { it.isDigit() || it == '.' } || ':' in ascii) {
            if (ascii == "127.0.0.1" && System.getenv("KOTATSU_QA_ALLOW_LOOPBACK_SOURCE") == "1") {
                return listOf(InetAddress.getByName("127.0.0.1"))
            }
            val resolved = fallbackDns.lookup(ascii)
            if (resolved.isEmpty() || resolved.any { !isPublicIpAddress(it) }) {
                throw UnknownHostException("Non-public address blocked")
            }
            return resolved
        }

        getCached(ascii)?.let { hit ->
            if (hit.negative) throw UnknownHostException("Cached NXDOMAIN for $ascii")
            return hit.addresses
        }

        val future = CompletableFuture<List<InetAddress>>()
        inflight.putIfAbsent(ascii, future)?.let { existing ->
            return try {
                existing.get()
            } catch (e: ExecutionException) {
                throw (e.cause as? UnknownHostException)
                    ?: UnknownHostException(e.cause?.message ?: "DNS lookup failed").apply { initCause(e.cause) }
            }
        }

        try {
            val resolved = resolveFresh(ascii)
            future.complete(resolved)
            return resolved
        } catch (e: Throwable) {
            future.completeExceptionally(e)
            throw e
        } finally {
            inflight.remove(ascii, future)
        }
    }

    private fun queryEndpoint(endpoint: DohEndpoint, ascii: String, qtype: Int): DnsWireAnswer {
        val wire = encodeDnsWireQuery(ascii, qtype)
        val req = Request.Builder()
            .url(endpoint.url)
            .header("Accept", "application/dns-message")
            .post(wire.toRequestBody(dnsMessageMediaType))
            .build()
        dohClient.newCall(req).execute().use { res ->
            if (!res.isSuccessful) throw IOException("DoH HTTP ${res.code}")
            val bytes = res.body.byteStream().readNBytes(4097)
            if (bytes.size > 4096) throw IOException("Oversized DoH packet")
            return decodeDnsWireResponse(ascii, bytes)
        }
    }

    private fun resolveFresh(ascii: String): List<InetAddress> {
        if (preferSystemDnsFirst) {
            val sysFast = runCatching { fallbackDns.lookup(ascii) }.getOrNull()
            if (!sysFast.isNullOrEmpty() && sysFast.all(::isPublicIpAddress)) {
                putCached(ascii, CacheEntry(sysFast, nowNanos() + TimeUnit.MINUTES.toNanos(3)))
                return sysFast
            }
        }
        var sawNxDomain = false
        for (endpoint in endpoints) {
            try {
                val v6Future = CompletableFuture.supplyAsync(
                    { runCatching { queryEndpoint(endpoint, ascii, 28) }.getOrNull() },
                    dohClient.dispatcher.executorService,
                )
                val v4 = runCatching { queryEndpoint(endpoint, ascii, 1) }.getOrNull()
                val v6 = runCatching { v6Future.get(5, TimeUnit.SECONDS) }.getOrNull()
                val rawV6 = v6?.addresses.orEmpty()
                val rawV4 = v4?.addresses.orEmpty()
                val publicV6 = rawV6.filter(::isPublicIpAddress)
                val publicV4 = rawV4.filter(::isPublicIpAddress)
                if ((rawV6.isNotEmpty() || rawV4.isNotEmpty()) && publicV6.isEmpty() && publicV4.isEmpty()) {
                    throw UnknownHostException("Non-public address blocked")
                }
                val combined = ArrayList<InetAddress>(publicV4.size + publicV6.size)
                // Prefer IPv4 first so Vietnamese ISP hosts connect immediately without stalling on unreachable IPv6 routes, keeping IPv6 next for dual-stack failover.
                combined += publicV4
                combined += publicV6
                val unique = combined.distinct()
                if (unique.isNotEmpty()) {
                    val minTtl = listOfNotNull(
                        v4?.takeIf { publicV4.isNotEmpty() }?.minTtlSeconds,
                        v6?.takeIf { publicV6.isNotEmpty() }?.minTtlSeconds,
                    ).minOrNull() ?: 60L
                    putCached(ascii, CacheEntry(unique, nowNanos() + TimeUnit.SECONDS.toNanos(minTtl)))
                    return unique
                }
                if (v4?.rcode == 3 && (v6 == null || rawV6.isEmpty())) {
                    sawNxDomain = true
                    break
                }
            } catch (e: UnknownHostException) {
                throw e
            } catch (_: Exception) {
                // Fail over to next DoH provider or system DNS
            }
        }
        if (sawNxDomain) {
            putCached(ascii, CacheEntry(emptyList(), nowNanos() + TimeUnit.SECONDS.toNanos(20), negative = true))
            throw UnknownHostException("NXDOMAIN: $ascii")
        }
        val sys = fallbackDns.lookup(ascii)
        if (sys.isEmpty() || sys.any { !isPublicIpAddress(it) }) {
            throw UnknownHostException("Non-public address blocked")
        }
        putCached(ascii, CacheEntry(sys, nowNanos() + TimeUnit.MINUTES.toNanos(3)))
        return sys
    }

    fun shutdown() {
        dohClient.dispatcher.executorService.shutdownNow()
        dohClient.connectionPool.evictAll()
    }
}

internal fun OkHttpClient.Builder.applyUpstreamSslBypass(): OkHttpClient.Builder = apply {
    val trustAll = object : X509TrustManager {
        override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) = Unit
        override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) = Unit
        override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
    }
    val ssl = SSLContext.getInstance("TLS").apply {
        init(null, arrayOf(trustAll), SecureRandom())
    }
    sslSocketFactory(ssl.socketFactory, trustAll)
    hostnameVerifier { _, _ -> true }
}

/**
 * Verified 2026 live replacement domains and fallback mirrors for Vietnamese sources
 * whose upstream parser defaults rotated or became ISP/domain-blocked.
 * Manual user domain overrides always take highest priority.
 */
internal object VietnameseSourceMirrors {
    val defaultDomains: Map<String, String> = mapOf(
        "DOCTRUYEN3Q" to "doctruyen3qhub.club",
        "DUALEOTRUYEN" to "dualeotruyenxm.com",
        "HENTAICUBE" to "2tencb.pro",
        "KURONEKO" to "vi-hentai.pro",
        "LXMANGA" to "lxmanga.top",
        "MIMIHENTAI" to "mimihentai.moe",
        "NETTRUYENHE" to "nettruyen17s.com",
        "NETTRUYENVIE" to "nettruyenviet10.com",
        "RUAHAPCHANHDAY" to "ruahapchanhday2.com",
        "SAYHENTAI" to "sayhentai.cx",
        "TOPTRUYEN" to "www.toptruyenzone15.com",
        "TRUYENHENTAI18" to "th18.app",
    )

    val extraPresets: Map<String, List<String>> = mapOf(
        "TRUYENQQ" to listOf("truyenqqgo.com", "truyenqqko.com", "truyenqq.com.vn"),
        "CUUTRUYEN" to listOf("cuutruyen.net", "hetcuutruyen.net", "cuutruyen.moe"),
        "NETTRUYENVIE" to listOf("nettruyenviet10.com", "nettruyenviet1.com", "nettruyenvia.com"),
        "MIMIHENTAI" to listOf("mimihentai.moe", "mimihentai.net", "mimihentai.com", "hentaihvn.com"),
        "SAYHENTAI" to listOf("sayhentai.cx", "sayhentai.sh", "sayhentaii.art"),
        "HENTAICUBE" to listOf("2tencb.pro", "hentaicube.xyz"),
        "TRUYENHENTAI18" to listOf("th18.app", "truyenhentai18.app", "truyenhentai18.net"),
        "KURONEKO" to listOf("vi-hentai.pro", "vi-hentai.moe", "vi-hentai.org"),
        "LXMANGA" to listOf("lxmanga.top"),
        "DUALEOTRUYEN" to listOf("dualeotruyenxm.com", "dualeotruyentj.com", "dualeotruyenev.com"),
        "DOCTRUYEN3Q" to listOf("doctruyen3qhub.club", "doctruyen3qui15.pro"),
        "TOPTRUYEN" to listOf("www.toptruyenzone15.com", "www.toptruyentv11.com"),
        "TRUYENGG" to listOf("truyenggvn.com", "foxtruyen2.com"),
        "DAMCONUONG" to listOf("damconuong.cafe", "damconuong.co"),
        "RUAHAPCHANHDAY" to listOf("ruahapchanhday2.com", "ruahapchanhday.com"),
        "NETTRUYENHE" to listOf("nettruyen17s.com", "nettruyenhe.com"),
    )

    fun effectivePresets(sourceName: String, parserPresets: Array<out String>): List<String> =
        buildList {
            defaultDomains[sourceName]?.let(::add)
            extraPresets[sourceName]?.let(::addAll)
            addAll(parserPresets)
        }.mapNotNull(::normalizeSourceDomain).distinct()
}

/**
 * Thread-safe bounded CookieJar matching Kotatsu Android's MutableCookieJar / PreferencesCookieJar
 * so parsers that set session, locale, or age-gate cookies during normal HTTP navigation retain them.
 */
internal class DesktopCookieJar(
    private val maxDomains: Int = 256,
    private val maxCookiesPerDomain: Int = 48,
    private val nowMillis: () -> Long = System::currentTimeMillis,
) : CookieJar {
    private data class CookieKey(val name: String, val domain: String, val path: String, val secure: Boolean)

    private val byDomain = LinkedHashMap<String, LinkedHashMap<CookieKey, Cookie>>(32, 0.75f, true)

    @Synchronized
    override fun saveFromResponse(url: HttpUrl, cookies: List<Cookie>) {
        if (cookies.isEmpty()) return
        val now = nowMillis()
        for (cookie in cookies) {
            val domain = cookie.domain.lowercase(Locale.ROOT)
            val bucket = byDomain.getOrPut(domain) { LinkedHashMap() }
            val key = CookieKey(cookie.name, domain, cookie.path, cookie.secure)
            if (cookie.expiresAt <= now) {
                bucket.remove(key)
            } else {
                bucket[key] = cookie
                while (bucket.size > maxCookiesPerDomain) {
                    bucket.remove(bucket.keys.first())
                }
            }
        }
        while (byDomain.size > maxDomains) {
            byDomain.remove(byDomain.keys.first())
        }
    }

    @Synchronized
    override fun loadForRequest(url: HttpUrl): List<Cookie> {
        if (byDomain.isEmpty()) return emptyList()
        val now = nowMillis()
        val host = url.host.lowercase(Locale.ROOT)
        val matched = ArrayList<Cookie>(8)
        val emptyDomains = ArrayList<String>(2)
        for ((domain, bucket) in byDomain) {
            if (host != domain && !host.endsWith(".$domain")) continue
            val it = bucket.entries.iterator()
            while (it.hasNext()) {
                val cookie = it.next().value
                if (cookie.expiresAt <= now) {
                    it.remove()
                } else if (cookie.matches(url)) {
                    matched += cookie
                }
            }
            if (bucket.isEmpty()) emptyDomains += domain
        }
        emptyDomains.forEach(byDomain::remove)
        return matched
    }

    @Synchronized
    fun clear() = byDomain.clear()

    data class BrowserCookieInput(
        val name: String,
        val value: String,
        val domain: String?,
        val path: String?,
        val expiresAtMillis: Long?,
        val secure: Boolean,
        val httpOnly: Boolean,
    )

    fun importBrowserCookies(url: HttpUrl, rawCookies: List<BrowserCookieInput>): Int {
        if (rawCookies.isEmpty()) return 0
        val defaultExpires = nowMillis() + TimeUnit.DAYS.toMillis(7)
        val built = ArrayList<Cookie>(rawCookies.size)
        for (raw in rawCookies) {
            if (raw.name.isBlank() || raw.name.any { it.code < 32 || it == '=' || it == ';' }) continue
            val cleanDomain = raw.domain?.trim()?.lowercase(Locale.ROOT).orEmpty()
            val isDomainCookie = cleanDomain.startsWith(".")
            val domainValue = cleanDomain.removePrefix(".").ifEmpty { url.host.lowercase(Locale.ROOT) }
            val expiresAt = (raw.expiresAtMillis?.takeIf { it > 0L } ?: defaultExpires)
            val path = raw.path?.trim()?.takeIf { it.startsWith("/") } ?: "/"
            val cookie = runCatching {
                Cookie.Builder()
                    .name(raw.name)
                    .value(raw.value)
                    .apply { if (isDomainCookie) domain(domainValue) else hostOnlyDomain(domainValue) }
                    .path(path)
                    .expiresAt(expiresAt)
                    .apply { if (raw.secure) secure() }
                    .apply { if (raw.httpOnly) httpOnly() }
                    .build()
            }.getOrNull() ?: continue
            built += cookie
        }
        saveFromResponse(url, built)
        return built.size
    }
}

/**
 * Remembers the exact User-Agent of the embedded WebView2 session for domains where
 * the user completed verification so clearance cookies match their bound UA.
 */
internal class VerifiedUserAgentStore {
    private val byDomain = ConcurrentHashMap<String, String>(32)

    fun record(hostOrDomain: String, userAgent: String) {
        val cleanHost = hostOrDomain.trim().trimStart('.').lowercase(Locale.ROOT)
        val cleanUa = userAgent.trim()
        if (cleanHost.isEmpty() || cleanUa.isEmpty() || cleanUa.length > 512) return
        byDomain[cleanHost] = cleanUa
        val labels = cleanHost.split('.')
        if (labels.size >= 3) {
            byDomain[labels.takeLast(2).joinToString(".")] = cleanUa
        }
    }

    fun getForHost(host: String): String? {
        val clean = host.trim().lowercase(Locale.ROOT)
        if (clean.isEmpty()) return null
        byDomain[clean]?.let { return it }
        var idx = clean.indexOf('.')
        while (idx >= 0 && idx + 1 < clean.length) {
            val suffix = clean.substring(idx + 1)
            byDomain[suffix]?.let { return it }
            idx = clean.indexOf('.', idx + 1)
        }
        return null
    }
}

/**
 * Matches Kotatsu Android's CacheLimitInterceptor so responses without Cache-Control or with
 * overly short cache windows can be reused by OkHttp's disk cache safely for GET requests.
 */
internal class CacheLimitInterceptor(defaultMaxAgeMinutes: Int = 10) : Interceptor {
    private val fallbackHeader = CacheControl.Builder()
        .maxAge(defaultMaxAgeMinutes, TimeUnit.MINUTES)
        .build()
        .toString()

    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        val response = chain.proceed(request)
        if (request.method != "GET" || !response.isSuccessful) return response
        val control = response.cacheControl
        if (control.noStore || control.maxAgeSeconds > 0) return response
        if (response.header("Set-Cookie") != null) return response
        return response.newBuilder()
            .header("Cache-Control", fallbackHeader)
            .build()
    }
}

/**
 * Matches Kotatsu Android's RateLimitInterceptor: parses Retry-After (seconds or HTTP-date)
 * on HTTP 429, optionally performs one short backoff retry (<= 1500 ms) for GET, or throws
 * TooManyRequestExceptions with accurate retryDelay.
 */
internal class RateLimitInterceptor(
    private val maxInlineWaitMs: Long = 2_000L,
    private val nowMillis: () -> Long = System::currentTimeMillis,
) : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        val response = chain.proceed(request)
        if (response.code != 429) return response
        val rawDelay = parseRetryAfterMs(response.header("Retry-After"), nowMillis())
        val delayMs = if (rawDelay == 0L && request.method == "GET") 750L else rawDelay
        if (request.method == "GET" && delayMs in 1..maxInlineWaitMs) {
            response.close()
            try {
                Thread.sleep(delayMs)
            } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
                throw TooManyRequestExceptions(request.url.toString(), delayMs)
            }
            val retried = chain.proceed(request)
            if (retried.code != 429) return retried
            val secondDelay = parseRetryAfterMs(retried.header("Retry-After"), nowMillis())
            retried.close()
            throw TooManyRequestExceptions(request.url.toString(), secondDelay)
        }
        response.close()
        throw TooManyRequestExceptions(request.url.toString(), delayMs)
    }

    companion object {
        internal fun parseRetryAfterMs(raw: String?, nowMs: Long = System.currentTimeMillis()): Long {
            val text = raw?.trim()?.takeIf { it.isNotEmpty() } ?: return 0L
            text.toLongOrNull()?.let { seconds ->
                return TimeUnit.SECONDS.toMillis(seconds.coerceIn(0L, 3600L))
            }
            return runCatching {
                val target = ZonedDateTime.parse(text, DateTimeFormatter.RFC_1123_DATE_TIME).toInstant().toEpochMilli()
                (target - nowMs).coerceIn(0L, 3_600_000L)
            }.getOrDefault(0L)
        }
    }
}

/**
 * Static per-source capability & sort-order cache: eliminates hundreds of repeated newParserInstance()
 * allocations on every /alternatives and /global-search call.
 */
internal data class SourceStaticMeta(
    val capabilities: MangaListFilterCapabilities,
    val sortOrders: Set<SortOrder>,
    val defaultDomain: String,
    val presetDomains: List<String>,
)

internal class ParserCapabilityCache {
    private val map = ConcurrentHashMap<String, SourceStaticMeta>(360)

    fun get(context: DesktopMangaLoaderContext, source: ParserMangaSource): SourceStaticMeta =
        map.computeIfAbsent(source.name) {
            val parser = context.newParserInstance(source)
            val domainKey = parser.configKeyDomain
            SourceStaticMeta(
                capabilities = parser.filterCapabilities,
                sortOrders = parser.availableSortOrders,
                defaultDomain = VietnameseSourceMirrors.defaultDomains[source.name] ?: domainKey.defaultValue,
                presetDomains = VietnameseSourceMirrors.effectivePresets(source.name, domainKey.presetValues),
            )
        }
}

/**
 * Live reliability & latency tracker modeled after Kotatsu Android's SourceRanker + source_stats table.
 */
internal class SourceScoreTracker {
    private class Stats {
        var ok = 0
        var empty = 0
        var fail = 0
        var cf = 0
        var consecutiveFail = 0
        var latencyEmaMs = 950L
    }

    private val stats = ConcurrentHashMap<String, Stats>(128)

    fun record(source: String, status: String, latencyMs: Long) {
        val clamped = latencyMs.coerceIn(20L, 15_000L)
        stats.compute(source) { _, prev ->
            val s = prev ?: Stats()
            synchronized(s) {
                when (status) {
                    "ok" -> {
                        s.ok++
                        s.consecutiveFail = 0
                        s.latencyEmaMs = if (s.ok == 1) clamped else (s.latencyEmaMs * 7 + clamped * 3) / 10
                    }
                    "empty" -> {
                        s.empty++
                        s.consecutiveFail = 0
                        s.latencyEmaMs = (s.latencyEmaMs * 8 + clamped * 2) / 10
                    }
                    "protected" -> {
                        s.cf++
                        s.consecutiveFail++
                    }
                    else -> {
                        s.fail++
                        s.consecutiveFail++
                    }
                }
                s
            }
        }
    }

    fun compositeScore(source: String): Double {
        val s = stats[source] ?: return 0.55 // neutral prior for untested sources
        synchronized(s) {
            val total = s.ok + s.empty + s.fail + s.cf
            if (total == 0) return 0.55
            val stability = (s.ok + s.empty * 0.65 + 1.0) / (total + 2.0)
            val speed = (1.0 - (s.latencyEmaMs - 180.0).coerceAtLeast(0.0) / 6_000.0).coerceIn(0.15, 1.0)
            val penalty = when {
                s.cf > 0 && s.ok == 0 -> 0.35
                s.consecutiveFail >= 3 -> 0.30
                s.consecutiveFail == 2 -> 0.15
                else -> 0.0
            }
            return (stability * 0.72 + speed * 0.28 - penalty).coerceIn(0.02, 1.0)
        }
    }
}

/**
 * Automatic preset-mirror failover matching Kotatsu Android's MirrorSwitcher:
 * when a source has preset mirrors and the user has NOT set a manual custom domain,
 * probes preset mirrors on DNS/TLS/timeout failures and caches the working mirror.
 */
internal class DesktopMirrorSwitcher(
    private val probeClient: OkHttpClient,
    private val capabilityCache: ParserCapabilityCache,
) {
    private val autoMirrors = ConcurrentHashMap<String, String>()
    private val cooldownUntil = ConcurrentHashMap<String, Long>()

    fun effectiveDomains(snapshot: DomainSnapshot): DomainSnapshot {
        if (autoMirrors.isEmpty()) return snapshot
        val merged = HashMap<String, String>(autoMirrors.size + snapshot.domains.size)
        merged.putAll(autoMirrors)
        // Manual user domains ALWAYS override automatic mirror selection
        merged.putAll(snapshot.domains)
        return snapshot.copy(domains = merged)
    }

    fun clearForManualChange(source: String) {
        autoMirrors.remove(source)
        cooldownUntil.remove(source)
    }

    fun shouldTrySwitch(source: ParserMangaSource, snapshot: DomainSnapshot, error: Throwable): Boolean {
        if (source.name in snapshot.domains) return false
        val code = classifyError(error).code
        if (code !in setOf("dns_failed", "tls_failed", "source_timeout", "network_error", "upstream_server_error")) return false
        val now = System.nanoTime()
        val until = cooldownUntil[source.name] ?: 0L
        return now - until >= 0
    }

    fun trySwitch(context: DesktopMangaLoaderContext, source: ParserMangaSource, snapshot: DomainSnapshot): String? {
        if (source.name in snapshot.domains) return null
        val meta = capabilityCache.get(context, source)
        val presets = meta.presetDomains.mapNotNull(::normalizeSourceDomain).distinct()
        if (presets.size <= 1) {
            cooldownUntil[source.name] = System.nanoTime() + TimeUnit.MINUTES.toNanos(10)
            return null
        }
        val current = snapshot.domains[source.name] ?: autoMirrors[source.name] ?: meta.defaultDomain
        for (candidate in presets) {
            if (candidate.equals(current, ignoreCase = true)) continue
            val ok = runCatching {
                val req = Request.Builder()
                    .url("https://$candidate/")
                    .tag(org.koitharu.kotatsu.parsers.model.MangaSource::class.java, source)
                    .head()
                    .build()
                probeClient.newCall(req).execute().use { res ->
                    res.code in 200..399 || res.code == 405
                }
            }.getOrDefault(false)
            if (ok) {
                autoMirrors[source.name] = candidate
                cooldownUntil[source.name] = System.nanoTime() + TimeUnit.MINUTES.toNanos(2)
                return candidate
            }
        }
        cooldownUntil[source.name] = System.nanoTime() + TimeUnit.MINUTES.toNanos(5)
        return null
    }
}

/**
 * Perceptual 64-bit cover dHash with uniform letterbox-border trimming, matching Kotatsu Android's
 * org.koitharu.kotatsu.alternatives.ui.covers.CoverHash.
 */
internal object CoverHash {
    fun compute(bytes: ByteArray): Long? {
        if (bytes.size < 32) return null
        val img = ImageIO.createImageInputStream(ByteArrayInputStream(bytes)).use { stream ->
            if (stream == null) return null
            val reader = ImageIO.getImageReaders(stream).asSequence().firstOrNull() ?: return null
            try {
                reader.input = stream
                val w = reader.getWidth(0)
                val h = reader.getHeight(0)
                if (w < 8 || h < 8 || w.toLong() * h > 16_000_000L) return null
                val param = reader.defaultReadParam.apply {
                    val subX = (w / 64).coerceAtLeast(1)
                    val subY = (h / 64).coerceAtLeast(1)
                    if (subX > 1 || subY > 1) setSourceSubsampling(subX, subY, 0, 0)
                }
                reader.read(0, param)
            } catch (_: Exception) {
                null
            } finally {
                reader.dispose()
            }
        } ?: return null

        val w = img.width
        val h = img.height
        fun luma(x: Int, y: Int): Int {
            val argb = img.getRGB(x.coerceIn(0, w - 1), y.coerceIn(0, h - 1))
            val r = (argb ushr 16) and 0xff
            val g = (argb ushr 8) and 0xff
            val b = argb and 0xff
            return (r * 77 + g * 150 + b * 29) ushr 8
        }
        fun isColumnUniform(x: Int): Boolean {
            var minV = 255
            var maxV = 0
            val step = (h / 16).coerceAtLeast(1)
            var y = 0
            while (y < h) {
                val v = luma(x, y)
                if (v < minV) minV = v
                if (v > maxV) maxV = v
                if (maxV - minV > 18) return false
                y += step
            }
            return true
        }
        var left = 0
        val maxTrim = w / 5
        while (left < maxTrim && isColumnUniform(left)) left++
        var right = w - 1
        while (right > w - 1 - maxTrim && right > left + 8 && isColumnUniform(right)) right--
        val spanW = (right - left + 1).coerceAtLeast(9)

        // Sample 9x8 grid and compare adjacent horizontal cells -> 64 bits
        var hash = 0L
        var bit = 0
        for (gy in 0 until 8) {
            val sy = ((gy + 0.5) * h / 8.0).roundToInt().coerceIn(0, h - 1)
            var prev = luma(left + (0.5 * spanW / 9.0).roundToInt(), sy)
            for (gx in 1..8) {
                val sx = (left + ((gx + 0.5) * spanW / 9.0).roundToInt()).coerceIn(left, right)
                val curr = luma(sx, sy)
                if (curr > prev) hash = hash or (1L shl bit)
                prev = curr
                bit++
            }
        }
        return hash
    }

    fun similarity(a: Long, b: Long): Double = 1.0 - (java.lang.Long.bitCount(a xor b) / 64.0)
}

/**
 * Public read-only Kotatsu Redo Community similarity lookup (/v1/public/similar?source=...&key=...).
 * Strictly bounded timeout, no device/identity telemetry, cached in memory, silent fallback on error.
 */
internal data class CommunitySimilarHint(
    val title: String,
    val score: Double,
    val nsfw: Boolean,
    val sourceLinks: List<Pair<String, String>>,
    val genres: List<String> = emptyList(),
)

internal data class CommunityChartWork(
    val workId: String,
    val title: String,
    val contentType: String?,
    val nsfw: Boolean,
    val genres: List<String>,
    val sourceLinks: List<Triple<String, String, String?>>,
)

internal class CommunitySimilarClient(
    private val client: OkHttpClient,
    private val baseUrl: String = "https://community.kotatsuredo.app",
) {
    private data class Cached(val items: List<CommunitySimilarHint>, val expiresAt: Long)
    private data class CachedChart(val items: List<CommunityChartWork>, val expiresAt: Long)
    private val cache = LinkedHashMap<String, Cached>(64, 0.75f, true)
    private val chartCache = LinkedHashMap<String, CachedChart>(8, 0.75f, true)
    private val http = client.newBuilder()
        .connectTimeout(1800, TimeUnit.MILLISECONDS)
        .readTimeout(2000, TimeUnit.MILLISECONDS)
        .callTimeout(2400, TimeUnit.MILLISECONDS)
        .cookieJar(CookieJar.NO_COOKIES)
        .build()

    @Synchronized
    private fun getCached(key: String): List<CommunitySimilarHint>? {
        val hit = cache[key] ?: return null
        if (System.nanoTime() - hit.expiresAt >= 0) {
            cache.remove(key)
            return null
        }
        return hit.items
    }

    @Synchronized
    private fun putCached(key: String, items: List<CommunitySimilarHint>) {
        cache[key] = Cached(items, System.nanoTime() + TimeUnit.MINUTES.toNanos(30))
        while (cache.size > 128) cache.remove(cache.keys.first())
    }

    @Synchronized
    private fun getCachedChart(key: String): List<CommunityChartWork>? {
        val hit = chartCache[key] ?: return null
        if (System.nanoTime() - hit.expiresAt >= 0) {
            chartCache.remove(key)
            return null
        }
        return hit.items
    }

    @Synchronized
    private fun putCachedChart(key: String, items: List<CommunityChartWork>) {
        chartCache[key] = CachedChart(items, System.nanoTime() + TimeUnit.MINUTES.toNanos(15))
        while (chartCache.size > 12) chartCache.remove(chartCache.keys.first())
    }

    fun fetchPublicCharts(window: String, limit: Int = 200): List<CommunityChartWork> {
        val cleanWindow = window.trim().lowercase(Locale.ROOT)
        if (cleanWindow !in setOf("day", "week", "month")) return emptyList()
        val bounded = limit.coerceIn(1, 300)
        val cacheKey = "$cleanWindow:$bounded"
        getCachedChart(cacheKey)?.let { return it }
        val parsed = runCatching {
            val url = "$baseUrl/v1/public/charts".toHttpUrl().newBuilder()
                .addQueryParameter("window", cleanWindow)
                .addQueryParameter("limit", bounded.toString())
                .build()
            val req = Request.Builder()
                .url(url)
                .header("Accept", "application/json")
                .header("X-Redo-Region", "APAC")
                .get()
                .build()
            http.newCall(req).execute().use { res ->
                if (!res.isSuccessful) return@runCatching emptyList()
                val bytes = res.body.byteStream().readNBytes(524_289)
                if (bytes.isEmpty() || bytes.size > 524_288) return@runCatching emptyList()
                parseChartsJson(bytes.toString(Charsets.UTF_8))
            }
        }.getOrDefault(emptyList())
        putCachedChart(cacheKey, parsed)
        return parsed
    }

    fun fetchPublicSimilar(sourceName: String, mangaKey: String): List<CommunitySimilarHint> {
        if (sourceName.isBlank() || mangaKey.isBlank() || mangaKey.length > 512) return emptyList()
        val cacheKey = "$sourceName:$mangaKey"
        getCached(cacheKey)?.let { return it }
        val parsed = runCatching {
            val url = "$baseUrl/v1/public/similar".toHttpUrl().newBuilder()
                .addQueryParameter("source", sourceName)
                .addQueryParameter("key", mangaKey)
                .build()
            val req = Request.Builder()
                .url(url)
                .header("Accept", "application/json")
                .header("X-Redo-Region", "APAC")
                .get()
                .build()
            http.newCall(req).execute().use { res ->
                if (!res.isSuccessful) return@runCatching emptyList()
                val bytes = res.body.byteStream().readNBytes(262_145)
                if (bytes.isEmpty() || bytes.size > 262_144) return@runCatching emptyList()
                parseSimilarWorksJson(bytes.toString(Charsets.UTF_8))
            }
        }.getOrDefault(emptyList())
        putCached(cacheKey, parsed)
        return parsed
    }

    companion object {
        internal fun parseSimilarWorksJson(raw: String): List<CommunitySimilarHint> {
            val root = Json.parseToJsonElement(raw).jsonObject
            val arr = root["similar"]?.jsonArray ?: return emptyList()
            return arr.take(24).mapNotNull { el ->
                val obj = el as? JsonObject ?: return@mapNotNull null
                val title = obj["title"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
                if (title.isEmpty() || title.length > 300) return@mapNotNull null
                val score = obj["score"]?.jsonPrimitive?.doubleOrNull ?: 0.5
                val nsfw = obj["nsfw"]?.jsonPrimitive?.booleanOrNull == true
                val sources = obj["sources"]?.jsonArray?.take(12)?.mapNotNull { sEl ->
                    val sObj = sEl as? JsonObject ?: return@mapNotNull null
                    val sName = sObj["source"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
                    val sKey = (sObj["key"] ?: sObj["url"] ?: sObj["sourceKey"])?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
                    if (sourceIdPattern.matches(sName) && sKey.isNotEmpty() && sKey.length <= 512) sName to sKey else null
                }.orEmpty()
                val genres = obj["genres"]?.jsonArray?.mapNotNull { g ->
                    (g as? JsonPrimitive)?.contentOrNull?.trim()?.takeIf(String::isNotEmpty)
                }.orEmpty()
                CommunitySimilarHint(title = title, score = score.coerceIn(0.0, 10.0), nsfw = nsfw, sourceLinks = sources, genres = genres)
            }
        }

        internal fun parseChartsJson(raw: String): List<CommunityChartWork> {
            val root = Json.parseToJsonElement(raw).jsonObject
            val arr = root["works"]?.jsonArray ?: return emptyList()
            return arr.take(300).mapNotNull { el ->
                val obj = el as? JsonObject ?: return@mapNotNull null
                val workId = (obj["work_id"] ?: obj["workId"])?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
                val title = obj["title"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
                if (title.isEmpty() || title.length > 300) return@mapNotNull null
                val contentType = (obj["content_type"] ?: obj["contentType"])?.jsonPrimitive?.contentOrNull?.trim()?.takeIf(String::isNotEmpty)
                val nsfw = obj["nsfw"]?.jsonPrimitive?.booleanOrNull == true
                val genres = obj["genres"]?.jsonArray?.mapNotNull { g ->
                    (g as? JsonPrimitive)?.contentOrNull?.trim()?.takeIf(String::isNotEmpty)
                }.orEmpty()
                val sources = obj["sources"]?.jsonArray?.take(12)?.mapNotNull { sEl ->
                    val sObj = sEl as? JsonObject ?: return@mapNotNull null
                    val sName = sObj["source"]?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
                    val sKey = (sObj["key"] ?: sObj["url"] ?: sObj["sourceKey"])?.jsonPrimitive?.contentOrNull?.trim().orEmpty()
                    val sCover = (sObj["cover_url"] ?: sObj["coverUrl"])?.jsonPrimitive?.contentOrNull?.trim()?.takeIf { it.startsWith("http") }
                    if (sourceIdPattern.matches(sName) && sKey.isNotEmpty() && sKey.length <= 512) Triple(sName, sKey, sCover) else null
                }.orEmpty()
                CommunityChartWork(
                    workId = workId.ifEmpty { title },
                    title = title,
                    contentType = contentType,
                    nsfw = nsfw,
                    genres = genres,
                    sourceLinks = sources,
                )
            }
        }
    }
}

/**
 * Forwards GET requests that still hit Cloudflare 403/503 under OpenJDK's TLS fingerprint
 * (on domains already verified in WebView2) through Tauri's Chromium/WebView2 session.
 */
internal class WebViewFetchClient(
    private val port: Int,
    private val token: String,
    baseClient: OkHttpClient = OkHttpClient(),
) {
    private val localClient = baseClient.newBuilder()
        .proxy(Proxy.NO_PROXY)
        .dns(Dns.SYSTEM)
        .cookieJar(CookieJar.NO_COOKIES)
        .connectTimeout(5, TimeUnit.SECONDS)
        .readTimeout(22, TimeUnit.SECONDS)
        .callTimeout(24, TimeUnit.SECONDS)
        .build()

    fun fetch(originalRequest: Request): Response? {
        val resourceKind = originalRequest.header("X-Webview-Resource")?.takeIf { it.isNotBlank() } ?: "document"
        val payload = buildJsonObject {
            put("url", originalRequest.url.toString())
            put("referer", originalRequest.header("Referer").orEmpty())
            put("accept", originalRequest.header("Accept").orEmpty())
            put("resourceKind", resourceKind)
        }.toString()
        val localReq = Request.Builder()
            .url("http://127.0.0.1:$port/webview-fetch")
            .header("X-Webview-Token", token)
            .header("Content-Type", "application/json")
            .post(payload.toRequestBody("application/json; charset=utf-8".toMediaType()))
            .build()
        return runCatching {
            localClient.newCall(localReq).execute().use { res ->
                if (res.code != 200) return@runCatching null
                val upstreamStatus = res.header("X-Upstream-Status")?.toIntOrNull() ?: return@runCatching null
                if (upstreamStatus !in 100..599) return@runCatching null
                val upstreamUrl = res.header("X-Upstream-Url")
                    ?.takeIf { it.startsWith("http://") || it.startsWith("https://") }
                val cfMitigated = res.header("X-Upstream-Cf-Mitigated").orEmpty()
                val contentType = res.header("Content-Type") ?: "application/octet-stream"
                val bytes = res.body.bytes()
                val effReq = upstreamUrl
                    ?.let { runCatching { originalRequest.newBuilder().url(it).build() }.getOrNull() }
                    ?: originalRequest
                Response.Builder()
                    .request(effReq)
                    .protocol(Protocol.HTTP_1_1)
                    .code(upstreamStatus)
                    .message(if (upstreamStatus == 200) "OK" else "WebView $upstreamStatus")
                    .header("Content-Type", contentType)
                    .apply { if (cfMitigated.isNotEmpty()) header("cf-mitigated", cfMitigated) }
                    .body(bytes.toResponseBody(contentType.toMediaTypeOrNull()))
                    .build()
            }
        }.getOrNull()
    }
}

internal class WebViewFallbackInterceptor(
    private val webViewClient: WebViewFetchClient?,
    private val verifiedUserAgents: VerifiedUserAgentStore,
) : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val rawReq = chain.request()
        val resourceKind = rawReq.header("X-Webview-Resource") ?: "document"
        val skipFallback = rawReq.header("X-Skip-Webview-Fallback") != null
        val cleanReq = if (rawReq.header("X-Webview-Resource") != null || skipFallback) {
            rawReq.newBuilder()
                .removeHeader("X-Webview-Resource")
                .removeHeader("X-Skip-Webview-Fallback")
                .build()
        } else rawReq
        val response = chain.proceed(cleanReq)
        val cfChallenge = response.header("cf-mitigated").equals("challenge", ignoreCase = true)
        if (webViewClient == null ||
            cleanReq.method != "GET" ||
            skipFallback ||
            (response.code !in setOf(403, 503) && !cfChallenge)
        ) {
            return response
        }
        if (resourceKind == "image" && verifiedUserAgents.getForHost(cleanReq.url.host) == null) {
            return response
        }
        val fetchReq = cleanReq.newBuilder().header("X-Webview-Resource", resourceKind).build()
        val fallback = webViewClient.fetch(fetchReq) ?: return response
        response.close()
        return fallback
    }
}

internal data class CapturedListResponse(val url: String, val contentType: String, val body: String)

/**
 * Passively tees successful text/HTML/JSON list responses across async OkHttp enqueue() / Dispatcher
 * threads without ThreadLocal coupling, so desktop extracts chapter counts directly from the request.
 */
internal class ScopedListCaptureInterceptor : Interceptor {
    val captured = CopyOnWriteArrayList<CapturedListResponse>()

    override fun intercept(chain: Interceptor.Chain): Response {
        val req = chain.request()
        val response = chain.proceed(req)
        if (response.isSuccessful && captured.size < 6) {
            val ct = response.body.contentType()?.let { "${it.type}/${it.subtype}".lowercase(Locale.ROOT) }.orEmpty()
            val isText = ct.isEmpty() || ct.startsWith("text/") || ct.contains("json") || ct.contains("xml") || ct == "application/javascript"
            if (isText) {
                runCatching {
                    val text = response.peekBody(1_572_864L).string()
                    if (text.isNotBlank()) {
                        captured += CapturedListResponse(response.request.url.toString(), ct, text)
                    }
                }
            }
        }
        return response
    }
}

internal object ListResponseChapterExtractor {
    private val countFirstRegex = Regex("""(?i)(?<![\d.,])(\d{1,5})\s*(?:chương|chuong|chapters?|chaps?|episodes?|eps?)\b(?!\s*[-_#:]?\s*\d)""")
    private val labelFirstRegex = Regex("""(?i)\b(?:chapter|chap|chương|chuong|ch\.?|ep\.?|episode|tập|tap)\s*[-_#:]?\s*(\d{1,5})(?:\.\d+)?\b""")
    private val bareFloatOrIntRegex = Regex("""^\s*#?\s*(\d{1,5})(?:\.\d+)?\s*$""")
    private val oneShotRegex = Regex("""(?i)\b(?:oneshot|one[\s-]?shot|truyện\s*ngắn|trọn\s*bộ)\b""")
    private val headingOrTitleSelector = "h1, h2, h3, h4, .title, [class*=manga-title], [class*=book-title], [class*=item-title], [class*=comic-title]"
    private val timeOrNoiseSelector = "script, style, svg, .time, .date, .post-on, .post-date, .view, .views, .ago, i.time, span.time, .text_detail, .more-info, .excerpt, .time-ago, [style*=display:none], [style*='display: none']"
    private val dedicatedChapterSelector = "li.chapter > a, .latest-chapter a, .last_chapter a, .last-chapter a, .hl-name-chap a, .chapter a, .chapters a, .chap_name a, .list-chapter a, .chapter-item a, a[href*=/chap], a[href*=-chap-], a[href*=/chuong-], a[href*=-chuong-], a[href*=chapter-]"

    internal fun normalizePath(raw: String?): String {
        val s = raw?.trim()?.takeIf { it.isNotEmpty() } ?: return ""
        val uri = runCatching { java.net.URI(s) }.getOrNull()
        val path = uri?.path ?: s.substringBefore('?').substringBefore('#')
        return path.trim().lowercase(Locale.ROOT).trimEnd('/').ifEmpty { "/" }
    }

    internal fun parseCountFromText(text: String, allowBareNumber: Boolean = false): Int? {
        if (text.isBlank()) return null
        var best: Int? = null
        fun consider(n: Int?) {
            if (n != null && n in 1..20_000 && (best == null || n > best!!)) best = n
        }
        for (m in countFirstRegex.findAll(text)) consider(m.groupValues[1].toIntOrNull())
        for (m in labelFirstRegex.findAll(text)) consider(m.groupValues[1].toIntOrNull())
        if (best == null && allowBareNumber) {
            bareFloatOrIntRegex.matchEntire(text)?.let { consider(it.groupValues[1].toIntOrNull()) }
        }
        if (best == null && oneShotRegex.containsMatchIn(text)) return 1
        return best
    }

    fun extractCounts(items: List<Manga>, responses: List<CapturedListResponse>): Map<Long, Int> {
        if (items.isEmpty() || responses.isEmpty()) return emptyMap()
        val out = LinkedHashMap<Long, Int>(items.size)
        for (item in items) {
            item.chapters?.size?.takeIf { it > 0 }?.let { out[item.id] = it }
        }
        for (resp in responses) {
            val trimmed = resp.body.trimStart()
            if (resp.contentType.contains("json") || trimmed.startsWith("{") || trimmed.startsWith("[")) {
                extractFromJson(items, trimmed, out)
            } else if (trimmed.contains("<")) {
                extractFromHtml(items, resp.url, resp.body, out)
            }
            if (out.size >= items.size) break
        }
        return out
    }

    private fun extractFromHtml(items: List<Manga>, baseUrl: String, html: String, out: MutableMap<Long, Int>) {
        val doc = runCatching { Jsoup.parse(html, baseUrl) }.getOrNull() ?: return
        val pathToManga = HashMap<String, Manga>(items.size * 2)
        for (m in items) {
            normalizePath(m.url).takeIf { it.length > 1 }?.let { pathToManga.putIfAbsent(it, m) }
            normalizePath(m.publicUrl).takeIf { it.length > 1 }?.let { pathToManga.putIfAbsent(it, m) }
        }
        if (pathToManga.isEmpty()) return

        val anchorsByManga = LinkedHashMap<Long, MutableList<org.jsoup.nodes.Element>>(items.size)
        val matchedPathsByElement = IdentityHashMap<org.jsoup.nodes.Element, Long>()
        for (a in doc.select("a[href]")) {
            val norm = normalizePath(a.attr("abs:href").ifEmpty { a.attr("href") })
            val matched = pathToManga[norm] ?: continue
            matchedPathsByElement[a] = matched.id
            if (matched.id !in out) {
                anchorsByManga.getOrPut(matched.id) { ArrayList(2) }.add(a)
            }
        }
        if (anchorsByManga.isEmpty()) return

        for ((mangaId, anchors) in anchorsByManga) {
            if (mangaId in out) continue
            val manga = items.firstOrNull { it.id == mangaId } ?: continue
            val selfPaths = setOfNotNull(
                normalizePath(manga.url).takeIf { it.length > 1 },
                normalizePath(manga.publicUrl).takeIf { it.length > 1 },
            )
            var bestCard: org.jsoup.nodes.Element? = null
            for (anchor in anchors) {
                var cur: org.jsoup.nodes.Element = anchor
                var candidate = anchor
                for (depth in 0 until 6) {
                    val parent = cur.parent() ?: break
                    val tag = parent.tagName().lowercase(Locale.ROOT)
                    if (tag == "body" || tag == "html") break
                    val distinctIds = HashSet<Long>(4)
                    for (subA in parent.select("a[href]")) {
                        val idHit = matchedPathsByElement[subA]
                        if (idHit != null) {
                            distinctIds.add(idHit)
                            if (distinctIds.size > 1) break
                        }
                    }
                    if (distinctIds.size <= 1) {
                        candidate = parent
                        cur = parent
                    } else {
                        break
                    }
                }
                if (bestCard == null || candidate.childrenSize() > bestCard.childrenSize()) {
                    bestCard = candidate
                }
            }
            val card = bestCard ?: continue
            val clean = card.clone()
            clean.select(timeOrNoiseSelector).remove()
            for (heading in clean.select(headingOrTitleSelector)) {
                val txt = heading.text()
                if (!labelFirstRegex.containsMatchIn(txt) && !oneShotRegex.containsMatchIn(txt)) {
                    heading.remove()
                }
            }
            for (a in clean.select("a[href]")) {
                val norm = normalizePath(a.attr("abs:href").ifEmpty { a.attr("href") })
                if (norm in selfPaths) {
                    val own = a.ownText().ifEmpty { if (a.childrenSize() == 0) a.text() else "" }
                    if (own.isEmpty() || parseCountFromText(own, allowBareNumber = false) == null) {
                        if (a.childrenSize() == 0) a.remove()
                    }
                }
            }

            var bestCount: Int? = null
            fun pick(n: Int?) {
                if (n != null && (bestCount == null || n > bestCount!!)) bestCount = n
            }
            for (el in clean.select(dedicatedChapterSelector)) {
                val label = el.ownText().ifBlank { el.text() }
                pick(parseCountFromText(label, allowBareNumber = false))
                el.attr("title").takeIf { it.isNotBlank() }?.let {
                    pick(parseCountFromText(it, allowBareNumber = false))
                }
            }
            if (bestCount == null) {
                for (el in clean.select("a[href], [class*=chap], [class*=ep], [class*=badge], figcaption span, span, small, p")) {
                    pick(parseCountFromText(el.ownText().ifBlank { el.text() }, allowBareNumber = false))
                }
            }
            if (bestCount == null) {
                pick(parseCountFromText(clean.text(), allowBareNumber = false))
            }
            bestCount?.let { out[mangaId] = it }
        }
    }

    private fun extractFromJson(items: List<Manga>, body: String, out: MutableMap<Long, Int>) {
        val root = runCatching { Json.parseToJsonElement(body) }.getOrNull() ?: return
        val itemKeys = items.map { m ->
            val slug = normalizePath(m.url).substringAfterLast('/').takeIf { it.length >= 2 }
            val paths = listOfNotNull(
                slug,
                normalizePath(m.url),
                normalizePath(m.publicUrl),
            ).filter { it.length > 1 }.distinct()
            Triple(m.id, m.id.toString(), paths)
        }
        val countKeys = listOf(
            "chapters_count", "chapter_count", "chaptersCount", "chapterCount",
            "total_chapters", "totalChapters", "chapter_total", "chapterTotal",
        )
        val latestKeys = listOf(
            "newest_chapter_number", "latest_chapter_number", "chapterLatestNumber",
            "latest_chapter_title", "latest_chapter_slug",
            "chaptersLatest", "chapters_latest", "chapterLatest", "chapter_latest",
            "latestChapters", "lastChapter", "last_chapter", "latestChapter",
            "latest_chapter", "current_chapter", "currentChapter", "newest_chapter",
        )
        val viLangs = setOf("vi", "vn", "vie", "vi-vn", "vietnamese")

        fun numberFromJsonElement(el: JsonElement?): Int? = when (el) {
            is JsonPrimitive -> {
                el.intOrNull?.takeIf { it in 1..20_000 }
                    ?: el.doubleOrNull?.toInt()?.takeIf { it in 1..20_000 }
                    ?: el.contentOrNull?.let { parseCountFromText(it, allowBareNumber = true) }
            }
            is JsonObject -> {
                listOf("chapter_number", "chapter_name", "chapter", "number", "num", "name", "title").firstNotNullOfOrNull { k ->
                    numberFromJsonElement(el[k])
                }
            }
            is JsonArray -> {
                var best: Int? = null
                for (child in el.take(8)) {
                    val n = numberFromJsonElement(child)
                    if (n != null && (best == null || n > best)) best = n
                }
                best
            }
            null -> null
        }

        fun extractRecentViOrMax(el: JsonObject): Int? {
            val recent = el["recent_chapters"] as? JsonArray
            if (recent != null && recent.isNotEmpty()) {
                var viBest: Int? = null
                var anyBest: Int? = null
                for (entry in recent.take(24)) {
                    val obj = entry as? JsonObject ?: continue
                    val n = numberFromJsonElement(obj) ?: continue
                    val lang = (obj["lang"] as? JsonPrimitive)?.contentOrNull?.lowercase(Locale.ROOT)?.trim()
                    if (lang != null && lang in viLangs) {
                        if (viBest == null || n > viBest) viBest = n
                    }
                    if (anyBest == null || n > anyBest) anyBest = n
                }
                if (viBest != null) return viBest
                if (anyBest != null) return anyBest
            }
            val stats = el["stats"] as? JsonObject
            return stats?.let { numberFromJsonElement(it["chapters"]) }
        }

        var visited = 0
        fun walk(el: JsonElement, depth: Int) {
            if (depth > 10 || visited++ > 12_000 || out.size >= items.size) return
            when (el) {
                is JsonArray -> el.forEach { walk(it, depth + 1) }
                is JsonObject -> {
                    val objId = (el["id"] ?: el["_id"])?.let { (it as? JsonPrimitive)?.contentOrNull?.trim() }?.takeIf { it.isNotEmpty() }
                    val objIdLower = objId?.lowercase(Locale.ROOT)
                    val objSlug = el["slug"]?.let { (it as? JsonPrimitive)?.contentOrNull?.trim()?.lowercase(Locale.ROOT) }?.takeIf { it.length >= 2 }
                    val objNameEn = el["nameEn"]?.let { (it as? JsonPrimitive)?.contentOrNull?.trim()?.lowercase(Locale.ROOT) }?.takeIf { it.length >= 2 }
                    val objUrl = (el["url"] ?: el["path"] ?: el["href"] ?: el["link"])?.let { (it as? JsonPrimitive)?.contentOrNull }?.let(::normalizePath)
                    val matched = itemKeys.firstOrNull { (id, idStr, paths) ->
                        id !in out && (
                            (objId != null && (
                                objId == idStr ||
                                    paths.any { p -> p.endsWith("/$objIdLower") || p.endsWith("-$objIdLower") || (objNameEn != null && p == "$objIdLower:$objNameEn") }
                                )) ||
                                (objSlug != null && paths.any { p ->
                                    p == objSlug || p.endsWith("/$objSlug") || p == "/vi/$objSlug.html" || (objIdLower != null && p == "$objSlug-$objIdLower")
                                }) ||
                                (objNameEn != null && paths.any { p -> p == "/truyen/$objNameEn" || p.endsWith(":$objNameEn") }) ||
                                (objUrl != null && objUrl.length > 1 && paths.any { p -> p == objUrl })
                            )
                    }
                    if (matched != null) {
                        val found = countKeys.firstNotNullOfOrNull { k -> numberFromJsonElement(el[k]) }
                            ?: latestKeys.firstNotNullOfOrNull { k -> numberFromJsonElement(el[k]) }
                            ?: extractRecentViOrMax(el)
                        if (found != null) out[matched.first] = found
                    }
                    el.values.forEach { walk(it, depth + 1) }
                }
                else -> {}
            }
        }
        walk(root, 0)
    }
}
