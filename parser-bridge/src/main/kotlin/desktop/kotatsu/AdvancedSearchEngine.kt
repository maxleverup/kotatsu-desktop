// parser-bridge/src/main/kotlin/desktop/kotatsu/AdvancedSearchEngine.kt
// Kotlin / multilingual genre mapping & tolerant advanced filter adapter / JVM 17 / Windows
package desktop.kotatsu

import java.text.Normalizer
import java.util.Locale
import org.koitharu.kotatsu.parsers.MangaParser
import org.koitharu.kotatsu.parsers.model.ContentRating
import org.koitharu.kotatsu.parsers.model.ContentType
import org.koitharu.kotatsu.parsers.model.Demographic
import org.koitharu.kotatsu.parsers.model.Manga
import org.koitharu.kotatsu.parsers.model.MangaListFilter
import org.koitharu.kotatsu.parsers.model.MangaListFilterOptions
import org.koitharu.kotatsu.parsers.model.MangaState
import org.koitharu.kotatsu.parsers.model.MangaTag
import org.koitharu.kotatsu.parsers.model.ParserMangaSource
import org.koitharu.kotatsu.parsers.model.SortOrder

internal object AdvancedSearchEngine {

    val STANDARD_GENRES: List<String> = listOf(
        "Action", "Adventure", "Comedy", "Drama", "Fantasy", "Romance",
        "Isekai", "Reincarnation", "Martial arts", "Slice of life", "School life",
        "Mystery", "Horror", "Psychological", "Supernatural", "Sci-fi",
        "Sports", "Historical", "Thriller", "Harem", "Ecchi", "Mecha",
        "Tragedy", "Shounen", "Shoujo", "Seinen", "Josei", "Webtoon",
        "One-shot", "Villainess",
    )

    private val RAW_SYNONYMS: Map<String, Set<String>> = mapOf(
        "action" to setOf("action", "hành động", "hanh dong", "アクション", "액션", "动作", "热血", "accion", "acción", "acao", "ação", "боевик", "экшен"),
        "adventure" to setOf("adventure", "phiêu lưu", "phieu luu", "mạo hiểm", "アドベンチャー", "冒険", "모험", "冒险", "aventura", "aventure", "приключения"),
        "comedy" to setOf("comedy", "hài hước", "hai huoc", "hài", "コメディ", "ギャグ", "코미디", "개그", "搞笑", "喜剧", "comedia", "comédie", "комедия"),
        "drama" to setOf("drama", "chính kịch", "tâm lý", "bi kịch", "ドラマ", "드라마", "剧情", "драма", "drame"),
        "fantasy" to setOf("fantasy", "huyền huyễn", "giả tưởng", "kỳ ảo", "ファンタジー", "판타지", "奇幻", "玄幻", "fantasia", "fantaisie", "фэнтези"),
        "romance" to setOf("romance", "ngôn tình", "ngon tinh", "lãng mạn", "tình cảm", "恋愛", "ロマンス", "로맨스", "순정", "恋爱", "言情", "романтика", "amour"),
        "isekai" to setOf("isekai", "xuyên không", "xuyen khong", "chuyển sinh thế giới khác", "異世界", "이세계", "异世界", "穿越", "перерождение в другом мире"),
        "reincarnation" to setOf("reincarnation", "trọng sinh", "trong sinh", "chuyển sinh", "hồi quy", "転生", "환생", "회귀", "重生", "转生", "reencarnacion"),
        "martialarts" to setOf("martial arts", "martialarts", "võ thuật", "vo thuat", "kiếm hiệp", "tiên hiệp", "tu tiên", "武道", "格闘", "무협", "武侠", "格斗", "artes marciales"),
        "sliceoflife" to setOf("slice of life", "sliceoflife", "đời thường", "doi thuong", "日常", "일상", "日常系", "生活", "recuerdos de la vida", "повседневность"),
        "schoollife" to setOf("school life", "schoollife", "học đường", "hoc duong", "学園", "学校", "학원", "校园", "vida escolar", "школа"),
        "mystery" to setOf("mystery", "bí ẩn", "bi an", "trinh thám", "ミステリー", "推理", "미스터리", "추리", "悬疑", "推理", "misterio", "детектив"),
        "horror" to setOf("horror", "kinh dị", "kinh di", "ホラー", "호러", "공포", "恐怖", "惊悚", "ужасы", "horreur"),
        "psychological" to setOf("psychological", "tâm lý", "tam ly", "心理", "심리", "心理战", "psicologico", "психология"),
        "supernatural" to setOf("supernatural", "siêu nhiên", "sieu nhien", "siêu năng lực", "超常", "超能力", "초능력", "이능", "超自然", "灵异", "sobrenatural", "сверхъестественное"),
        "scifi" to setOf("sci-fi", "scifi", "khoa học viễn tưởng", "viễn tưởng", "sf", "공상과학", "에스에프", "科幻", "ciencia ficcion", "фантастика"),
        "sports" to setOf("sports", "thể thao", "the thao", "スポーツ", "스포츠", "体育", "竞技", "deportes", "спорт"),
        "historical" to setOf("historical", "lịch sử", "lich su", "cổ đại", "co dai", "歴史", "時代", "역사", "시대극", "历史", "古风", "historia", "история"),
        "thriller" to setOf("thriller", "giật gân", "hồi hộp", "スリラー", "サスペンス", "스릴러", "惊悚", "suspense", "триллер"),
        "harem" to setOf("harem", "hậu cung", "hau cung", "ハーレム", "하렘", "后宫", "гарем"),
        "ecchi" to setOf("ecchi", "エッチ", "에치", "성인", "肉番", "卖肉"),
        "mecha" to setOf("mecha", "cơ giáp", "robot", "メカ", "ロボット", "메카", "机甲", "меха"),
        "tragedy" to setOf("tragedy", "bi kịch", "bi kich", "ngược", "悲劇", "비극", "悲剧", "tragedia", "трагедия"),
        "shounen" to setOf("shounen", "shonen", "thiếu niên", "少年", "소년", "热血"),
        "shoujo" to setOf("shoujo", "shojo", "thiếu nữ", "少女", "소녀"),
        "seinen" to setOf("seinen", "thanh niên", "青年", "청년"),
        "josei" to setOf("josei", "phụ nữ", "女性", "여성"),
        "webtoon" to setOf("webtoon", "truyện màu", "truyen mau", "full color", "ウェブトゥーン", "웹툰", "条漫", "彩漫"),
        "oneshot" to setOf("one-shot", "oneshot", "truyện ngắn", "読切", "読み切り", "단편", "短篇"),
        "villainess" to setOf("villainess", "nữ phụ phản diện", "phản diện", "悪役令嬢", "악녀", "악역영애", "恶役千金"),
    )

    private val NORM_TO_CANONICAL: Map<String, String> = buildMap {
        for ((canon, variants) in RAW_SYNONYMS) {
            put(canon, canon)
            for (v in variants) {
                val n = normalize(v)
                if (n.isNotEmpty()) put(n, canon)
            }
        }
    }

    internal fun normalize(raw: String): String {
        val decomposed = Normalizer.normalize(raw.lowercase(Locale.ROOT), Normalizer.Form.NFKD)
            .replace(Regex("\\p{M}+"), "")
            .replace('đ', 'd')
        val out = StringBuilder(decomposed.length)
        for (ch in decomposed) {
            if (Character.isLetterOrDigit(ch)) out.append(ch)
        }
        return out.toString()
    }

    internal fun canonicalGenre(raw: String): String {
        val norm = normalize(raw)
        if (norm.isEmpty()) return ""
        return NORM_TO_CANONICAL[norm] ?: norm
    }

    private fun dice(a: String, b: String): Double {
        if (a == b) return 1.0
        if (a.length < 2 || b.length < 2) return 0.0
        val counts = HashMap<String, Int>(a.length)
        for (i in 0 until a.length - 1) {
            val bg = a.substring(i, i + 2)
            counts[bg] = (counts[bg] ?: 0) + 1
        }
        var overlap = 0
        for (i in 0 until b.length - 1) {
            val bg = b.substring(i, i + 2)
            val left = counts[bg] ?: 0
            if (left > 0) {
                overlap++
                counts[bg] = left - 1
            }
        }
        return (2.0 * overlap) / ((a.length - 1) + (b.length - 1))
    }

    fun matchGenresToTags(availableTags: Collection<MangaTag>, wanted: Collection<String>): List<MangaTag> {
        if (availableTags.isEmpty() || wanted.isEmpty()) return emptyList()
        val matched = LinkedHashMap<String, MangaTag>()
        for (raw in wanted) {
            val wantedKey = raw.trim()
            if (wantedKey.isEmpty()) continue
            val wantedNorm = normalize(wantedKey)
            val wantedCanon = canonicalGenre(wantedKey)
            var bestTag: MangaTag? = null
            var bestScore = 0.0
            for (tag in availableTags) {
                if (tag.key.equals(wantedKey, ignoreCase = true) || tag.title.equals(wantedKey, ignoreCase = true)) {
                    bestTag = tag
                    bestScore = 2.0
                    break
                }
                val tNorm = normalize(tag.title)
                val kNorm = normalize(tag.key)
                if (tNorm == wantedNorm || kNorm == wantedNorm) {
                    if (bestScore < 1.8) { bestTag = tag; bestScore = 1.8 }
                    continue
                }
                val tCanon = canonicalGenre(tag.title)
                val kCanon = canonicalGenre(tag.key)
                if (wantedCanon.isNotEmpty() && (tCanon == wantedCanon || kCanon == wantedCanon)) {
                    if (bestScore < 1.5) { bestTag = tag; bestScore = 1.5 }
                    continue
                }
                val sim = maxOf(dice(wantedNorm, tNorm), dice(wantedNorm, kNorm))
                if (sim >= 0.62 && sim > bestScore) {
                    bestTag = tag
                    bestScore = sim
                }
            }
            if (bestTag != null) matched.putIfAbsent(bestTag.key, bestTag)
        }
        return matched.values.toList()
    }

    fun resolveTolerantSortOrder(wanted: String?, available: Set<SortOrder>): SortOrder {
        if (available.isEmpty()) return SortOrder.UPDATED
        val exact = wanted?.let { name -> available.find { it.name == name } }
        if (exact != null) return exact
        val candidates: List<SortOrder> = when (wanted) {
            "POPULARITY", "POPULARITY_MONTH", "POPULARITY_WEEK", "POPULARITY_TODAY" -> listOf(
                SortOrder.POPULARITY, SortOrder.POPULARITY_MONTH, SortOrder.POPULARITY_WEEK,
                SortOrder.POPULARITY_TODAY, SortOrder.RATING, SortOrder.UPDATED,
            )
            "POPULARITY_ASC" -> listOf(SortOrder.POPULARITY_ASC, SortOrder.POPULARITY, SortOrder.UPDATED)
            "NEWEST", "ADDED" -> listOf(SortOrder.NEWEST, SortOrder.ADDED, SortOrder.UPDATED)
            "NEWEST_ASC", "UPDATED_ASC" -> listOf(SortOrder.UPDATED_ASC, SortOrder.NEWEST_ASC, SortOrder.UPDATED)
            "UPDATED" -> listOf(SortOrder.UPDATED, SortOrder.NEWEST, SortOrder.POPULARITY)
            "RATING" -> listOf(SortOrder.RATING, SortOrder.POPULARITY, SortOrder.UPDATED)
            "CHAPTERS" -> listOf(SortOrder.CHAPTERS, SortOrder.POPULARITY, SortOrder.UPDATED)
            "ALPHABETICAL", "ALPHABETICAL_ASC" -> listOf(SortOrder.ALPHABETICAL, SortOrder.UPDATED)
            "ALPHABETICAL_DESC" -> listOf(SortOrder.ALPHABETICAL_DESC, SortOrder.ALPHABETICAL, SortOrder.UPDATED)
            else -> emptyList()
        }
        return candidates.firstOrNull { it in available } ?: available.first()
    }

    data class TolerantPlan(
        val filter: MangaListFilter,
        val nativeMinChapters: Int?,
        val postIncludeGenres: Set<String>,
        val postExcludeGenres: Set<String>,
        val postStates: Set<MangaState>,
        val postRatings: Set<ContentRating>,
        val postTypes: Set<ContentType>,
        val postAuthor: String?,
        val postQuery: String?,
        val postMinChapters: Int?,
    )

    fun buildTolerantPlan(
        source: ParserMangaSource,
        parser: MangaParser,
        options: MangaListFilterOptions?,
        query: String?,
        genres: Set<String>,
        genresExclude: Set<String>,
        tagKeys: Set<String>,
        tagExcludeKeys: Set<String>,
        tagTitles: Map<String, String>,
        states: Set<MangaState>,
        ratings: Set<ContentRating>,
        types: Set<ContentType>,
        demographics: Set<Demographic>,
        author: String?,
        year: Int?,
        yearFrom: Int?,
        yearTo: Int?,
        originalLocale: String?,
        minChapters: Int?,
    ): TolerantPlan {
        val caps = parser.filterCapabilities
        val catalog = options?.availableTags.orEmpty()
        val nativeQuery = query?.takeIf { caps.isSearchSupported }
        val postQuery = if (query != null && !caps.isSearchSupported) query else null
        val allowWithQuery = nativeQuery == null || caps.isSearchWithFiltersSupported

        val requestedInclude = LinkedHashSet<String>().apply {
            addAll(genres)
            for (k in tagKeys) {
                add(tagTitles[k] ?: k)
            }
        }
        val requestedExclude = LinkedHashSet<String>().apply {
            addAll(genresExclude)
            for (k in tagExcludeKeys) {
                add(tagTitles[k] ?: k)
            }
        }

        val matchedIncludes = matchGenresToTags(catalog, requestedInclude)
        val matchedExcludes = matchGenresToTags(catalog, requestedExclude)

        val nativeInclude = if (!allowWithQuery || matchedIncludes.isEmpty()) emptySet()
        else if (caps.isMultipleTagsSupported) matchedIncludes.toSet() else setOf(matchedIncludes.first())

        val nativeExclude = if (!allowWithQuery || !caps.isTagsExclusionSupported) emptySet()
        else matchedExcludes.filterNot { it in nativeInclude }.toSet()

        val availStates = options?.availableStates.orEmpty()
        val nativeStates = if (!allowWithQuery || availStates.isEmpty()) emptySet() else states.intersect(availStates)
        val postStates = states - nativeStates

        val availRatings = options?.availableContentRating.orEmpty()
        val nativeRatings = if (!allowWithQuery || availRatings.isEmpty()) emptySet() else ratings.intersect(availRatings)
        val postRatings = ratings - nativeRatings

        val availTypes = options?.availableContentTypes.orEmpty()
        val nativeTypes = if (!allowWithQuery || availTypes.isEmpty()) emptySet() else types.intersect(availTypes)
        val postTypes = types - nativeTypes

        val availDemo = options?.availableDemographics.orEmpty()
        val nativeDemo = if (!allowWithQuery || availDemo.isEmpty()) emptySet() else demographics.intersect(availDemo)

        val nativeAuthor = if (allowWithQuery && caps.isAuthorSearchSupported) author else null
        val postAuthor = if (author != null && nativeAuthor == null) author else null

        val nativeYear = if (allowWithQuery && caps.isYearSupported) year else null
        val nativeYearFrom = if (allowWithQuery && caps.isYearRangeSupported) yearFrom else null
        val nativeYearTo = if (allowWithQuery && caps.isYearRangeSupported) yearTo else null
        val nativeLocale = if (allowWithQuery && caps.isOriginalLocaleSupported && originalLocale != null) {
            options?.availableLocales?.find { it.toLanguageTag().equals(originalLocale, ignoreCase = true) }
        } else null

        val supportsNativeMin = caps.isMinChaptersSupported || supportsNativeMinChapters(source.name)
        val nativeMinChapters = if (minChapters != null && nativeQuery == null && supportsNativeMin && minChapters in nativeChapterPresets) {
            minChapters
        } else null
        val postMinChapters = if (minChapters != null && nativeMinChapters == null) minChapters else null

        val nativeIncludedCanon = nativeInclude.flatMapTo(HashSet()) { listOf(canonicalGenre(it.title), canonicalGenre(it.key)) }
        val postIncludeGenres = requestedInclude.map(::canonicalGenre)
            .filter { it.isNotEmpty() && it !in nativeIncludedCanon }
            .toSet()
        val postExcludeGenres = requestedExclude.map(::canonicalGenre)
            .filter { it.isNotEmpty() }
            .toSet()

        val filter = MangaListFilter(
            query = nativeQuery,
            tags = nativeInclude,
            tagsExclude = nativeExclude,
            states = nativeStates,
            contentRating = nativeRatings,
            types = nativeTypes,
            demographics = nativeDemo,
            author = nativeAuthor,
            year = nativeYear ?: 0,
            yearFrom = nativeYearFrom ?: 0,
            yearTo = nativeYearTo ?: 0,
            originalLocale = nativeLocale,
            minChapters = nativeMinChapters ?: 0,
        )

        return TolerantPlan(
            filter = filter,
            nativeMinChapters = nativeMinChapters,
            postIncludeGenres = postIncludeGenres,
            postExcludeGenres = postExcludeGenres,
            postStates = postStates,
            postRatings = postRatings,
            postTypes = postTypes,
            postAuthor = postAuthor,
            postQuery = postQuery,
            postMinChapters = postMinChapters,
        )
    }

    fun postFilterManga(
        items: List<Manga>,
        source: ParserMangaSource,
        plan: TolerantPlan,
        knownChapterCount: (Long) -> Int? = { null },
    ): List<Manga> {
        if (items.isEmpty()) return items
        val needFilter = plan.postQuery != null ||
            plan.postIncludeGenres.isNotEmpty() ||
            plan.postExcludeGenres.isNotEmpty() ||
            plan.postStates.isNotEmpty() ||
            plan.postRatings.isNotEmpty() ||
            plan.postTypes.isNotEmpty() ||
            plan.postAuthor != null ||
            plan.postMinChapters != null
        if (!needFilter) return items

        val queryTokens = plan.postQuery?.trim()?.lowercase(Locale.ROOT)?.split(Regex("\\s+"))?.filter { it.isNotEmpty() }.orEmpty()
        val authorNorm = plan.postAuthor?.let(::normalize)?.takeIf { it.isNotEmpty() }

        return items.filter { manga ->
            if (queryTokens.isNotEmpty()) {
                val hay = buildString {
                    append(manga.title.lowercase(Locale.ROOT))
                    for (alt in manga.altTitles) {
                        append(' ')
                        append(alt.lowercase(Locale.ROOT))
                    }
                }
                if (!queryTokens.all { tok -> tok in hay }) return@filter false
            }

            if (plan.postTypes.isNotEmpty() && source.contentType != ContentType.OTHER) {
                val itemTagCanons = manga.tags.mapTo(HashSet()) { normalize(it.title) }
                val matchesSourceType = source.contentType in plan.postTypes
                val matchesTypeTag = plan.postTypes.any { normalize(it.name) in itemTagCanons }
                if (!matchesSourceType && !matchesTypeTag) return@filter false
            }

            if (plan.postStates.isNotEmpty() && manga.state != null && manga.state !in plan.postStates) {
                return@filter false
            }

            if (plan.postRatings.isNotEmpty() && manga.contentRating != null && manga.contentRating !in plan.postRatings) {
                return@filter false
            }

            if (authorNorm != null && manga.authors.isNotEmpty()) {
                if (manga.authors.none { authorNorm in normalize(it) }) return@filter false
            }

            val itemCanons = if (manga.tags.isNotEmpty()) {
                HashSet<String>(manga.tags.size * 2).apply {
                    for (t in manga.tags) {
                        val ct = canonicalGenre(t.title)
                        val ck = canonicalGenre(t.key)
                        if (ct.isNotEmpty()) add(ct)
                        if (ck.isNotEmpty()) add(ck)
                    }
                }
            } else emptySet()

            if (plan.postExcludeGenres.isNotEmpty() && itemCanons.isNotEmpty()) {
                if (plan.postExcludeGenres.any { it in itemCanons }) return@filter false
            }

            if (plan.postIncludeGenres.isNotEmpty() && itemCanons.isNotEmpty()) {
                if (!plan.postIncludeGenres.all { it in itemCanons }) return@filter false
            }

            if (plan.postMinChapters != null) {
                val known = manga.chapters?.size ?: knownChapterCount(manga.id)
                if (known != null && known < plan.postMinChapters) return@filter false
            }

            true
        }
    }
}
