// parser-bridge/src/test/kotlin/desktop/kotatsu/BridgeSupportTest.kt — Kotlin / JVM 17 / Windows
package desktop.kotatsu

import java.net.SocketTimeoutException
import java.net.UnknownHostException
import javax.net.ssl.SSLException
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.ResponseBody.Companion.toResponseBody
import org.jsoup.HttpStatusException
import org.koitharu.kotatsu.parsers.exception.AuthRequiredException
import org.koitharu.kotatsu.parsers.exception.TooManyRequestExceptions
import org.koitharu.kotatsu.parsers.model.*
import kotlin.test.*

class BridgeSupportTest {
    @Test fun startPageSuffixIsRelativeAndBounded() {
        assertEquals("/?page=1", normalizeSourceSuffix("?page=1"))
        assertEquals("/?page=1", normalizeSourceSuffix("/?page=1"))
        assertEquals("/tim-truyen?page=1", normalizeSourceSuffix("/tim-truyen?page=1"))
        for (bad in listOf("", "../foo", "//example.com", "https://example.com", "/a b", "/#frag", "/a\\b", "/" + "a".repeat(256))) {
            assertNull(normalizeSourceSuffix(bad), bad)
        }
    }

    @Test fun startPageSuffixKeepsHostAndPreservesFilteredPath() {
        val url = "https://example.com/tim-truyen?page=4&category=3".toHttpUrl()
        assertEquals("/tim-truyen", applyListStartSuffix(url, url.host, "/?page=1", true).encodedPath)
        val modified = applyListStartSuffix(url, url.host, "/custom?page=1", true)
        assertEquals("/custom", modified.encodedPath)
        assertEquals("1", modified.queryParameter("page"))
        assertEquals("3", modified.queryParameter("category"))
        assertEquals("/tim-truyen", applyListStartSuffix(url, url.host, "/custom?page=1", false).encodedPath)
        assertEquals(url, applyListStartSuffix(url, "other.example.com", "/?page=1", true))
    }

    @Test fun nativeChapterThresholdIsRestrictedToVerifiedRoute() {
        val url = "https://truyenqqgo.com/tim-kiem-nang-cao/trang-2.html?sort=1&status=0&category=3&minchapter=0".toHttpUrl()
        val filtered = rewriteMinChapterUrl(url, 50)
        assertEquals("50", filtered.queryParameter("minchapter"))
        assertEquals(url.newBuilder().removeAllQueryParameters("minchapter").build(), filtered.newBuilder().removeAllQueryParameters("minchapter").build())
        for (value in listOf(0, 20, 51)) assertEquals(url, rewriteMinChapterUrl(url, value))
        for (variant in listOf(url.newBuilder().host("example.com").build(), url.newBuilder().encodedPath("/tim-kiem-nang-cao.html").build(), url.newBuilder().removeAllQueryParameters("minchapter").build())) {
            assertEquals(variant, rewriteMinChapterUrl(variant, 50))
        }
        assertFalse(supportsNativeMinChapters("TRUYENQQ"))
        assertFalse(supportsNativeMinChapters("MANGAHERE"))
    }
    private val context = DesktopMangaLoaderContext(OkHttpClient())
    private val source = requireNotNull(context.parsers.findSource("MANGADEX"))

    @Test fun customDomainsAreValidatedAndScopedToASnapshot() {
        assertEquals("next.example.com", normalizeSourceDomain(" HTTPS://Next.Example.COM/ "))
        for (bad in listOf("127.0.0.1", "localhost", "[::1]", "example.com:443", "user@example.com", "example.com/a", "example.com?x", "-a.example", "a .com", "a.com\n")) {
            assertNull(normalizeSourceDomain(bad), bad)
        }
        val state = java.util.concurrent.atomic.AtomicReference(DomainSnapshot())
        val before = context.withDomains(state.get()).newParserInstance(source)
        state.set(DomainSnapshot(1, mapOf(source.name to "next.example.com")))
        val custom = context.withDomains(state.get()).newParserInstance(source)
        assertEquals("next.example.com", custom.domain)
        state.set(DomainSnapshot(2))
        assertEquals(before.domain, context.withDomains(state.get()).newParserInstance(source).domain)
        assertEquals("next.example.com", custom.domain)
    }

    @Test fun publicCoverMimeIsBoundedToSupportedImages() {
        val jpeg = byteArrayOf(-1, -40, -1)
        assertEquals("image/jpeg", sniffCoverMime("image/jpg", jpeg))
        assertEquals("image/jpeg", sniffCoverMime(null, jpeg))
        assertEquals("image/jpeg", sniffCoverMime("application/octet-stream", jpeg))
        assertNull(sniffCoverMime("text/html", jpeg))
        assertNull(sniffCoverMime(null, "<html>verify</html>".toByteArray()))
        assertEquals("cover_unrecognized", unavailableCoverCode("text/html"))
        assertEquals("cover_unsupported", unavailableCoverCode("image/tiff"))
        assertEquals("cover_missing", classifyError(UnavailableCover("cover_missing")).code)
        for (status in listOf(401, 403, 429)) assertEquals(status, classifyError(UpstreamStatus(status)).status)
    }

    @Test fun chapterCountsAreScopedExpiringAndBounded() {
        var clock = 0L
        val cache = ChapterCountCache(2, 12) { clock }
        cache.put("A", Long.MIN_VALUE, 0)
        cache.put("B", Long.MIN_VALUE, 42)
        assertEquals(0, cache.get("A", Long.MIN_VALUE))
        cache.put("A", 2, 100)
        assertNull(cache.get("B", Long.MIN_VALUE))
        assertEquals(0, cache.get("A", Long.MIN_VALUE))
        clock = 12
        assertNull(cache.get("A", Long.MIN_VALUE))
        assertEquals("blocked", chapterCountFailure(UpstreamStatus(403)))
        assertEquals("blocked", chapterCountFailure(UpstreamStatus(429)))
        assertEquals("timeout", chapterCountFailure(SocketTimeoutException()))
        assertEquals("error", chapterCountFailure(UpstreamStatus(502)))
    }

    @Test fun catalogIncludesOnlySupportedLanguageGroups() {
        val catalog = context.parsers.sources.filter(::isCuratedSource)
        assertTrue(catalog.size in 300..380)
        assertEquals(curatedSourceLocales, catalog.map { primarySourceLocale(it.locale) }.toSet())
        assertTrue(catalog.none { it.isBroken })
        assertTrue(catalog.any { it.name == "TRUYENQQ" })
        assertFalse(isCuratedSource(source))
        assertEquals("en", primarySourceLocale(" en_US "))
        assertEquals("vi", primarySourceLocale("VN"))
    }

    @Test fun preservesCollidingDetailGenresWithoutGuessingKeys() {
        fun tag(key: String, name: String) = MangaTag(key = key, title = name, source = source)
        val names = listOf("Series", "Webtoon", "Truyện Màu", "Romance", "Drama", "Lxhentai", "Ecchi", "Ngực Lớn", "18+", "Manhwa", "Mature", "Adult")
        val original = names.map { tag("series", it) } + tag("series", " Ａｄｕｌｔ ")
        val catalog = listOf(tag("series", "Series"), tag("romance", "Romance"), tag("adult", "Adult"), tag("two", "Drama"), tag("three", "Drama"))
        assertTrue(needsDetailTagRepair(original))
        val repaired = repairDetailTags(original, catalog)
        assertEquals(names, repaired.map { it.title })
        assertEquals(listOf("series", "romance", "adult"), repaired.map { it.key }.filter { it.isNotEmpty() })
        assertNull(catalogTag(catalog, "series", "Webtoon"))
        assertNull(catalogTag(catalog, "series", "Drama"))
        assertEquals("adult", catalogTag(catalog, "series", "Ａｄｕｌｔ")?.key)
        assertEquals(names, repairDetailTags(original, emptyList()).map { it.title })
    }

    @Test fun reportsAccurateStatusWithoutUrls() {
        val url = "https://secret.example/page"
        listOf(
            Triple(ProtectedSourceException(url),403,false),
            Triple(RuntimeException(RuntimeException(HttpStatusException("Forbidden",403,url))),403,false),
            Triple(AuthRequiredException(source),401,false),
            Triple(TooManyRequestExceptions(url,100),429,false),
            Triple(HttpStatusException("Missing",404,url),404,false),
            Triple(HttpStatusException("Gateway",502,url),502,true),
            Triple(SocketTimeoutException(),504,true),
            Triple(java.io.IOException(UnknownHostException(url)),502,false),
            Triple(SSLException(url),502,false)
        ).forEach { (input,status,retryable) ->
            val error = classifyError(input)
            assertEquals(status,error.status)
            assertEquals(retryable,error.retryable)
            assertFalse(error.message.contains(url))
        }
    }

    @Test fun retriesOnlyTransientFailure() = runBlocking {
        var count = 0
        assertEquals(42, withTransientRetry(0) { if (++count == 1) throw SocketTimeoutException(); 42 })
        assertEquals(2,count)
        for (failure in listOf(UpstreamStatus(403),UpstreamStatus(429),UnknownHostException())) {
            count = 0
            assertFailsWith<java.io.IOException> { withTransientRetry(0) { count++; throw failure } }
            assertEquals(1,count)
        }
    }

    @Test fun isolatesPaginatorsAndEvicts() {
        val pool = ListParserPool(2)
        fun get(q: String, offset: Int) = pool.acquire(ListSessionKey(source.name,"UPDATED",MangaListFilter(query=q)),offset) { context.newParserInstance(source) }
        val a = get("a",0)
        assertSame(a,get("a",20))
        val next = get("a",0)
        assertNotSame(a,next)
        assertNotSame(next,get("b",0))
        get("c",0)
        assertNotSame(next,get("a",20))
    }

    @Test fun expiresAndBoundsOptions() {
        val cache = FilterOptionsCache(2,10)
        val options = MangaListFilterOptions()
        cache.put("a",options,0)
        assertSame(options,cache.get("a",9_000_000))
        assertNull(cache.get("a",10_000_000))
        cache.put("a",options,0); cache.put("b",options,0); cache.put("c",options,0)
        assertNull(cache.get("a",0)); assertSame(options,cache.get("b",0))
    }

    @Test fun parsesOfficialTagPayloadByKey() {
        val id = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
        val tags = parseMangaDexTagsJson("""{"data":[{"id":"$id","attributes":{"name":{"ja":"冒険","en":"Adventure"}}},{"id":"$id","attributes":{"name":{"en":"Duplicate"}}},{"id":"invalid"}]}""",source)
        assertEquals(listOf(MangaTag("Adventure",id,source)),tags.toList())
    }

    @Test fun commonHeadersInterceptorAttachesUserAgentRefererAndStripsSourceHeader() {
        var captured: okhttp3.Request? = null
        val interceptor = CommonHeadersInterceptor(contextProvider = { context })
        val testClient = OkHttpClient.Builder()
            .addInterceptor(interceptor)
            .addInterceptor { chain ->
                captured = chain.request()
                okhttp3.Response.Builder()
                    .request(chain.request())
                    .protocol(okhttp3.Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .body(okhttp3.ResponseBody.Companion.create(null, ByteArray(0)))
                    .build()
            }
            .build()

        val nhatTruyen = requireNotNull(context.parsers.findSource("NHATTRUYENVN"))
        val req1 = okhttp3.Request.Builder()
            .url("https://v1.beercloudy.com/cover.jpg")
            .tag(MangaSource::class.java, nhatTruyen)
            .build()
        testClient.newCall(req1).execute().close()
        val got1 = requireNotNull(captured)
        assertEquals(org.koitharu.kotatsu.parsers.network.UserAgents.CHROME_MOBILE, got1.header("User-Agent"))
        val expectedDomain = context.newParserInstance(nhatTruyen).domain
        assertEquals("https://${java.net.IDN.toASCII(expectedDomain)}/", got1.header("Referer"))

        val req2 = okhttp3.Request.Builder()
            .url("https://v1.beercloudy.com/cover2.jpg")
            .header("X-Manga-Source", nhatTruyen.name)
            .header("Referer", "https://custom-ref.example.com/")
            .build()
        testClient.newCall(req2).execute().close()
        val got2 = requireNotNull(captured)
        assertNull(got2.header("X-Manga-Source"))
        assertEquals("https://custom-ref.example.com/", got2.header("Referer"))
        assertEquals(org.koitharu.kotatsu.parsers.network.UserAgents.CHROME_MOBILE, got2.header("User-Agent"))
    }

    @Test fun relatedRankingWeightsSpecificTagsDirectHitsAuthorsAndExcludes() {
        val qq = requireNotNull(context.parsers.findSource("TRUYENQQ"))
        fun manga(id: Long, title: String, s: ParserMangaSource, tags: Set<MangaTag>, authors: Set<String> = emptySet(), rating: ContentRating = ContentRating.ADULT) =
            Manga(id = id, title = title, altTitles = emptySet(), url = "/$id", publicUrl = "https://example.org/$id",
                rating = 0.9f, contentRating = rating, coverUrl = null, tags = tags, state = MangaState.ONGOING, authors = authors, source = s)
        val broadOnly = manga(2, "Broad Manhwa", source, setOf(MangaTag("manhwa", "Manhwa", source)))
        val richTags = manga(3, "Specific Match", qq, setOf(
            MangaTag("milf", "Milf", qq), MangaTag("harem", "Harem", qq), MangaTag("mind_break", "Mind Break", qq)
        ))
        val sameAuthor = manga(4, "Author Work", source, emptySet(), authors = setOf("Sensei A"))
        val direct = manga(5, "Direct Sequel", source, emptySet())
        val excluded = manga(6, "Dismissed Work", qq, setOf(MangaTag("milf", "Milf", qq), MangaTag("harem", "Harem", qq)))
        val dupTitle = manga(7, "Specific Match", source, setOf(MangaTag("milf", "Milf", source)))

        val ranked = rankRelatedCandidates(
            seedId = 1, seedSource = source.name, seedTitle = "Seed Title", seedAltTitles = emptyList(),
            seedAuthors = setOf("Sensei A"), seedTags = listOf("milf" to "Milf", "harem" to "Harem", "mind_break" to "Mind Break", "manhwa" to "Manhwa"),
            seedAdult = true, excludeKeys = setOf("${qq.name}:6"),
            candidates = listOf(
                RelatedCandidate(source.name, broadOnly),
                RelatedCandidate(qq.name, richTags),
                RelatedCandidate(source.name, sameAuthor),
                RelatedCandidate(source.name, direct, directRelated = true),
                RelatedCandidate(qq.name, excluded),
                RelatedCandidate(source.name, dupTitle),
            )
        )
        assertTrue(ranked.none { it.manga.id == 6L })
        assertEquals(1, ranked.count { it.manga.title == "Specific Match" })
        assertTrue(ranked.indexOfFirst { it.manga.id == 3L } < ranked.indexOfFirst { it.manga.id == 2L })
        assertEquals("Liên quan trực tiếp", ranked.first { it.manga.id == 5L }.reason)
        assertEquals("Cùng tác giả", ranked.first { it.manga.id == 4L }.reason)
    }

    @Test fun dnsWireCodecAndCachingDohEnforcePublicAddresses() {
        val query = encodeDnsWireQuery("manga.example.com", 1)
        assertTrue(query.size > 16)
        // Build a synthetic RFC 8484 DNS response with a compressed pointer 0xc00c -> 93.184.216.34, TTL 120s
        val out = java.io.ByteArrayOutputStream()
        out.write(byteArrayOf(0, 0, 0x81.toByte(), 0x80.toByte(), 0, 1, 0, 1, 0, 0, 0, 0))
        out.write(query, 12, query.size - 12)
        out.write(byteArrayOf(0xc0.toByte(), 0x0c, 0, 1, 0, 1, 0, 0, 0, 120, 0, 4, 93, 184.toByte(), 216.toByte(), 34))
        val decoded = decodeDnsWireResponse("manga.example.com", out.toByteArray())
        assertEquals(0, decoded.rcode)
        assertEquals(120L, decoded.minTtlSeconds)
        assertEquals("93.184.216.34", decoded.addresses.single().hostAddress)

        var upstreamCalls = 0
        val endpoint = DohEndpoint("TEST", "https://dns.google/dns-query".toHttpUrl(), listOf(java.net.InetAddress.getByName("8.8.8.8")))
        val dns = CachingDohDns(
            endpoints = listOf(endpoint),
            dohTransportFactory = {
                OkHttpClient.Builder().addInterceptor { chain ->
                    upstreamCalls++
                    okhttp3.Response.Builder()
                        .request(chain.request())
                        .protocol(okhttp3.Protocol.HTTP_1_1)
                        .code(200)
                        .message("OK")
                        .body(okhttp3.ResponseBody.create(null, out.toByteArray()))
                        .build()
                }.build()
            },
        )
        assertEquals("93.184.216.34", dns.lookup("manga.example.com").single().hostAddress)
        val afterFirstLookup = upstreamCalls
        assertTrue(afterFirstLookup in 1..2)
        assertEquals("93.184.216.34", dns.lookup("manga.example.com").single().hostAddress)
        assertEquals(afterFirstLookup, upstreamCalls) // Served from TTL cache on second call!

        // Loopback/poisoned IP must be rejected even if returned by DoH
        val poisoned = java.io.ByteArrayOutputStream()
        poisoned.write(byteArrayOf(0, 0, 0x81.toByte(), 0x80.toByte(), 0, 1, 0, 1, 0, 0, 0, 0))
        poisoned.write(query, 12, query.size - 12)
        poisoned.write(byteArrayOf(0xc0.toByte(), 0x0c, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, 127, 0, 0, 1))
        val poisonedDns = CachingDohDns(
            endpoints = listOf(endpoint),
            dohTransportFactory = {
                OkHttpClient.Builder().addInterceptor { chain ->
                    okhttp3.Response.Builder()
                        .request(chain.request())
                        .protocol(okhttp3.Protocol.HTTP_1_1)
                        .code(200)
                        .message("OK")
                        .body(okhttp3.ResponseBody.create(null, poisoned.toByteArray()))
                        .build()
                }.build()
            },
        )
        assertFailsWith<UnknownHostException> { poisonedDns.lookup("poisoned.example.com") }
    }

    @Test fun cookieJarRateLimitCoverHashAndAlternativeSortingWork() {
        var now = System.currentTimeMillis()
        val jar = DesktopCookieJar(nowMillis = { now })
        val siteUrl = "https://manga.example.com/list".toHttpUrl()
        val c1 = okhttp3.Cookie.Builder().name("age_gate").value("1").domain("manga.example.com").path("/").expiresAt(now + 60_000L).build()
        jar.saveFromResponse(siteUrl, listOf(c1))
        assertEquals(listOf("age_gate"), jar.loadForRequest(siteUrl).map { it.name })
        now += 61_000L
        assertTrue(jar.loadForRequest(siteUrl).isEmpty())

        assertEquals(4000L, RateLimitInterceptor.parseRetryAfterMs("4", 1000L))
        assertEquals(0L, RateLimitInterceptor.parseRetryAfterMs(null, 1000L))

        // Perceptual CoverHash matches rescaled images and rejects inverted patterns
        fun makeCover(w: Int, h: Int, invert: Boolean): ByteArray {
            val img = java.awt.image.BufferedImage(w, h, java.awt.image.BufferedImage.TYPE_INT_RGB)
            for (y in 0 until h) {
                for (x in 0 until w) {
                    val v = (((x * 255) / w + (y * 120) / h) and 255).let { if (invert) 255 - it else it }
                    img.setRGB(x, y, (v shl 16) or (v shl 8) or v)
                }
            }
            return java.io.ByteArrayOutputStream().also { javax.imageio.ImageIO.write(img, "png", it) }.toByteArray()
        }
        val hLarge = requireNotNull(CoverHash.compute(makeCover(240, 340, false)))
        val hSmall = requireNotNull(CoverHash.compute(makeCover(120, 170, false)))
        val hInv = requireNotNull(CoverHash.compute(makeCover(240, 340, true)))
        assertTrue(CoverHash.similarity(hLarge, hSmall) >= 0.90)
        assertTrue(CoverHash.similarity(hLarge, hInv) < 0.25)

        // Alternative query selection & sorting
        assertEquals(listOf("Bí Mật Tiền Bối", "My Senpai Secret"), selectAlternativeQueries("Bí Mật Tiền Bối", listOf("My Senpai Secret", "先輩の秘密"), "en"))
        val qq = requireNotNull(context.parsers.findSource("TRUYENQQ"))
        val m1 = Manga(1, "Match A", emptySet(), "/1", "https://a/1", -1f, null, null, emptySet(), null, emptySet(), source = qq)
        val m2 = Manga(2, "Match B", emptySet(), "/2", "https://a/2", -1f, null, null, emptySet(), null, emptySet(), source = qq)
        val cands = listOf(
            AlternativeCandidate(qq.name, m1, matchScore = 0.90, chaptersCount = 18, coverMatch = false),
            AlternativeCandidate(qq.name, m2, matchScore = 0.88, chaptersCount = 45, coverMatch = true),
        )
        assertEquals(2L, sortAlternativeCandidates(cands, "BEST_MATCH").first().manga.id)
        assertEquals(2L, sortAlternativeCandidates(cands, "MOST_CHAPTERS").first().manga.id)
        assertEquals(1L, sortAlternativeCandidates(cands, "CLOSEST_CHAPTER_COUNT", referenceChapters = 19).first().manga.id)

        // SourceScoreTracker penalizes consecutive failures and rewards fast OK responses
        val tracker = SourceScoreTracker()
        tracker.record("FAST_SRC", "ok", 220)
        tracker.record("FAST_SRC", "ok", 240)
        tracker.record("DEAD_SRC", "protected", 1200)
        tracker.record("DEAD_SRC", "error", 5000)
        assertTrue(tracker.compositeScore("FAST_SRC") > tracker.compositeScore("DEAD_SRC"))

        // Community public similar parser
        val hints = CommunitySimilarClient.parseSimilarWorksJson("""{"workId":"w1","similar":[{"workId":"w2","title":"Peer Manga","nsfw":false,"score":1.8,"sources":[{"source":"TRUYENQQ","key":"/truyen-tranh/peer-manga"}]}]}""")
        assertEquals(1, hints.size)
        assertEquals("Peer Manga", hints[0].title)
        assertEquals("TRUYENQQ" to "/truyen-tranh/peer-manga", hints[0].sourceLinks.single())
    }

    @Test fun sessionCookiesImportVerifiedUserAgentOverrideAndBlockedUrlExtraction() {
        val now = System.currentTimeMillis()
        val jar = DesktopCookieJar(nowMillis = { now })
        val uaStore = VerifiedUserAgentStore()
        val blockedMap = java.util.concurrent.ConcurrentHashMap<String, String>()
        val targetUrl = "https://www.hentaivnx.autos/tim-truyen?page=2".toHttpUrl()

        val imported = jar.importBrowserCookies(
            targetUrl,
            listOf(
                DesktopCookieJar.BrowserCookieInput(
                    name = "cf_clearance",
                    value = "tok_abc_123",
                    domain = ".hentaivnx.autos",
                    path = "/",
                    expiresAtMillis = now + 3_600_000L,
                    secure = true,
                    httpOnly = true,
                ),
            ),
        )
        assertEquals(1, imported)
        assertEquals(listOf("cf_clearance"), jar.loadForRequest(targetUrl).map { it.name })

        uaStore.record("www.hentaivnx.autos", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) DesktopVerify/25.0")
        assertEquals("Mozilla/5.0 (Windows NT 10.0; Win64; x64) DesktopVerify/25.0", uaStore.getForHost("cdn.hentaivnx.autos"))

        var capturedUa: String? = null
        val interceptor = CommonHeadersInterceptor({ context }, uaStore, blockedMap)
        val mockClient = OkHttpClient.Builder()
            .addInterceptor(interceptor)
            .addInterceptor { chain ->
                capturedUa = chain.request().header("User-Agent")
                okhttp3.Response.Builder()
                    .request(chain.request())
                    .protocol(okhttp3.Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .body(okhttp3.ResponseBody.Companion.create(null, ByteArray(0)))
                    .build()
            }
            .build()
        val meHentai = requireNotNull(context.parsers.findSource("MEHENTAIVN"))
        mockClient.newCall(okhttp3.Request.Builder().url(targetUrl).tag(MangaSource::class.java, meHentai).build()).execute().close()
        assertEquals("Mozilla/5.0 (Windows NT 10.0; Win64; x64) DesktopVerify/25.0", capturedUa)

        // blockedUrlFrom extracts exact blocked URL without leaking URLs into BridgeError.message
        val httpEx = HttpStatusException("Forbidden", 403, "https://www.hentaivnx.autos/tim-truyen?page=2")
        assertEquals("https://www.hentaivnx.autos/tim-truyen?page=2", blockedUrlFrom(httpEx))
        assertFalse(classifyError(httpEx).message.contains("hentaivnx"))
    }

    @Test fun faviconsHtmlTitleEntitiesAndChromiumCookieDecryption() {
        assertEquals("image/x-icon", sniffIconMime(null, byteArrayOf(0, 0, 1, 0, 1, 0)))
        assertEquals("image/x-icon", sniffIconMime("image/vnd.microsoft.icon", byteArrayOf(1, 2, 3, 4)))
        assertNull(sniffIconMime("image/x-icon", "<html>denied</html>".toByteArray()))
        assertEquals("Love Laika’s Lewd Lineup & More", cleanMangaTitle("Love Laika&#8217;s Lewd Lineup &amp; More"))
        assertEquals("www.hentaivnx.autos".let(::registrableDomainKey), "hentaivnx.autos")
        assertEquals("sub.example.co.uk".let(::registrableDomainKey), "example.co.uk")

        val key = ByteArray(32) { (it + 7).toByte() }
        val nonce = ByteArray(12) { (it + 1).toByte() }
        fun encrypt(plain: ByteArray): ByteArray {
            val c = javax.crypto.Cipher.getInstance("AES/GCM/NoPadding")
            c.init(javax.crypto.Cipher.ENCRYPT_MODE, javax.crypto.spec.SecretKeySpec(key, "AES"), javax.crypto.spec.GCMParameterSpec(128, nonce))
            return "v10".toByteArray(Charsets.US_ASCII) + nonce + c.doFinal(plain)
        }
        val plainCookie = "cf_token_xyz_123"
        assertEquals(plainCookie, decryptChromiumGcmCookie(key, encrypt(plainCookie.toByteArray(Charsets.UTF_8)), dbVersion = 23))
        val hostDigest = ByteArray(32) { (0x80 + it).toByte() }
        assertEquals(plainCookie, decryptChromiumGcmCookie(key, encrypt(hostDigest + plainCookie.toByteArray(Charsets.UTF_8)), dbVersion = 24))
    }

    @Test fun webViewFallbackInterceptorRecovers403ForDocumentsAndSkipsImageOrBypassRequests() {
        val token = "0123456789abcdef".repeat(4)
        var fallbackCalls = 0
        val server = com.sun.net.httpserver.HttpServer.create(java.net.InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/webview-fetch") { ex ->
            fallbackCalls++
            assertEquals(token, ex.requestHeaders.getFirst("X-Webview-Token"))
            val body = "<html><body>page2 ok</body></html>".toByteArray(Charsets.UTF_8)
            ex.responseHeaders.set("Content-Type", "text/html; charset=utf-8")
            ex.responseHeaders.set("X-Upstream-Status", "200")
            ex.responseHeaders.set("X-Upstream-Url", "https://www.hentaivnx.autos/?page=2")
            ex.sendResponseHeaders(200, body.size.toLong())
            ex.responseBody.use { it.write(body) }
        }
        server.start()
        try {
            val uaStore = VerifiedUserAgentStore()
            val wvClient = WebViewFetchClient(server.address.port, token)
            val fallbackInterceptor = WebViewFallbackInterceptor(wvClient, uaStore)
            val mockHttp = OkHttpClient.Builder()
                .addInterceptor(fallbackInterceptor)
                .addInterceptor { chain ->
                    okhttp3.Response.Builder()
                        .request(chain.request())
                        .protocol(okhttp3.Protocol.HTTP_1_1)
                        .code(403)
                        .message("Forbidden")
                        .header("cf-mitigated", "challenge")
                        .body(okhttp3.ResponseBody.Companion.create(null, ByteArray(0)))
                        .build()
                }
                .build()

            // Image fetches and explicit skip-header requests must skip WebView fallback and stay 403.
            mockHttp.newCall(
                okhttp3.Request.Builder()
                    .url("https://unverified.example.com/cover.jpg")
                    .header("X-Webview-Resource", "image")
                    .build()
            ).execute().use { res ->
                assertEquals(403, res.code)
                assertEquals(0, fallbackCalls)
            }
            mockHttp.newCall(
                okhttp3.Request.Builder()
                    .url("https://unverified.example.com/?page=2")
                    .header("X-Skip-Webview-Fallback", "1")
                    .build()
            ).execute().use { res ->
                assertEquals(403, res.code)
                assertEquals(0, fallbackCalls)
            }

            // Document requests recover 200 OK transparently even before explicit verification.
            mockHttp.newCall(okhttp3.Request.Builder().url("https://www.hentaivnx.autos/?page=2").build()).execute().use { res ->
                assertEquals(200, res.code)
                assertEquals("<html><body>page2 ok</body></html>", res.body.string())
                assertEquals(1, fallbackCalls)
            }
        } finally {
            server.stop(0)
        }
    }

    @Test fun listResponseChapterExtractorReadsHtmlCardsAndJsonPayloadsWithoutTitleBleed() {
        val qq = requireNotNull(context.parsers.findSource("TRUYENQQ"))
        val m1 = Manga(101, "100 Ngày Yêu", emptySet(), "/truyen-hentai/100-ngay-yeu", "https://example.org/truyen-hentai/100-ngay-yeu", -1f, null, null, emptySet(), null, emptySet(), source = qq)
        val m2 = Manga(102, "Short Story", emptySet(), "/truyen-hentai/short-story", "https://example.org/truyen-hentai/short-story", -1f, null, null, emptySet(), null, emptySet(), source = qq)
        val m3 = Manga(103, "Long Series", emptySet(), "/truyen-hentai/long-series", "https://example.org/truyen-hentai/long-series", -1f, null, null, emptySet(), null, emptySet(), source = qq)

        val html = """
            <html><body><div class="row">
              <div class="item">
                <a href="/truyen-hentai/100-ngay-yeu"><img src="/1.jpg"/></a>
                <h3><a href="/truyen-hentai/100-ngay-yeu">100 Ngày Yêu</a></h3>
                <span class="chapter"><a href="/doc-truyen/100-ngay-yeu/chap-12">Chapter 12</a></span>
              </div>
              <div class="item">
                <h3><a href="/truyen-hentai/short-story">Short Story</a></h3>
                <span class="badge">OneShot</span>
              </div>
              <div class="item">
                <h3><a href="/truyen-hentai/long-series">Long Series</a></h3>
                <p>135 chương · mới</p>
              </div>
            </div></body></html>
        """.trimIndent()
        val htmlCounts = ListResponseChapterExtractor.extractCounts(
            listOf(m1, m2, m3),
            listOf(CapturedListResponse("https://example.org/", "text/html", html)),
        )
        assertEquals(12, htmlCounts[101L])
        assertEquals(1, htmlCounts[102L])
        assertEquals(135, htmlCounts[103L])

        val j1 = Manga(201, "JSON Series", emptySet(), "/v1/api/truyen-tranh/json-series", "https://otruyenapi.com/json-series", -1f, null, null, emptySet(), null, emptySet(), source = qq)
        val j2 = Manga(202, "Count Series", emptySet(), "/manga/count-series", "https://mangadex.org/manga/count-series", -1f, null, null, emptySet(), null, emptySet(), source = qq)
        val jsonBody = """
            {"data":{"items":[
              {"slug":"json-series","chaptersLatest":[{"chapter_name":"48"}]},
              {"slug":"count-series","chapters_count":77}
            ]}}
        """.trimIndent()
        val jsonCounts = ListResponseChapterExtractor.extractCounts(
            listOf(j1, j2),
            listOf(CapturedListResponse("https://otruyenapi.com/v1/api/home", "application/json", jsonBody)),
        )
        assertEquals(48, jsonCounts[201L])
        assertEquals(77, jsonCounts[202L])
    }

    @Test fun extractsAccurateChapterCountsFromTruyenQqHtmlAndSkipsViewCounts() {
        val qq = requireNotNull(context.parsers.findSource("TRUYENQQ"))
        val sekitou = Manga(301, "Sekitou Elegy", emptySet(), "/truyen-tranh/sekitou-elegy-13737", "https://truyenqqgo.com/truyen-tranh/sekitou-elegy-13737", -1f, null, null, emptySet(), null, emptySet(), source = qq)
        val chiikawa = Manga(302, "Chiikawa", emptySet(), "/truyen-tranh/chiikawa-25367", "https://truyenqqgo.com/truyen-tranh/chiikawa-25367", -1f, null, null, emptySet(), null, emptySet(), source = qq)
        val uma = Manga(303, "Uma Musume", emptySet(), "/truyen-tranh/uma-musume-21497", "https://truyenqqgo.com/truyen-tranh/uma-musume-21497", -1f, null, null, emptySet(), null, emptySet(), source = qq)
        val newNormal = Manga(304, "New Normal", emptySet(), "/truyen-tranh/new-normal-10939", "https://truyenqqgo.com/truyen-tranh/new-normal-10939", -1f, null, null, emptySet(), null, emptySet(), source = qq)

        val html = """
            <html><body><ul class="list_grid grid">
              <li>
                <div class="book_avatar"><a href="/truyen-tranh/sekitou-elegy-13737"><img src="/1.jpg"/></a><div class="top-notice"><span class="time-ago">15 Giờ Trước</span></div></div>
                <div class="book_info">
                  <h3><a href="/truyen-tranh/sekitou-elegy-13737">Sekitou Elegy</a></h3>
                  <div class="text_detail"><span><i></i> 421 </span><span><i></i>123,939 </span></div>
                  <div class="last_chapter"><a href="/truyen-tranh/sekitou-elegy-13737-chap-67" title="Chapter 67">Chapter 67</a></div>
                  <div class="more-info" style="display:none;"><p class="info">Lượt xem: 123,939</p></div>
                </div>
              </li>
              <li>
                <div class="book_avatar"><a href="/truyen-tranh/chiikawa-25367"><img src="/2.jpg"/></a></div>
                <div class="book_info">
                  <h3><a href="/truyen-tranh/chiikawa-25367">Chiikawa</a></h3>
                  <div class="text_detail"><span><i></i> 97 </span><span><i></i>10,840 </span></div>
                  <div class="last_chapter"><a href="/truyen-tranh/chiikawa-25367-chap-10" title="Chapter 10">Chapter 10</a></div>
                </div>
              </li>
              <li>
                <div class="book_avatar"><a href="/truyen-tranh/uma-musume-21497"><img src="/3.jpg"/></a></div>
                <div class="book_info">
                  <h3><a href="/truyen-tranh/uma-musume-21497">Uma Musume</a></h3>
                  <div class="text_detail"><span><i></i> 959 </span><span><i></i>300,535 </span></div>
                  <div class="last_chapter"><a href="/truyen-tranh/uma-musume-21497-chap-141" title="Chapter 141">Chapter 141</a></div>
                </div>
              </li>
              <li>
                <div class="book_avatar"><a href="/truyen-tranh/new-normal-10939"><img src="/4.jpg"/></a></div>
                <div class="book_info">
                  <h3><a href="/truyen-tranh/new-normal-10939">New Normal</a></h3>
                  <div class="text_detail"><span><i></i> 1,337 </span><span><i></i>200,370 </span></div>
                  <div class="last_chapter"><a href="/truyen-tranh/new-normal-10939-chap-19" title="Chapter 19">Chapter 19</a></div>
                </div>
              </li>
            </ul></body></html>
        """.trimIndent()
        val counts = ListResponseChapterExtractor.extractCounts(
            listOf(sekitou, chiikawa, uma, newNormal),
            listOf(CapturedListResponse("https://truyenqqgo.com/the-loai/slice-of-life-46.html", "text/html", html)),
        )
        assertEquals(67, counts[301L])
        assertEquals(10, counts[302L])
        assertEquals(141, counts[303L])
        assertEquals(19, counts[304L])
        assertEquals(141, ListResponseChapterExtractor.parseCountFromText("300,540 Chapter 141"))
        assertEquals(135, ListResponseChapterExtractor.parseCountFromText("135 chương · mới"))
    }

    @Test fun systemDnsFirstCachesPublicAndFailsOverToDohOnPoisonedIp() {
        val publicIp = java.net.InetAddress.getByName("93.184.216.34")
        val loopbackIp = java.net.InetAddress.getByName("127.0.0.1")
        val dohQuery = encodeDnsWireQuery("fast-cdn.example.com", 1)
        val out = java.io.ByteArrayOutputStream()
        out.write(byteArrayOf(0, 0, 0x81.toByte(), 0x80.toByte(), 0, 1, 0, 1, 0, 0, 0, 0))
        out.write(dohQuery, 12, dohQuery.size - 12)
        out.write(byteArrayOf(0xc0.toByte(), 0x0c, 0, 1, 0, 1, 0, 0, 0, 120, 0, 4, 93, 184.toByte(), 216.toByte(), 34))

        var dohCalls = 0
        var systemResult: List<java.net.InetAddress> = listOf(publicIp)
        val dns = CachingDohDns(
            endpoints = listOf(DohEndpoint("TEST", "https://dns.google/dns-query".toHttpUrl(), listOf(java.net.InetAddress.getByName("8.8.8.8")))),
            fallbackDns = okhttp3.Dns { host ->
                if (systemResult.isEmpty()) throw UnknownHostException(host)
                systemResult
            },
            preferSystemDnsFirst = true,
            dohTransportFactory = {
                OkHttpClient.Builder().addInterceptor { chain ->
                    dohCalls++
                    okhttp3.Response.Builder()
                        .request(chain.request())
                        .protocol(okhttp3.Protocol.HTTP_1_1)
                        .code(200)
                        .message("OK")
                        .body(okhttp3.ResponseBody.Companion.create(null, out.toByteArray()))
                        .build()
                }.build()
            },
        )
        // Public OS DNS succeeds with 0 DoH round-trips
        assertEquals(listOf(publicIp), dns.lookup("fast-cdn.example.com"))
        assertEquals(0, dohCalls)

        // Poisoned/non-public OS DNS fails over to DoH cleanly
        systemResult = listOf(loopbackIp)
        assertEquals("93.184.216.34", dns.lookup("blocked-by-isp.example.com").single().hostAddress)
        assertTrue(dohCalls in 1..2)
    }

    @Test fun rateLimitRetriesWithoutRetryAfterAndInvokePagedListPreservesExactPageWhenRecreated() {
        var hits = 0
        val sleeperClient = OkHttpClient.Builder()
            .addInterceptor(RateLimitInterceptor(maxInlineWaitMs = 2_000L))
            .addInterceptor { chain ->
                hits++
                val code = if (hits == 1) 429 else 200
                okhttp3.Response.Builder()
                    .request(chain.request())
                    .protocol(okhttp3.Protocol.HTTP_1_1)
                    .code(code)
                    .message(if (code == 200) "OK" else "Too Many Requests")
                    .body(okhttp3.ResponseBody.Companion.create(null, "ok"))
                    .build()
            }
            .build()
        sleeperClient.newCall(okhttp3.Request.Builder().url("https://example.com/page-12").build()).execute().use { res ->
            assertEquals(200, res.code)
        }
        assertEquals(2, hits)

        val seenPages = mutableListOf<Int>()
        val pagedSource = MangaParserSource.MANGAHERE
        class FakePagedParser : org.koitharu.kotatsu.parsers.core.PagedMangaParser(context, pagedSource, 44) {
            override val configKeyDomain = org.koitharu.kotatsu.parsers.config.ConfigKey.Domain("example.com")
            override val availableSortOrders = setOf(SortOrder.UPDATED)
            override val filterCapabilities = MangaListFilterCapabilities()
            override suspend fun getFilterOptions() = MangaListFilterOptions()
            override suspend fun getDetails(manga: Manga) = manga
            override suspend fun getPages(chapter: MangaChapter) = emptyList<MangaPage>()
            override suspend fun getListPage(page: Int, order: SortOrder, filter: MangaListFilter): List<Manga> {
                seenPages += page
                return (1..36).map { i ->
                    val id = page.toLong() * 100 + i
                    Manga(id, "M$id", emptySet(), "/$id", "https://example.com/$id", -1f, null, null, emptySet(), null, emptySet(), source = source)
                }
            }
        }
        val firstParser = FakePagedParser()
        kotlinx.coroutines.runBlocking {
            invokePagedList(firstParser, 0, 0, false, SortOrder.UPDATED, MangaListFilter.EMPTY)
            invokePagedList(firstParser, 36, 1, true, SortOrder.UPDATED, MangaListFilter.EMPTY)
            // Simulate parser recreation mid-scroll at offset=216, pageIndex=6 (36 items/page vs initialPageSize=44)
            val recreated = FakePagedParser()
            invokePagedList(recreated, 216, 6, false, SortOrder.UPDATED, MangaListFilter.EMPTY)
            invokePagedList(recreated, 252, 7, true, SortOrder.UPDATED, MangaListFilter.EMPTY)
        }
        assertEquals(listOf(1, 2, 7, 8), seenPages)
    }

    @Test fun orgJsonCoercesScalarNumbersAndBooleansLikeAndroid() {
        val obj = org.json.JSONObject("""{"chapter_num":44.5,"chapter_int":44,"id":9007199254740993,"flag":true,"nullVal":null,"nested":{"a":1}}""")
        assertEquals("44.5", obj.getString("chapter_num"))
        assertEquals("44", obj.getString("chapter_int"))
        assertEquals("9007199254740993", obj.getString("id"))
        assertEquals("true", obj.getString("flag"))
        assertFailsWith<org.json.JSONException> { obj.getString("nullVal") }
        assertFailsWith<org.json.JSONException> { obj.getString("nested") }

        val arr = org.json.JSONArray("""[44.5, 44, false, null]""")
        assertEquals("44.5", arr.getString(0))
        assertEquals("44", arr.getString(1))
        assertEquals("false", arr.getString(2))
        assertFailsWith<org.json.JSONException> { arr.getString(3) }
    }

    @Test fun cachingDohDnsReturnsIpv6AndIpv4AndPrefersDohFirst() {
        val sysIp = java.net.InetAddress.getByName("198.51.100.10")
        val v4Ip = java.net.InetAddress.getByName("93.184.216.34")
        val v6Ip = java.net.InetAddress.getByName("2606:2800:220:1:248:1893:25c8:1946")
        val endpoint = DohEndpoint("TEST", "https://dns.google/dns-query".toHttpUrl(), listOf(sysIp))
        val dns = CachingDohDns(
            endpoints = listOf(endpoint),
            fallbackDns = okhttp3.Dns { listOf(sysIp) },
            preferSystemDnsFirst = false,
            dohTransportFactory = { _ ->
                OkHttpClient.Builder().addInterceptor { chain ->
                    val bodyBytes = okio.Buffer().also { chain.request().body!!.writeTo(it) }.readByteArray()
                    val qtype = ((bodyBytes[bodyBytes.size - 4].toInt() and 0xff) shl 8) or (bodyBytes[bodyBytes.size - 3].toInt() and 0xff)
                    val out = java.io.ByteArrayOutputStream()
                    out.write(bodyBytes, 0, 2)
                    out.write(byteArrayOf(0x81.toByte(), 0x80.toByte(), 0, 1, 0, 1, 0, 0, 0, 0))
                    out.write(bodyBytes, 12, bodyBytes.size - 12)
                    out.write(byteArrayOf(0xc0.toByte(), 12))
                    val rdata = if (qtype == 28) v6Ip.address else v4Ip.address
                    out.write(byteArrayOf(0, qtype.toByte(), 0, 1, 0, 0, 0, 120, 0, rdata.size.toByte()))
                    out.write(rdata)
                    okhttp3.Response.Builder()
                        .request(chain.request())
                        .protocol(okhttp3.Protocol.HTTP_1_1)
                        .code(200)
                        .message("OK")
                        .body(okhttp3.ResponseBody.Companion.create(null, out.toByteArray()))
                        .build()
                }.build()
            },
        )
        val resolved = dns.lookup("dualstack.example.com")
        assertEquals(listOf(v4Ip, v6Ip), resolved)
    }

    @Test fun desktopContextRedrawImageResponseOutputsFastJpegAndAllowsTallStrips() {
        val src = java.awt.image.BufferedImage(120, 160, java.awt.image.BufferedImage.TYPE_INT_RGB).apply {
            val g = createGraphics()
            g.color = java.awt.Color(0x22, 0x66, 0xAA)
            g.fillRect(0, 0, width, height)
            g.dispose()
        }
        val rawPng = java.io.ByteArrayOutputStream().use { out ->
            check(javax.imageio.ImageIO.write(src, "png", out))
            out.toByteArray()
        }
        val req = okhttp3.Request.Builder().url("https://img.example.com/1.png").build()
        val resp = okhttp3.Response.Builder()
            .request(req)
            .protocol(okhttp3.Protocol.HTTP_1_1)
            .code(200)
            .message("OK")
            .header("Content-Type", "image/png")
            .body(rawPng.toResponseBody("image/png".toMediaType()))
            .build()
        val outResp = context.redrawImageResponse(resp) { bmp ->
            val dst = context.createBitmap(bmp.width, bmp.height)
            dst.drawBitmap(
                bmp,
                org.koitharu.kotatsu.parsers.bitmap.Rect(0, 0, bmp.width, bmp.height),
                org.koitharu.kotatsu.parsers.bitmap.Rect(0, 0, bmp.width, bmp.height),
            )
            dst
        }
        outResp.use {
            assertEquals("image/jpeg", it.header("Content-Type"))
            val outBytes = it.body.bytes()
            assertTrue(outBytes.size > 100 && outBytes[0] == 0xFF.toByte() && outBytes[1] == 0xD8.toByte())
        }
    }

    @Test fun kuroNekoUnpacksHunterKuroReaderPagesAndSkipsSpinner() {
        val innerJs = """new KuroReader('#chapter-content', ["https:\/\/img.shousetsu.dev\/data\/0.jpg","https:\/\/img.shousetsu.dev\/data\/1.jpg"], 0);"""
        val charset = "0123456789abcdefghijklmnopqrstuvwxyz"
        val delim = charset[16]
        val offset = 7
        val encoded = buildString {
            for (ch in innerJs) {
                append((ch.code + offset).toString(16))
                append(delim)
            }
        }
        val packedScript = """eval(function(h,u,n,t,e,r){return h;}("$encoded",12,"$charset",$offset,16,3))"""
        val html = """
            <html><body>
              <div id="chapter-content"></div>
              <script>$packedScript</script>
              <div class="text-center"><img src="/storage/images/default/loading.gif" /></div>
            </body></html>
        """.trimIndent()
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            okhttp3.Response.Builder()
                .request(chain.request())
                .protocol(okhttp3.Protocol.HTTP_1_1)
                .code(200)
                .message("OK")
                .body(html.toResponseBody("text/html; charset=utf-8".toMediaType()))
                .build()
        }.build()
        val kuro = DesktopMangaLoaderContext(client).parsers.findSource("KURONEKO")!!
        val parser = DesktopMangaLoaderContext(client).newParserInstance(kuro)
        val pages = runBlocking {
            parser.getPages(MangaChapter(1L, "Ch 1", 1f, 0, "/truyen/demo/ch-1", null, 0L, null, kuro))
        }
        assertEquals(
            listOf("https://img.shousetsu.dev/data/0.jpg", "https://img.shousetsu.dev/data/1.jpg"),
            pages.map { it.url },
        )
    }

    @Test fun damCoNuongParsesNewChapterListAndDecryptsCipherPages() {
        val masterKey = byteArrayOf(
            0x61, 0x57, 0x46, 0xb9.toByte(), 0x3f, 0x11, 0x8c.toByte(), 0x35,
            0xa4.toByte(), 0x79, 0x08, 0xed.toByte(), 0xee.toByte(), 0xce.toByte(), 0xe6.toByte(), 0xbf.toByte(),
            0x9d.toByte(), 0xec.toByte(), 0x98.toByte(), 0xca.toByte(), 0x4b, 0xad.toByte(), 0xc2.toByte(), 0x81.toByte(),
            0xb8.toByte(), 0x63, 0x2c, 0xf1.toByte(), 0xea.toByte(), 0xe0.toByte(), 0xf0.toByte(), 0x1b,
        )
        fun hmac(k: ByteArray, d: ByteArray) = javax.crypto.Mac.getInstance("HmacSHA256").run {
            init(javax.crypto.spec.SecretKeySpec(k, "HmacSHA256"))
            doFinal(d)
        }
        val cipherPath = "demo-manga/chapter-1"
        val tokKey = hmac(masterKey, "tok".toByteArray())
        val encKey = hmac(masterKey, "enc".toByteArray())
        val tokBytes = byteArrayOf(0x01) + hmac(tokKey, cipherPath.toByteArray()).copyOfRange(0, 16)
        val tok = java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(tokBytes)
        val aesKey = hmac(encKey, tok.toByteArray())
        val iv = ByteArray(12) { (it + 3).toByte() }
        val c = javax.crypto.Cipher.getInstance("AES/GCM/NoPadding")
        c.init(javax.crypto.Cipher.ENCRYPT_MODE, javax.crypto.spec.SecretKeySpec(aesKey, "AES"), javax.crypto.spec.GCMParameterSpec(128, iv))
        c.updateAAD(cipherPath.toByteArray())
        val ct = c.doFinal("""{"p":["https://cdn.example.com/1.jpg","https://cdn.example.com/2.jpg"]}""".toByteArray())
        val eStr = java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(iv + ct)
        val detailHtml = """
            <html><body>
              <div class="mt-2">Tình trạng: <span>Đang tiến hành</span></div>
              <ul id="md-chapter-list">
                <li><a class="md-ch" href="/truyen/demo-manga/chapter-1"><span class="md-ch-title">Chapter 1</span><span class="md-ch-meta">2 ngày trước</span></a></li>
              </ul>
            </body></html>
        """.trimIndent()
        val chHtml = """<html><body><div id="chapter-content" data-cipher-path="$cipherPath"></div></body></html>"""
        val apiJson = """{"e":"$eStr"}"""
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            val req = chain.request()
            val (ctHeader, body) = when (req.url.encodedPath) {
                "/truyen/demo-manga" -> "text/html; charset=utf-8" to detailHtml
                "/truyen/demo-manga/chapter-1" -> "text/html; charset=utf-8" to chHtml
                "/_c/mangas/demo-manga/chapters/chapter-1/pages" -> {
                    assertEquals(tok, req.url.queryParameter("_"))
                    "application/json" to apiJson
                }
                else -> "text/plain" to ""
            }
            okhttp3.Response.Builder()
                .request(req).protocol(okhttp3.Protocol.HTTP_1_1).code(200).message("OK")
                .body(body.toResponseBody(ctHeader.toMediaType())).build()
        }.build()
        val testCtx = DesktopMangaLoaderContext(client)
        val dcn = testCtx.parsers.findSource("DAMCONUONG")!!
        val parser = testCtx.newParserInstance(dcn)
        val details = runBlocking {
            parser.getDetails(Manga(id = 1L, title = "Demo", altTitles = emptySet(), url = "/truyen/demo-manga", publicUrl = "https://damconuong.cafe/truyen/demo-manga", rating = -1f, contentRating = null, coverUrl = null, tags = emptySet(), state = null, authors = emptySet(), source = dcn))
        }
        assertEquals(1, details.chapters?.size)
        val pages = runBlocking { parser.getPages(details.chapters!!.first()) }
        assertEquals(listOf("https://cdn.example.com/1.jpg", "https://cdn.example.com/2.jpg"), pages.map { it.url })
    }

    @Test fun vietnameseSourceMirrorsRespectManualOverridesAndNormalizeDuaLeoUrls() {
        val duaLeo = requireNotNull(context.parsers.findSource("DUALEOTRUYEN"))
        assertEquals("dualeotruyenxm.com", context.newParserInstance(duaLeo).domain)
        val manual = context.withDomains(DomainSnapshot(1, mapOf("DUALEOTRUYEN" to "custom.dualeo.example")))
        assertEquals("custom.dualeo.example", manual.newParserInstance(duaLeo).domain)

        val fixedPage = normalizeVietnameseSourceUrl("DUALEOTRUYEN", "https://dualeotruyenxm.com/tim-kiem.html?key=abc?page=2".toHttpUrl())
        assertEquals("/tim-kiem", fixedPage.encodedPath)
        assertEquals("abc", fixedPage.queryParameter("key"))
        assertEquals("2", fixedPage.queryParameter("page"))

        val fixedLatest = normalizeVietnameseSourceUrl("DUALEOTRUYEN", "https://dualeotruyenxm.com/truyen-moi-cap-nhat.html".toHttpUrl())
        assertEquals("/truyen-moi-cap-nhat", fixedLatest.encodedPath)

        val untouchedDetail = normalizeVietnameseSourceUrl("DUALEOTRUYEN", "https://dualeotruyenxm.com/truyen-tranh/demo.html".toHttpUrl())
        assertEquals("/truyen-tranh/demo.html", untouchedDetail.encodedPath)
    }

    @Test fun duaLeoTruyenDecodesV10ImagesAndCanvasesWhileDroppingDecoyTraps() {
        val secretHex = "00112233445566778899aabbccddeeff"
        val secretBytes = ByteArray(16) { idx ->
            ((Character.digit(secretHex[idx * 2], 16) shl 4) or Character.digit(secretHex[idx * 2 + 1], 16)).toByte()
        }
        fun sha256(b: ByteArray) = java.security.MessageDigest.getInstance("SHA-256").digest(b)
        fun keyStream(prefix: ByteArray, tail: ByteArray, len: Int): ByteArray {
            val out = ByteArray(len)
            val mat = ByteArray(prefix.size + tail.size + 2)
            System.arraycopy(prefix, 0, mat, 0, prefix.size)
            System.arraycopy(tail, 0, mat, prefix.size, tail.size)
            var filled = 0
            var ctr = 0
            while (filled < len) {
                mat[mat.size - 2] = ((ctr ushr 8) and 0xff).toByte()
                mat[mat.size - 1] = (ctr and 0xff).toByte()
                ctr++
                val blk = sha256(mat)
                val take = minOf(blk.size, len - filled)
                System.arraycopy(blk, 0, out, filled, take)
                filled += take
            }
            return out
        }
        fun b64u(b: ByteArray): String = java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(b)
        fun obfuscateName(name: String, macCorrupt: Boolean = false): String {
            val nonce = byteArrayOf(1, 2, 3, 4, 5, 6, 7)
            val nameBytes = name.toByteArray(Charsets.UTF_8)
            val ks = keyStream(secretBytes, nonce, nameBytes.size)
            val cipher = ByteArray(nameBytes.size) { i -> (nameBytes[i].toInt() xor ks[i].toInt()).toByte() }
            val mac = javax.crypto.Mac.getInstance("HmacSHA256").apply {
                init(javax.crypto.spec.SecretKeySpec(secretBytes, "HmacSHA256"))
            }.doFinal(nameBytes + nonce + cipher).copyOfRange(0, 12)
            if (macCorrupt) mac[0] = (mac[0].toInt() xor 0xff).toByte()
            return "zo_" + b64u(nonce + mac + cipher) + ".webp"
        }
        fun maskToken(pathWithHostIdx: String, seedMask: Int, mul: Int, add: Int, mix: Int, seedAtEnd: Boolean): String {
            val plain = pathWithHostIdx.toByteArray(Charsets.UTF_8)
            val rawSeed = 0x5a
            var state = rawSeed xor seedMask
            val enc = ByteArray(plain.size)
            for (i in plain.indices) {
                state = ((state * mul) + add) and 0xff
                enc[i] = ((plain[i].toInt() and 0xff) xor state xor ((i * mix) and 0xff)).toByte()
            }
            return b64u(if (seedAtEnd) enc + byteArrayOf(rawSeed.toByte()) else byteArrayOf(rawSeed.toByte()) + enc)
        }

        val imgUrlPath = "/upload/${obfuscateName("real_page_1")}a"
        val decoyUrlPath = "/upload/${obfuscateName("trap_decoy", macCorrupt = true)}a"
        val canvasUrlPath = "/upload/${obfuscateName("real_canvas_2")}b"
        val canvasToken = maskToken(canvasUrlPath, 51 xor 0x3b, 83, 59, 13, seedAtEnd = false)
        val cfgArr = org.json.JSONArray(listOf(
            51,
            listOf("https://cdn0.example", "https://cdn1.example"),
            "data-bbbb12",
            secretHex,
            205,
            listOf(canvasToken),
            "data-eeee12",
            "zo_",
            "canvcls",
            13,
            "data-aaaa12",
            "imgcls",
        )).toString().toByteArray(Charsets.UTF_8)
        val seed2 = byteArrayOf(0x12, 0x34)
        val cfgKs = keyStream(seed2, "cfgA".toByteArray(Charsets.US_ASCII), cfgArr.size)
        val cfgEnc = b64u(seed2 + ByteArray(cfgArr.size) { i -> (cfgArr[i].toInt() xor cfgKs[i].toInt()).toByte() })
        val chunk = cfgEnc.length / 5
        val s1 = cfgEnc.substring(0, chunk)
        val s2 = cfgEnc.substring(chunk, chunk * 2)
        val s3 = cfgEnc.substring(chunk * 2, chunk * 3)
        val s4 = cfgEnc.substring(chunk * 3, chunk * 4)
        val s5 = cfgEnc.substring(chunk * 4)

        val imgToken = maskToken(imgUrlPath, 51, 205, 13, 41, seedAtEnd = true)
        val decoyToken = maskToken(decoyUrlPath, 51, 205, 13, 41, seedAtEnd = true)
        val html = """
            <html><body>
              <div class="content_view_chap">
                <img class="imgcls" data-bbbb12="${imgToken.substring(0, 6)}" data-eeee12="${imgToken.substring(6, 12)}" data-aaaa12="${imgToken.substring(12)}" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">
                <img class="imgcls" data-bbbb12="${decoyToken.substring(0, 6)}" data-eeee12="${decoyToken.substring(6, 12)}" data-aaaa12="${decoyToken.substring(12)}" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">
                <canvas class="canvcls"></canvas>
              </div>
              <script data-zzzz01="$s1" data-yyyy01="$s2" data-xxxx01="$s3" data-wwww01="$s4" data-vvvv01="$s5" data-odd1234="decoy">/* cfgA */</script>
            </body></html>
        """.trimIndent()

        val client = OkHttpClient.Builder().addInterceptor { chain ->
            okhttp3.Response.Builder()
                .request(chain.request())
                .protocol(okhttp3.Protocol.HTTP_1_1)
                .code(200)
                .message("OK")
                .body(html.toResponseBody("text/html; charset=utf-8".toMediaType()))
                .build()
        }.build()
        val testCtx = DesktopMangaLoaderContext(client)
        val duaLeo = requireNotNull(testCtx.parsers.findSource("DUALEOTRUYEN"))
        val parser = testCtx.newParserInstance(duaLeo)
        val pages = runBlocking {
            parser.getPages(MangaChapter(1L, "Ch 1", 1f, 0, "/chap-1", null, 0L, null, duaLeo))
        }
        assertEquals(listOf("https://cdn0.example/upload/real_page_1.webp", "https://cdn1.example/upload/real_canvas_2.webp"), pages.map { it.url })
    }

    @Test fun lxMangaRequestsBrowserVerificationOn403AndUnlocksLivewireManifest() {
        val mfKey = "TestSecretKey1234567890"
        val mfKid = "kid9988"
        fun xorEncodeB64(jsonStr: String): String {
            val bytes = jsonStr.toByteArray(Charsets.UTF_8)
            val out = ByteArray(bytes.size) { i -> ((bytes[i].toInt() and 0xff) xor (mfKey[i % mfKey.length].code and 0xff)).toByte() }
            return java.util.Base64.getEncoder().encodeToString(out)
        }
        val innerJs = """var __lxMfkey="$mfKey"; var __lxMfkid="$mfKid";"""
        val key32 = ByteArray(32) { (it * 7 + 3).toByte() }
        val innerBytes = innerJs.toByteArray(Charsets.UTF_8)
        val fullXor = key32 + ByteArray(innerBytes.size) { i -> (innerBytes[i].toInt() xor key32[i % 32].toInt()).toByte() }
        val hexLiteral = fullXor.joinToString("") { "%02x".format(it) }
        val lwInitial = """{"fingerprint":{"id":"fp1","name":"chapter-viewer-images"},"serverMemo":{"htmlHash":"abc"}}"""
            .replace("\"", "&quot;")
        val chapterHtml = """
            <html><body>
              <div wire:initial-data="$lwInitial"></div>
              <script>var csrf_token='csrf-abc';</script>
              <script>var _pTest = ["$hexLiteral"];</script>
            </body></html>
        """.trimIndent()
        val lwResp = org.json.JSONObject(mapOf(
            "effects" to mapOf(
                "dispatches" to listOf(
                    mapOf(
                        "event" to "lx:srcs",
                        "data" to mapOf(
                            "data" to xorEncodeB64("""{"u":["https://s3.lxmanga.test/p1.webp","https://s3.lxmanga.test/decoy.webp","https://s3.lxmanga.test/p2.jpg"],"f":[0,1,0]}"""),
                            "flags" to listOf(0, 1, 0),
                        ),
                    ),
                ),
            ),
        )).toString()

        var verified = false
        var sawCdnTokenHeader: String? = null
        val mockHandler = okhttp3.Interceptor { chain ->
            val req = chain.request()
            val path = req.url.encodedPath
            val (code, mime, body) = when {
                req.url.host == "s3.lxmanga.test" -> {
                    sawCdnTokenHeader = req.header("Token")
                    Triple(200, "image/webp", "img-bytes")
                }
                path.endsWith("/chapter-1") -> Triple(200, "text/html; charset=utf-8", chapterHtml)
                path == "/get_token" -> if (!verified) {
                    Triple(403, "application/json", """{"require_verification":true,"error_code":"TOKEN_NOT_FOUND"}""")
                } else {
                    Triple(200, "application/json", org.json.JSONObject(mapOf("e" to xorEncodeB64("""{"at":"tok-live-777"}"""))).toString())
                }
                path == "/livewire/message/chapter-viewer-images" -> Triple(200, "application/json", lwResp)
                else -> Triple(404, "text/plain", "not found")
            }
            okhttp3.Response.Builder()
                .request(req)
                .protocol(okhttp3.Protocol.HTTP_1_1)
                .code(code)
                .message("HTTP $code")
                .body(body.toResponseBody(mime.toMediaType()))
                .build()
        }
        val client = OkHttpClient.Builder().addInterceptor(mockHandler).build()

        val testCtx = DesktopMangaLoaderContext(client)
        val lx = requireNotNull(testCtx.parsers.findSource("LXMANGA"))
        val parser = testCtx.newParserInstance(lx)
        val chapter = MangaChapter(1L, "Ch 1", 1f, 0, "/truyen/demo/chapter-1", null, 0L, null, lx)

        val blocked = assertFailsWith<ProtectedSourceException> {
            runBlocking { parser.getPages(chapter) }
        }
        assertEquals("https://lxmanga.top/truyen/demo/chapter-1", blocked.url)

        verified = true
        val pages = runBlocking { parser.getPages(chapter) }
        assertEquals(listOf("https://s3.lxmanga.test/p1.webp", "https://s3.lxmanga.test/p2.jpg"), pages.map { it.url })

        val cdnReq = okhttp3.Request.Builder().url("https://s3.lxmanga.test/p1.webp").build()
        val interceptedClient = OkHttpClient.Builder().addInterceptor(parser).addInterceptor(mockHandler).build()
        interceptedClient.newCall(cdnReq).execute().close()
        assertEquals("tok-live-777", sawCdnTokenHeader)
    }

    @Test fun extractsInstantChapterCountsFromJsonAndHtmlWithoutTimestampNoise() {
        fun stubManga(id: Long, url: String, publicUrl: String) = Manga(
            id = id,
            title = "Demo $id",
            altTitles = emptySet(),
            url = url,
            publicUrl = publicUrl,
            rating = RATING_UNKNOWN,
            contentRating = null,
            coverUrl = null,
            tags = emptySet(),
            state = null,
            authors = emptySet(),
            source = source,
        )

        val cuu = stubManga(9001L, "/api/v2/mangas/5119", "https://cuutruyen.net/mangas/5119")
        val th18 = stubManga(12527L, "em-gai-ban-hang-sextoy", "https://th18.app/vi/em-gai-ban-hang-sextoy.html")
        val ball = stubManga(9002L, "for-the-goddesses-68fd9494bb55ba1b3134a95a", "https://mangaball.net/title-detail/68fd9494bb55ba1b3134a95a")
        val gttv = stubManga(9003L, "comic99:ba-chi-chu-nha", "https://goctruyentranhvui41.com/truyen/ba-chi-chu-nha")

        val jsonBody = """
            {
              "cuu": {"id": 5119, "newest_chapter_number": "6"},
              "th18": {"id": 12527, "slug": "em-gai-ban-hang-sextoy", "latest_chapter_title": "Chapter 75", "latest_chapter_slug": "chapter-75"},
              "ball": {"_id": "68fd9494bb55ba1b3134a95a", "slug": "for-the-goddesses", "stats": {"chapters": 81}, "recent_chapters": [{"number": 57.0, "lang": "vi"}]},
              "gttv": {"id": "comic99", "nameEn": "ba-chi-chu-nha", "chapterLatest": ["Chương 42"]}
            }
        """.trimIndent()

        val jsonCounts = ListResponseChapterExtractor.extractCounts(
            listOf(cuu, th18, ball, gttv),
            listOf(CapturedListResponse("https://api.example/list", "application/json", jsonBody)),
        )
        assertEquals(6, jsonCounts[cuu.id])
        assertEquals(75, jsonCounts[th18.id])
        assertEquals(57, jsonCounts[ball.id])
        assertEquals(42, jsonCounts[gttv.id])

        val ntHe = stubManga(9004L, "/truyen-tranh/ac-nu-1", "https://nettruyen17s.com/truyen-tranh/ac-nu-1")
        val kuro = stubManga(9005L, "/truyen/lamy-chan", "https://vi-hentai.pro/truyen/lamy-chan")
        val htmlBody = """
            <html><body>
              <div class="item">
                <div class="image"><a href="/truyen-tranh/ac-nu-1">Cover</a></div>
                <ul><li class="chapter clearfix"><a href="/manga/ac-nu/chapter-75" title="Chapter 75">Chapter 75</a><i class="time">17 phút trước</i></li></ul>
              </div>
              <div class="manga-vertical">
                <div class="relative">
                  <a href="/truyen/lamy-chan"><div class="cover"></div></a>
                  <div class="latest-chapter"><a href="/truyen/lamy-chan/oneshot"> Oneshot </a></div>
                </div>
                <div class="p-2"><a href="/truyen/lamy-chan" class="text-ellipsis">Lamy-chan</a></div>
              </div>
            </body></html>
        """.trimIndent()
        val htmlCounts = ListResponseChapterExtractor.extractCounts(
            listOf(ntHe, kuro),
            listOf(CapturedListResponse("https://nettruyen17s.com/list", "text/html", htmlBody)),
        )
        assertEquals(75, htmlCounts[ntHe.id])
        assertEquals(1, htmlCounts[kuro.id])
    }

    @Test fun normalizesMangaBallHostChapterLimitAndHeaders() {
        val listing = normalizeMangaBallUrl(
            "MANGABALL_KO",
            "https://mangaball.com/api/v1/title/chapter-listing?title_id=685154e2702284f834178418&page=1&limit=500&group_by=flat&sort_order=desc&language=ko%2Ckr".toHttpUrl(),
        )
        assertEquals("mangaball.net", listing.host)
        assertEquals("200", listing.queryParameter("limit"))
        assertEquals("685154e2702284f834178418", listing.queryParameter("title_id"))
        assertEquals("1", listing.queryParameter("page"))
        assertEquals("flat", listing.queryParameter("group_by"))
        assertEquals("desc", listing.queryParameter("sort_order"))
        assertEquals("ko,kr", listing.queryParameter("language"))

        for (smallLimit in listOf("50", "200")) {
            val url = "https://mangaball.net/api/v1/title/chapter-listing?title_id=abc&page=1&limit=$smallLimit".toHttpUrl()
            assertEquals(url, normalizeMangaBallUrl("MANGABALL_VI", url))
        }

        val detail = normalizeMangaBallUrl("MANGABALL_KO", "https://mangaball.com/api/v1/title/detail/685154e2702284f834178418".toHttpUrl())
        assertEquals("mangaball.net", detail.host)
        assertNull(detail.queryParameter("limit"))

        val unrelated = "https://api.mangadex.org/api/v1/title/chapter-listing?limit=500".toHttpUrl()
        assertEquals(unrelated, normalizeMangaBallUrl("MANGADEX", unrelated))

        assertEquals("https://mangaball.net/", normalizeMangaBallHeaderUrl("https://mangaball.com/"))
        assertEquals("https://mangaball.net", normalizeMangaBallHeaderUrl("https://mangaball.com"))
        assertEquals("https://example.com/", normalizeMangaBallHeaderUrl("https://example.com/"))
    }
}
