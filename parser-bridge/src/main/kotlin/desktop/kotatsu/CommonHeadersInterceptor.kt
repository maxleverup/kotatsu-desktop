// parser-bridge/src/main/kotlin/desktop/kotatsu/CommonHeadersInterceptor.kt — Kotlin / OkHttp interceptor / JVM 17 / Windows
package desktop.kotatsu

import java.io.IOException
import java.net.IDN
import java.util.concurrent.ConcurrentHashMap
import okhttp3.HttpUrl
import okhttp3.Interceptor
import okhttp3.Request
import okhttp3.Response
import org.koitharu.kotatsu.parsers.MangaParser
import org.koitharu.kotatsu.parsers.model.MangaSource
import org.koitharu.kotatsu.parsers.model.ParserMangaSource
import org.koitharu.kotatsu.parsers.util.mergeWith

private const val HEADER_MANGA_SOURCE = "X-Manga-Source"
private const val HEADER_USER_AGENT = "User-Agent"
private const val HEADER_REFERER = "Referer"
private const val HEADER_ORIGIN = "Origin"
private const val MANGABALL_MAX_CHAPTER_LIMIT = 200

private val duaLeoMalformedPageQuery = Regex("^(.*?)\\?page=(\\d+)$")
private val duaLeoHtmlListPath = Regex("^(/truyen-moi-cap-nhat|/top-ngay|/tim-kiem|/the-loai/[^/]+)\\.html$")

internal fun normalizeVietnameseSourceUrl(sourceName: String?, url: HttpUrl): HttpUrl {
    if (sourceName != "DUALEOTRUYEN") return url
    val path = url.encodedPath
    var builder: HttpUrl.Builder? = null
    val rawQuery = url.encodedQuery
    if (rawQuery != null) {
        val match = duaLeoMalformedPageQuery.matchEntire(rawQuery)
        if (match != null) {
            val fixed = buildString {
                if (match.groupValues[1].isNotEmpty()) {
                    append(match.groupValues[1])
                    append('&')
                }
                append("page=")
                append(match.groupValues[2])
            }
            builder = (builder ?: url.newBuilder()).encodedQuery(fixed)
        }
    }
    val htmlMatch = duaLeoHtmlListPath.matchEntire(path)
    if (htmlMatch != null) {
        val nextPath = if (htmlMatch.groupValues[1] == "/top-ngay") "/truyen-tranh-hot" else htmlMatch.groupValues[1]
        builder = (builder ?: url.newBuilder()).encodedPath(nextPath)
    }
    return builder?.build() ?: url
}

private val mangaBallLegacyOrigin = Regex("^https?://(?:www\\.)?mangaball\\.com(?=$|/)", RegexOption.IGNORE_CASE)

internal fun normalizeMangaBallUrl(sourceName: String?, url: HttpUrl): HttpUrl {
    val isMangaBall = (sourceName?.startsWith("MANGABALL_") == true) ||
        url.host.equals("mangaball.com", ignoreCase = true) ||
        url.host.equals("www.mangaball.com", ignoreCase = true) ||
        url.host.equals("mangaball.net", ignoreCase = true)
    if (!isMangaBall) return url

    var builder: HttpUrl.Builder? = null
    if (url.host.equals("mangaball.com", ignoreCase = true) || url.host.equals("www.mangaball.com", ignoreCase = true)) {
        builder = url.newBuilder().host("mangaball.net")
    }
    if (url.encodedPath == "/api/v1/title/chapter-listing") {
        val limit = url.queryParameter("limit")?.toIntOrNull()
        if (limit != null && limit > MANGABALL_MAX_CHAPTER_LIMIT) {
            builder = (builder ?: url.newBuilder()).setQueryParameter("limit", MANGABALL_MAX_CHAPTER_LIMIT.toString())
        }
    }
    return builder?.build() ?: url
}

internal fun normalizeMangaBallHeaderUrl(value: String?): String? =
    value?.let { mangaBallLegacyOrigin.replace(it, "https://mangaball.net") }

internal class CommonHeadersInterceptor(
    private val contextProvider: () -> DesktopMangaLoaderContext,
    private val verifiedUserAgents: VerifiedUserAgentStore = VerifiedUserAgentStore(),
    private val lastBlockedUrlBySource: ConcurrentHashMap<String, String> = ConcurrentHashMap(),
) : Interceptor {

    private class CachedParsers {
        var domainsSnapshot: Map<String, String>? = null
        val bySource = HashMap<String, MangaParser>(16)
    }

    // Parsers are mutable interceptors; caching per worker thread & domain map eliminates
    // redundant newParserInstance() allocations across cover/page/API bursts safely.
    private val threadParsers = ThreadLocal.withInitial(::CachedParsers)

    private fun parserFor(ctx: DesktopMangaLoaderContext, source: MangaSource): MangaParser? {
        val parserSource = source as? ParserMangaSource ?: ctx.parsers.findSource(source.name) ?: return null
        val holder = threadParsers.get()
        if (holder.domainsSnapshot != ctx.domainOverrides) {
            holder.bySource.clear()
            holder.domainsSnapshot = ctx.domainOverrides
        }
        return holder.bySource.getOrPut(parserSource.name) {
            ctx.newParserInstance(parserSource)
        }
    }

    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        val ctx = contextProvider()
        val source = request.tag(MangaSource::class.java)
            ?: request.header(HEADER_MANGA_SOURCE)?.let { ctx.parsers.findSource(it) }
        val parser = source?.let { parserFor(ctx, it) }

        val upgradedUrl = if (request.url.scheme == "http" &&
            (System.getenv("KOTATSU_QA_FORCE_HTTPS_UPGRADE") == "1" ||
                (parser != null && request.url.host.equals(parser.domain, ignoreCase = true) && request.url.host != "127.0.0.1"))
        ) {
            request.url.newBuilder()
                .scheme("https")
                .apply { if (request.url.port == 80) port(443) }
                .build()
        } else request.url
        val normalizedUrl = normalizeMangaBallUrl(
            source?.name,
            normalizeVietnameseSourceUrl(source?.name, upgradedUrl),
        )
        val baseReq = if (normalizedUrl != request.url) request.newBuilder().url(normalizedUrl).build() else request

        val headersBuilder = baseReq.headers.newBuilder()
        headersBuilder.removeAll(HEADER_MANGA_SOURCE)
        if (parser != null) {
            headersBuilder.mergeWith(parser.getRequestHeaders(), replaceExisting = false)
        }
        val verifiedUa = verifiedUserAgents.getForHost(baseReq.url.host)
            ?: parser?.domain?.let(verifiedUserAgents::getForHost)
        if (verifiedUa != null) {
            headersBuilder.set(HEADER_USER_AGENT, verifiedUa)
        } else if (headersBuilder[HEADER_USER_AGENT].isNullOrBlank()) {
            headersBuilder.set(HEADER_USER_AGENT, ctx.getDefaultUserAgent())
        }
        if (headersBuilder[HEADER_REFERER].isNullOrBlank() && parser != null) {
            val asciiDomain = runCatching { IDN.toASCII(parser.domain) }.getOrNull()?.takeIf { it.isNotBlank() }
            if (asciiDomain != null) {
                headersBuilder.set(HEADER_REFERER, "https://$asciiDomain/")
            }
        }
        val isMangaBallRequest = source?.name?.startsWith("MANGABALL_") == true ||
            normalizedUrl.host.equals("mangaball.net", ignoreCase = true)
        if (isMangaBallRequest) {
            val currentReferer = headersBuilder[HEADER_REFERER]
            headersBuilder.set(
                HEADER_REFERER,
                if (currentReferer.isNullOrBlank()) "https://mangaball.net/" else normalizeMangaBallHeaderUrl(currentReferer)!!,
            )
            val currentOrigin = headersBuilder[HEADER_ORIGIN]
            if (!currentOrigin.isNullOrBlank()) {
                headersBuilder.set(HEADER_ORIGIN, normalizeMangaBallHeaderUrl(currentOrigin)!!)
            }
        }

        val newRequest = baseReq.newBuilder()
            .headers(headersBuilder.build())
            .build()

        val response = if (parser == null) {
            chain.proceed(newRequest)
        } else {
            try {
                parser.intercept(ProxyChain(chain, newRequest))
            } catch (e: ProtectedSourceException) {
                val blockedUrl = e.url.takeIf { it.startsWith("http://") || it.startsWith("https://") }
                    ?: newRequest.url.toString()
                if (source != null) lastBlockedUrlBySource[source.name] = blockedUrl
                throw e
            } catch (e: IOException) {
                if (classifyError(e).status in setOf(401, 403, 503) && source != null) {
                    lastBlockedUrlBySource[source.name] = newRequest.url.toString()
                }
                throw e
            } catch (e: Error) {
                throw e
            } catch (e: Throwable) {
                throw IOException("Error in interceptor: ${e.message}", e)
            }
        }
        if (source != null && (response.code in setOf(401, 403) ||
                (response.code == 503 && response.header("cf-mitigated").equals("challenge", true)))) {
            lastBlockedUrlBySource[source.name] = response.request.url.toString()
        }
        return response
    }

    private class ProxyChain(
        private val delegate: Interceptor.Chain,
        private val request: Request,
    ) : Interceptor.Chain by delegate {
        override fun request(): Request = request
        override fun proceed(request: Request): Response = delegate.proceed(request)
    }
}
