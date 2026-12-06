// parser-bridge/src/main/kotlin/desktop/kotatsu/DiscoverEngine.kt
// Kotlin / Android-1:1 Discover & Ranking Engine / JVM 17 / Windows
package desktop.kotatsu

import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.util.Locale
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.ln
import kotlin.math.pow
import kotlin.math.sqrt
import kotlin.random.Random
import kotlinx.coroutines.runBlocking
import org.koitharu.kotatsu.parsers.MangaParser
import org.koitharu.kotatsu.parsers.model.ContentRating
import org.koitharu.kotatsu.parsers.model.ContentType
import org.koitharu.kotatsu.parsers.model.Manga
import org.koitharu.kotatsu.parsers.model.MangaListFilter
import org.koitharu.kotatsu.parsers.model.MangaListFilterOptions
import org.koitharu.kotatsu.parsers.model.MangaTag
import org.koitharu.kotatsu.parsers.model.ParserMangaSource
import org.koitharu.kotatsu.parsers.model.RATING_UNKNOWN
import org.koitharu.kotatsu.parsers.model.SortOrder
import org.koitharu.kotatsu.parsers.util.almostEquals

internal enum class DiscoverWindow(val wireName: String) {
    DAY("day"),
    WEEK("week"),
    MONTH("month");

    companion object {
        fun parse(raw: String?): DiscoverWindow = when (raw?.trim()?.lowercase(Locale.ROOT)) {
            "week" -> WEEK
            "month" -> MONTH
            else -> DAY
        }
    }
}

internal data class DiscoverFilter(val type: ContentType? = null, val genre: String? = null)

internal data class ReaderCategory(val tags: List<String>) {
    val title: String get() = tags.joinToString(" \u00b7 ") { DiscoverRanking.genreTitle(it) }
    val key: String get() = tags.joinToString("+")
}

internal data class WeightedOrder(val order: SortOrder, val weight: Double)
internal class RankedList(val manga: List<Manga>, val weight: Double)
internal class LibraryEntry(val tags: Collection<String>, val weight: Double)
internal class LibrarySummary(val taste: Map<String, Double>, val categories: List<ReaderCategory>)
internal class SeedCandidate<T>(val item: T, val tags: Set<String>, val weight: Double)

internal data class LibraryInputRow(
    val source: String,
    val id: String,
    val url: String,
    val publicUrl: String = "",
    val coverUrl: String? = null,
    val title: String,
    val altTitles: List<String> = emptyList(),
    val tags: List<String> = emptyList(),
    val percent: Float? = null,
    val chapters: Int? = null,
    val updatedAt: Long = 0L,
    val isFavourite: Boolean = false,
)

internal data class DismissedInputRow(
    val source: String,
    val mangaId: String,
    val title: String,
    val tags: List<String> = emptyList(),
)

internal data class ReaderProfileData(
    val taste: Map<String, Double>,
    val categories: List<ReaderCategory>,
    val knownTitles: Set<String>,
    val knownEntries: Set<Pair<String, String>>,
    val likeSeeds: List<LibraryInputRow>,
)

internal data class DiscoverShelfRow(
    val id: String,
    val kind: String,
    val title: String,
    val subtitle: String? = null,
    val items: List<Manga>,
)

internal data class DiscoverForYouResult(
    val genres: List<String>,
    val rows: List<DiscoverShelfRow>,
    val more: List<Manga>,
)

internal data class DiscoverRankedEntry(val rank: Int, val manga: Manga)
internal data class DiscoverTopResult(
    val genres: List<String>,
    val window: DiscoverWindow,
    val items: List<DiscoverRankedEntry>,
)

internal object DiscoverRanking {
    private const val RANK_DAMPING = 30.0
    private const val TASTE_WEIGHT = 0.7
    private const val TASTE_FLOOR = 1.0
    private const val CHART_WEIGHT = 0.5
    private const val DISMISSAL_STRENGTH = 0.5
    private const val DISMISSAL_SOFTNESS = 5.0
    private const val ROTATE_FIXED_DIVISOR = 3
    private const val ROTATE_POOL = 4

    private val NOISE_TAGS = setOf(
        "adaptation", "web comic", "webcomic", "webtoon", "webtoons", "long strip", "full color", "full colour",
        "official colored", "manga", "manhwa", "manhua", "comic", "comics", "oneshot", "one shot", "4 koma", "4-koma",
        "doujinshi", "anthology", "award winning", "ongoing", "completed", "shounen", "shonen", "shoujo", "shojo",
        "seinen", "josei", "sexual violence", "gore", "based on a web novel", "based on a novel", "web novel",
        "colored", "coloured",
    )
    private val NOISE_COMPACT = NOISE_TAGS.mapTo(HashSet()) { it.replace(" ", "").replace("-", "") }

    private val TAG_ALIASES = mapOf(
        "school" to "school life",
        "sci fi" to "sci-fi",
        "science fiction" to "sci-fi",
        "scifi" to "sci-fi",
        "martial art" to "martial arts",
        "super power" to "superpower",
        "superpowers" to "superpower",
        "reincarnated" to "reincarnation",
        "rom com" to "romance",
    )

    private const val MIN_CATEGORY_SHARE = 0.05
    private const val MIN_CATEGORY_ENTRIES = 3
    private const val PAIR_SHARE = 0.5

    private const val WEIGHT_READ = 2.0
    private const val WEIGHT_FAVOURITE = 1.0
    private const val WEIGHT_OPENED = 1.0
    private const val WEIGHT_RECENT_FACTOR = 1.5
    private const val READ_PERCENT = 0.5f

    private const val SEED_RECENCY_SPAN = 10.0
    private const val SEED_FINISHED_BONUS = 1.5
    private const val SEED_FAVOURITE_BONUS = 1.3
    private const val SEED_MIN_FINISHED = 0.5f
    private const val ENGAGEMENT_PAGES = 200.0
    private const val ENGAGEMENT_MAX = 3.0
    private const val PAGES_PER_CHAPTER = 25
    private const val FADE_HALF_LIFE_DAYS = 180.0
    private const val FADE_FLOOR = 0.25
    private const val DIVERSITY = 0.5
    private const val DROPPED_MAX_PERCENT = 0.1f
    private val DROPPED_AFTER: Duration = Duration.ofDays(21)

    private val LOWERCASE_WORDS = setOf("of", "and", "the", "in")

    private val ADULT_TAGS = setOf(
        "adult", "adults", "adulte", "adultes", "adulto", "adultos", "hentai", "smut", "ecchi", "mature", "erotica",
        "erotic", "erotique", "erotico", "\u00e9rotique", "er\u00f3tico", "nsfw", "18", "18plus", "adult18", "r18",
        "porn", "porno", "pornographic", "pornhwa", "pornographie", "sexual", "xxx",
    )

    val COMMON_GENRES = listOf(
        "Action", "Adventure", "Comedy", "Drama", "Fantasy", "Romance", "Isekai", "Reincarnation",
        "Martial arts", "Slice of life", "School life", "Mystery", "Horror", "Psychological",
        "Supernatural", "Sci-fi", "Sports", "Historical", "Thriller", "Villainess",
    )

    fun orderFor(window: DiscoverWindow, available: Set<SortOrder>): WeightedOrder? {
        val preferences = when (window) {
            DiscoverWindow.DAY -> listOf(
                WeightedOrder(SortOrder.POPULARITY_TODAY, 1.0),
                WeightedOrder(SortOrder.POPULARITY_HOUR, 0.9),
                WeightedOrder(SortOrder.POPULARITY_WEEK, 0.6),
                WeightedOrder(SortOrder.POPULARITY_MONTH, 0.4),
                WeightedOrder(SortOrder.POPULARITY, 0.25),
            )
            DiscoverWindow.WEEK -> listOf(
                WeightedOrder(SortOrder.POPULARITY_WEEK, 1.0),
                WeightedOrder(SortOrder.POPULARITY_TODAY, 0.8),
                WeightedOrder(SortOrder.POPULARITY_MONTH, 0.8),
                WeightedOrder(SortOrder.POPULARITY_YEAR, 0.4),
                WeightedOrder(SortOrder.POPULARITY, 0.3),
            )
            DiscoverWindow.MONTH -> listOf(
                WeightedOrder(SortOrder.POPULARITY_MONTH, 1.0),
                WeightedOrder(SortOrder.POPULARITY_WEEK, 0.8),
                WeightedOrder(SortOrder.POPULARITY_YEAR, 0.6),
                WeightedOrder(SortOrder.POPULARITY, 0.35),
            )
        }
        return preferences.firstOrNull { it.order in available }
    }

    fun newestOrder(available: Set<SortOrder>): SortOrder? =
        listOf(SortOrder.NEWEST, SortOrder.ADDED, SortOrder.UPDATED).firstOrNull { it in available }

    fun titleKey(title: String): String {
        val key = CharArray(title.length)
        var size = 0
        for (char in title) {
            when {
                char in 'a'..'z' || char in '0'..'9' -> key[size++] = char
                char in 'A'..'Z' -> key[size++] = char + ('a' - 'A')
                char.code < 128 -> Unit
                else -> return title.lowercase().filter { it.isLetterOrDigit() }
            }
        }
        return String(key, 0, size)
    }

    fun isDropped(percent: Float?, updatedAtMs: Long, now: Instant): Boolean {
        if (percent == null || updatedAtMs <= 0L) return false
        return percent in 0f..DROPPED_MAX_PERCENT && Duration.between(Instant.ofEpochMilli(updatedAtMs), now) > DROPPED_AFTER
    }

    fun pagesRead(percent: Float?, chapters: Int?): Int {
        if (percent == null || chapters == null || chapters <= 0) return 0
        return (percent.coerceIn(0f, 1f) * chapters * PAGES_PER_CHAPTER).toInt()
    }

    fun engagement(pages: Int): Double =
        (1.0 + ln(1.0 + pages.coerceAtLeast(0) / ENGAGEMENT_PAGES) / ln(2.0)).coerceAtMost(ENGAGEMENT_MAX)

    fun fade(age: Duration): Double =
        0.5.pow(age.toHours().coerceAtLeast(0) / 24.0 / FADE_HALF_LIFE_DAYS).coerceAtLeast(FADE_FLOOR)

    fun seedWeight(recency: Int, percent: Float, isFavourite: Boolean, pages: Int = 0): Double {
        var weight = 1.0 / (1.0 + recency / SEED_RECENCY_SPAN)
        if (percent >= SEED_MIN_FINISHED) weight *= SEED_FINISHED_BONUS
        if (isFavourite) weight *= SEED_FAVOURITE_BONUS
        return weight * engagement(pages)
    }

    fun <T> pickSeeds(candidates: List<SeedCandidate<T>>, limit: Int): List<T> {
        val pool = candidates.toMutableList()
        val picked = ArrayList<SeedCandidate<T>>(minOf(limit, pool.size))
        while (pool.isNotEmpty() && picked.size < limit) {
            var bestIndex = 0
            var bestScore = Double.NEGATIVE_INFINITY
            pool.forEachIndexed { index, candidate ->
                val overlap = picked.maxOfOrNull { a ->
                    val b = candidate.tags
                    if (a.tags.isEmpty() || b.isEmpty()) 0.0
                    else {
                        val shared = a.tags.count { it in b }
                        shared.toDouble() / (a.tags.size + b.size - shared)
                    }
                } ?: 0.0
                val score = candidate.weight * (1.0 - DIVERSITY * overlap)
                if (score > bestScore) {
                    bestScore = score
                    bestIndex = index
                }
            }
            picked += pool.removeAt(bestIndex)
        }
        return picked.map { it.item }
    }

    fun fuse(
        lists: List<RankedList>,
        taste: Map<String, Double> = emptyMap(),
        chart: Map<String, Int> = emptyMap(),
    ): List<Manga> {
        class Entry(val manga: Manga, var score: Double)
        val entries = LinkedHashMap<String, Entry>()
        val adult = HashSet<String>()
        for (list in lists.sortedByDescending { it.weight }) {
            list.manga.forEachIndexed { rank, manga ->
                val key = titleKey(manga.title)
                if (isAdult(manga)) adult += key
                val entry = entries.getOrPut(key) { Entry(manga, 0.0) }
                entry.score += list.weight / (RANK_DAMPING + rank)
            }
        }
        entries.keys.removeAll(adult)
        if (taste.isNotEmpty() || chart.isNotEmpty()) {
            entries.forEach { (key, entry) ->
                entry.score *= 1.0 + TASTE_WEIGHT * affinity(entry.manga, taste).coerceIn(-TASTE_FLOOR, 1.0)
                chart[key]?.let { rank -> entry.score *= 1.0 + CHART_WEIGHT * RANK_DAMPING / (RANK_DAMPING + rank) }
            }
        }
        return entries.values.sortedByDescending { it.score }.map { it.manga }
    }

    fun rotate(list: List<Manga>, day: Long, limit: Int): List<Manga> {
        if (list.size <= limit) return list
        val fixed = (limit / ROTATE_FIXED_DIVISOR).coerceAtLeast(1)
        val rest = list.subList(fixed, minOf(list.size, limit * ROTATE_POOL)).shuffled(Random(day))
        return list.take(fixed) + rest.take(limit - fixed)
    }

    fun isKnown(manga: Manga, known: Set<String>): Boolean =
        titleKey(manga.title) in known || manga.altTitles.any { titleKey(it) in known }

    fun fits(work: CommunityChartWork, filter: DiscoverFilter): Boolean {
        if (work.nsfw) return false
        if (filter.type != null && work.contentType?.lowercase(Locale.ROOT) != filter.type.name.lowercase(Locale.ROOT)) {
            return false
        }
        val genre = filter.genre ?: return true
        val wanted = canonicalTag(genre) ?: titleKey(genre)
        return work.genres.any { (canonicalTag(it) ?: titleKey(it)) == wanted }
    }

    fun applyDismissals(taste: Map<String, Double>, dismissed: Collection<List<String>>): Map<String, Double> {
        if (dismissed.isEmpty()) return taste
        val count = dismissed.size
        val shares = HashMap<String, Int>()
        dismissed.forEach { tags ->
            tags.mapNotNullTo(HashSet()) { canonicalTag(it) }.forEach { shares.merge(it, 1, Int::plus) }
        }
        val strength = DISMISSAL_STRENGTH * count / (count + DISMISSAL_SOFTNESS)
        val result = HashMap(taste)
        shares.forEach { (tag, passed) ->
            val liked = taste[tag] ?: 0.0
            val penalty = strength * maxOf(0.0, passed.toDouble() / count - liked)
            result[tag] = liked - penalty
        }
        return result
    }

    fun affinity(manga: Manga, taste: Map<String, Double>): Double =
        echoOf(manga.tags.mapNotNullTo(HashSet()) { canonicalTag(it.title) }, taste)

    private fun echoOf(tags: Set<String>, taste: Map<String, Double>): Double {
        if (tags.isEmpty() || taste.isEmpty()) return 0.0
        return tags.sumOf { taste[it] ?: 0.0 } / sqrt(tags.size.toDouble())
    }

    fun newFinds(
        candidates: List<List<Manga>>,
        taste: Map<String, Double>,
        known: Set<String>,
        limit: Int,
    ): List<Manga> {
        val perSource = (limit / 3).coerceAtLeast(1)
        class Candidate(val manga: Manga, val source: Int, val rank: Int, val affinity: Double)

        val seen = HashSet(known)
        candidates.forEach { list -> list.forEach { if (isAdult(it)) seen += titleKey(it.title) } }
        val all = candidates.flatMapIndexed { source, list ->
            list.mapIndexedNotNull { rank, manga ->
                if (seen.add(titleKey(manga.title)) && !isKnown(manga, known)) {
                    Candidate(manga, source, rank, affinity(manga, taste))
                } else null
            }
        }
        val taken = HashMap<Int, Int>()
        fun MutableList<Manga>.takeFrom(items: List<Candidate>, count: Int) {
            var left = count
            for (item in items) {
                if (left == 0) return
                val used = taken[item.source] ?: 0
                if (used < perSource && item.manga !in this) {
                    add(item.manga)
                    taken[item.source] = used + 1
                    left--
                }
            }
        }
        val (matching, others) = all.partition { it.affinity > 0.0 }
        return buildList {
            takeFrom(matching.sortedByDescending { it.affinity }, limit - limit / 4)
            takeFrom(others.sortedBy { it.rank }, limit - size)
            takeFrom(matching.sortedByDescending { it.affinity }, limit - size)
        }
    }

    fun isNoiseTag(title: String): Boolean = isNoise(plainTag(title))
    private fun isNoise(plain: String): Boolean = plain in NOISE_TAGS || plain.replace(" ", "") in NOISE_COMPACT

    private fun plainTag(title: String): String {
        val cut = title.trim().lowercase(Locale.ROOT).substringBefore('(')
        val out = StringBuilder(cut.length)
        for (char in cut) {
            val c = if (char == '-' || char == '_') ' ' else char
            if (c.isWhitespace()) {
                if (out.isNotEmpty() && out.last() != ' ') out.append(' ')
            } else {
                out.append(c)
            }
        }
        return out.toString().trim()
    }

    fun canonicalTag(title: String): String? {
        val plain = plainTag(title)
        if (isNoise(plain)) return null
        val tag = TAG_ALIASES[plain] ?: plain
        return tag.takeUnless { it.isEmpty() || isAdultTag(it) }
    }

    fun genreTitle(tag: String): String = tag.trim().split(' ').withIndex().joinToString(" ") { (index, word) ->
        if (index > 0 && word in LOWERCASE_WORDS) word else word.replaceFirstChar { it.uppercase() }
    }

    fun findTag(available: Collection<MangaTag>, genre: String, threshold: Float): MangaTag? {
        val canonical = canonicalTag(genre)
        return available.find { canonical != null && canonicalTag(it.title) == canonical }
            ?: available.find { it.title.almostEquals(genre, threshold) }
    }

    fun closestToTaste(manga: List<Manga>, taste: Map<String, Double>, limit: Int): List<Manga> {
        if (taste.isEmpty()) return emptyList()
        return manga.asSequence()
            .map { it to affinity(it, taste) }
            .filter { it.second > 0.0 }
            .sortedByDescending { it.second }
            .map { it.first }
            .take(limit)
            .toList()
    }

    fun interleave(lists: List<List<Manga>>): List<Manga> = buildList {
        val longest = lists.maxOfOrNull { it.size } ?: 0
        for (rank in 0 until longest) {
            lists.forEach { list -> list.getOrNull(rank)?.let(::add) }
        }
    }

    fun recommendedRow(
        stored: List<Manga>,
        rows: List<List<Manga>>,
        others: List<Manga>,
        taste: Map<String, Double>,
        size: Int,
    ): List<Manga> {
        if (stored.size >= size) return stored
        return stored + closestToTaste(rows.flatten() + others, taste, size * 2) + interleave(rows)
    }

    fun entryWeight(isFavourite: Boolean, percent: Float?, isRecent: Boolean, isDropped: Boolean): Double {
        if (isDropped && !isFavourite) return 0.0
        val read = when {
            percent == null -> if (isFavourite) 0.0 else WEIGHT_OPENED
            percent >= READ_PERCENT -> WEIGHT_READ
            else -> WEIGHT_OPENED
        }
        val total = read + if (isFavourite) WEIGHT_FAVOURITE else 0.0
        return if (isRecent) total * WEIGHT_RECENT_FACTOR else total
    }

    private class Tagged(val weight: Double, val tags: Set<String>)

    private fun tagged(library: List<LibraryEntry>): List<Tagged> {
        val spellings = HashMap<String, String?>()
        return library.map { entry ->
            val tags = HashSet<String>(entry.tags.size * 2)
            for (title in entry.tags) {
                val tag = if (title in spellings) spellings[title] else canonicalTag(title).also { spellings[title] = it }
                if (tag != null) tags += tag
            }
            Tagged(entry.weight, tags)
        }
    }

    private fun shares(library: List<Tagged>): Map<String, Double> {
        val total = library.sumOf { it.weight }
        if (total <= 0.0) return emptyMap()
        val weights = HashMap<String, Double>()
        for (entry in library) {
            for (tag in entry.tags) weights.merge(tag, entry.weight, Double::plus)
        }
        return weights.mapValues { it.value / total }
    }

    fun summarize(library: List<LibraryEntry>, limit: Int): LibrarySummary {
        val all = tagged(library)
        val taste = shares(all)
        val entries = all.filter { it.weight > 0.0 }
        val counts = HashMap<String, Int>()
        entries.forEach { entry -> entry.tags.forEach { counts.merge(it, 1, Int::plus) } }
        val ranked = taste.entries
            .filter { (tag, share) -> share >= MIN_CATEGORY_SHARE && (counts[tag] ?: 0) >= MIN_CATEGORY_ENTRIES }
            .sortedByDescending { it.value }
            .map { it.key }
        val covered = HashSet<String>()
        val categories = ArrayList<ReaderCategory>(limit)
        for (tag in ranked) {
            if (categories.size == limit) break
            if (!covered.add(tag)) continue
            var total = 0.0
            val together = HashMap<String, Double>()
            for (entry in entries) {
                if (tag !in entry.tags) continue
                total += entry.weight
                entry.tags.forEach { together.merge(it, entry.weight, Double::plus) }
            }
            val partner = ranked.filter { it !in covered }.maxByOrNull { together[it] ?: 0.0 }
                ?.takeIf { (together[it] ?: 0.0) >= total * PAIR_SHARE }
            if (partner != null) {
                covered += partner
                categories += ReaderCategory(listOf(tag, partner))
            } else {
                categories += ReaderCategory(listOf(tag))
            }
        }
        return LibrarySummary(taste, categories)
    }

    fun isAdult(manga: Manga): Boolean =
        manga.contentRating == ContentRating.ADULT || manga.tags.any { isAdultTag(it.title) }

    fun isAdultTag(tag: String): Boolean =
        titleKey(tag) in ADULT_TAGS || titleKey(tag.substringBefore('(')) in ADULT_TAGS

    fun matchesType(manga: Manga, type: ContentType?, sourceType: ContentType?): Boolean {
        if (type == null || sourceType == type) return true
        val name = type.name.lowercase(Locale.ROOT)
        return manga.tags.any { it.title.trim().lowercase(Locale.ROOT) == name }
    }
}

internal class DiscoverEngine(
    private val context: DesktopMangaLoaderContext,
    private val fetchContext: DesktopMangaLoaderContext,
    private val mirrorSwitcher: DesktopMirrorSwitcher,
    private val communitySimilar: CommunitySimilarClient,
    private val captureListCounts: (String, DesktopMangaLoaderContext, (DesktopMangaLoaderContext) -> List<Manga>) -> List<Manga>,
    private val loadOptions: suspend (ParserMangaSource, MangaParser, DomainSnapshot) -> MangaListFilterOptions,
) {
    private data class CachedSection(val manga: List<Manga>, val savedAt: Long)

    private val sectionCache = ConcurrentHashMap<String, CachedSection>()
    private val inFlight = ConcurrentHashMap<String, CompletableFuture<List<Manga>>>()
    private val optionFutures = ConcurrentHashMap<String, CompletableFuture<MangaListFilterOptions?>>()
    private val communityCooldownUntilMs = AtomicLong(0L)
    private val coordPool = Executors.newFixedThreadPool(COORD_PARALLELISM) { r ->
        Thread(r, "kotatsu-discover-coord").apply { isDaemon = true }
    }
    private val ioPool = Executors.newFixedThreadPool(IO_PARALLELISM) { r ->
        Thread(r, "kotatsu-discover-io").apply { isDaemon = true }
    }

    fun invalidate() {
        sectionCache.clear()
        optionFutures.clear()
        communityCooldownUntilMs.set(0L)
    }

    private fun isNsfwSource(source: ParserMangaSource): Boolean =
        source.contentType.name in setOf("HENTAI", "DOUJINSHI", "ARTIST_CG", "GAME_CG")

    private fun resolveChartSources(requested: List<String>, historyRows: List<LibraryInputRow>): List<ParserMangaSource> {
        val orderedNames = linkedSetOf<String>()
        val historyCounts = HashMap<String, Int>()
        historyRows.forEach { row -> historyCounts.merge(row.source, 1, Int::plus) }
        val enabled = requested.mapNotNull { context.parsers.findSource(it) }
            .filter { !it.isBroken && !isNsfwSource(it) && isCuratedSource(it) }
        val byHistory = enabled.sortedByDescending { historyCounts[it.name] ?: 0 }
        byHistory.forEach { orderedNames += it.name }
        if (orderedNames.isEmpty()) {
            val preferred = preferredCatalogSources.mapNotNull { context.parsers.findSource(it) }
                .filter { !it.isBroken && !isNsfwSource(it) }
            val fallbackVi = context.parsers.sources.filter {
                !it.isBroken && !isNsfwSource(it) && primarySourceLocale(it.locale) == "vi"
            }
            (preferred + fallbackVi).forEach { orderedNames += it.name }
        }
        return orderedNames.mapNotNull { context.parsers.findSource(it) }.take(MAX_SOURCES)
    }

    fun buildProfile(
        libraryRows: List<LibraryInputRow>,
        dismissed: List<DismissedInputRow>,
        now: Instant = Instant.now(),
    ): ReaderProfileData {
        val sortedHistory = libraryRows.filter { it.updatedAt > 0L || !it.isFavourite }
            .sortedByDescending { it.updatedAt }
        val savedOnly = libraryRows.filter { it.isFavourite }
        val savedKeys = savedOnly.mapTo(HashSet()) { "${it.source}:${it.id}" }
        val seenKeys = HashSet<String>(sortedHistory.size * 2)
        val entries = ArrayList<LibraryEntry>(libraryRows.size)
        val seedCandidates = ArrayList<SeedCandidate<LibraryInputRow>>()

        sortedHistory.forEachIndexed { index, row ->
            val key = "${row.source}:${row.id}"
            seenKeys += key
            val pct = row.percent ?: -1f
            val dropped = DiscoverRanking.isDropped(row.percent, row.updatedAt, now)
            val pages = DiscoverRanking.pagesRead(row.percent, row.chapters)
            val age = if (row.updatedAt > 0L) Duration.between(Instant.ofEpochMilli(row.updatedAt), now) else Duration.ofDays(30)
            val w = DiscoverRanking.entryWeight(key in savedKeys, row.percent, index < RECENT_ENTRIES, dropped) *
                DiscoverRanking.engagement(pages) * DiscoverRanking.fade(age)
            entries += LibraryEntry(row.tags, w)
            val src = context.parsers.findSource(row.source)
            if (src != null && !isNsfwSource(src) && !dropped && row.tags.none(DiscoverRanking::isAdultTag)) {
                val canonical = row.tags.mapNotNullTo(HashSet()) { DiscoverRanking.canonicalTag(it) }
                seedCandidates += SeedCandidate(
                    row,
                    canonical,
                    DiscoverRanking.seedWeight(index, pct, key in savedKeys, pages),
                )
            }
        }
        savedOnly.forEach { row ->
            val key = "${row.source}:${row.id}"
            if (seenKeys.add(key)) {
                entries += LibraryEntry(row.tags, DiscoverRanking.entryWeight(true, null, isRecent = false, isDropped = false))
            }
        }

        val knownTitles = HashSet<String>(libraryRows.size * 2)
        val knownEntries = HashSet<Pair<String, String>>(libraryRows.size * 2)
        libraryRows.forEach { row ->
            val k = DiscoverRanking.titleKey(row.title)
            if (k.isNotEmpty()) knownTitles += k
            row.altTitles.forEach { alt ->
                val ak = DiscoverRanking.titleKey(alt)
                if (ak.isNotEmpty()) knownTitles += ak
            }
            knownEntries += row.source to row.url
        }

        val summary = DiscoverRanking.summarize(entries, MAX_CATEGORIES)
        val adjustedTaste = DiscoverRanking.applyDismissals(summary.taste, dismissed.map { it.tags })

        val picks = DiscoverRanking.pickSeeds(seedCandidates, MAX_LIKE_POOL)
        val likeSeeds = if (picks.isEmpty()) emptyList() else {
            val first = (LocalDate.now().toEpochDay() % picks.size).toInt()
            List(minOf(MAX_LIKE_ROWS, picks.size)) { picks[(first + it) % picks.size] }
        }
        return ReaderProfileData(
            taste = adjustedTaste,
            categories = summary.categories,
            knownTitles = knownTitles,
            knownEntries = knownEntries,
            likeSeeds = likeSeeds,
        )
    }

    fun genresFor(profile: ReaderProfileData): List<String> {
        val own = profile.taste.entries
            .sortedByDescending { it.value }
            .take(MAX_OWN_GENRES)
            .map { (tag, _) -> DiscoverRanking.genreTitle(tag) }
        return (own + DiscoverRanking.COMMON_GENRES).distinctBy { DiscoverRanking.titleKey(it) }
    }

    private fun cachedSection(
        key: String,
        maxAgeMs: Long,
        force: Boolean,
        fetch: () -> List<Manga>,
    ): List<Manga> {
        val now = System.currentTimeMillis()
        val cached = sectionCache[key]
        if (!force && cached != null && now - cached.savedAt < maxAgeMs) {
            return cached.manga
        }
        val freshFlight = CompletableFuture<List<Manga>>()
        val existing = if (force) null else inFlight.putIfAbsent(key, freshFlight)
        if (existing != null) {
            return runCatching { existing.get(OUTER_DEADLINE_MS, TimeUnit.MILLISECONDS) }
                .getOrElse { cached?.manga.orEmpty() }
        }
        return try {
            val fetched = runCatching { fetch() }.getOrDefault(emptyList())
            val out = if (fetched.isNotEmpty()) {
                sectionCache[key] = CachedSection(fetched, System.currentTimeMillis())
                fetched
            } else {
                cached?.manga.orEmpty()
            }
            freshFlight.complete(out)
            out
        } catch (t: Throwable) {
            freshFlight.complete(cached?.manga.orEmpty())
            cached?.manga.orEmpty()
        } finally {
            inFlight.remove(key, freshFlight)
        }
    }

    private fun getOptionsCoalesced(
        source: ParserMangaSource,
        parser: MangaParser,
        effective: DomainSnapshot,
    ): MangaListFilterOptions? {
        val key = "${effective.generation}:${source.name}"
        val fresh = CompletableFuture<MangaListFilterOptions?>()
        val existing = optionFutures.putIfAbsent(key, fresh)
        if (existing != null) {
            return runCatching { existing.get(SECTION_DEADLINE_MS, TimeUnit.MILLISECONDS) }.getOrNull()
        }
        return try {
            val loaded = runBlocking { loadOptions(source, parser, effective) }
            fresh.complete(loaded)
            loaded
        } catch (_: Throwable) {
            optionFutures.remove(key, fresh)
            fresh.complete(null)
            null
        }
    }

    internal fun <T : Any> awaitAllWithin(futures: List<Future<out T?>>, deadlineMs: Long): List<T> {
        if (futures.isEmpty()) return emptyList()
        val endNanos = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(deadlineMs.coerceAtLeast(1L))
        val results = ArrayList<T>(futures.size)
        for (fut in futures) {
            val remNanos = endNanos - System.nanoTime()
            if (remNanos <= 0L) {
                if (fut.isDone) {
                    runCatching { fut.get() }.getOrNull()?.let { results += it }
                } else {
                    fut.cancel(true)
                }
                continue
            }
            val value = runCatching { fut.get(remNanos, TimeUnit.NANOSECONDS) }
                .onFailure { if (!fut.isDone) fut.cancel(true) }
                .getOrNull()
            if (value != null) results += value
        }
        return results
    }

    private fun fetchChartsSafe(window: String): List<CommunityChartWork> {
        val now = System.currentTimeMillis()
        if (now < communityCooldownUntilMs.get()) return emptyList()
        val works = runCatching { communitySimilar.fetchPublicCharts(window, MAX_CHART) }.getOrDefault(emptyList())
        if (works.isEmpty()) {
            communityCooldownUntilMs.compareAndSet(0L, now + COMMUNITY_COOLDOWN_MS)
            val prev = communityCooldownUntilMs.get()
            if (now >= prev) communityCooldownUntilMs.set(now + COMMUNITY_COOLDOWN_MS)
        } else {
            communityCooldownUntilMs.set(0L)
        }
        return works
    }

    private fun fetchSimilarSafe(sourceName: String, url: String): List<CommunitySimilarHint> {
        val now = System.currentTimeMillis()
        if (now < communityCooldownUntilMs.get()) return emptyList()
        return runCatching { communitySimilar.fetchPublicSimilar(sourceName, url) }.getOrDefault(emptyList())
    }

    private fun ParserMangaSource.servesOnly(type: ContentType): Boolean = contentType == type

    private fun getFilteredFromSource(
        source: ParserMangaSource,
        order: SortOrder,
        filter: DiscoverFilter,
        offset: Int,
        snapshot: DomainSnapshot,
    ): List<Manga>? = runCatching {
        val effective = mirrorSwitcher.effectiveDomains(snapshot)
        captureListCounts(source.name, fetchContext.withDomains(effective)) { ctx ->
            runBlocking {
                val parser = ctx.newParserInstance(source)
                if (order !in parser.availableSortOrders) return@runBlocking emptyList()
                val tags = HashSet<MangaTag>()
                val types = HashSet<ContentType>()
                if (filter.genre != null || filter.type != null) {
                    val options = getOptionsCoalesced(source, parser, effective) ?: return@runBlocking emptyList()
                    if (filter.genre != null) {
                        val found = DiscoverRanking.findTag(options.availableTags, filter.genre, TAG_MATCH_THRESHOLD)
                            ?: return@runBlocking emptyList()
                        tags += found
                    }
                    if (filter.type != null) {
                        if (filter.type in options.availableContentTypes) {
                            types += filter.type
                        } else if (source.servesOnly(filter.type)) {
                            // Allowed without explicit ContentType parameter
                        } else {
                            val typeTag = DiscoverRanking.findTag(options.availableTags, filter.type.name, TAG_MATCH_THRESHOLD)
                                ?: return@runBlocking emptyList()
                            tags += typeTag
                        }
                    }
                }
                parser.getList(offset, order, MangaListFilter(tags = tags, types = types))
            }
        }
    }.getOrNull()?.takeIf { it.isNotEmpty() }

    private fun fetchCategory(
        source: ParserMangaSource,
        category: ReaderCategory,
        type: ContentType?,
        known: Set<String>,
        snapshot: DomainSnapshot,
    ): List<Manga> = runCatching {
        val effective = mirrorSwitcher.effectiveDomains(snapshot)
        captureListCounts(source.name, fetchContext.withDomains(effective)) { ctx ->
            runBlocking {
                val parser = ctx.newParserInstance(source)
                val order = DiscoverRanking.orderFor(DiscoverWindow.MONTH, parser.availableSortOrders)?.order
                    ?: SortOrder.RATING.takeIf { it in parser.availableSortOrders }
                    ?: parser.availableSortOrders.firstOrNull()
                    ?: return@runBlocking emptyList()
                val options = getOptionsCoalesced(source, parser, effective) ?: return@runBlocking emptyList()
                val matched = category.tags.mapNotNull { DiscoverRanking.findTag(options.availableTags, it, TAG_MATCH_THRESHOLD) }
                val first = matched.firstOrNull() ?: return@runBlocking emptyList()
                val tags = HashSet<MangaTag>()
                if (parser.filterCapabilities.isMultipleTagsSupported) tags += matched else tags += first
                val types = HashSet<ContentType>()
                if (type != null) {
                    if (type in options.availableContentTypes) {
                        types += type
                    } else if (!source.servesOnly(type)) {
                        val typeTag = DiscoverRanking.findTag(options.availableTags, type.name, TAG_MATCH_THRESHOLD)
                            ?: return@runBlocking emptyList()
                        if (parser.filterCapabilities.isMultipleTagsSupported) tags += typeTag
                    }
                }
                val filter = MangaListFilter(tags = tags, types = types)
                val into = ArrayList<Manga>(MAX_PER_SOURCE)
                var offset = 0
                repeat(MAX_CATEGORY_PAGES) {
                    val list = parser.getList(offset, order, filter)
                    if (list.isEmpty()) return@runBlocking into
                    offset += list.size
                    list.filterTo(into) { manga ->
                        !DiscoverRanking.isKnown(manga, known) &&
                            (matched.size <= 1 || manga.tags.isEmpty() || matched.all { t ->
                                DiscoverRanking.findTag(manga.tags, t.title, TAG_MATCH_THRESHOLD) != null
                            })
                    }
                    if (into.size >= MAX_PER_SOURCE) return@runBlocking into.take(MAX_PER_SOURCE)
                }
                into.take(MAX_PER_SOURCE)
            }
        }
    }.getOrDefault(emptyList())

    private fun fetchNewest(
        source: ParserMangaSource,
        filter: DiscoverFilter,
        snapshot: DomainSnapshot,
    ): List<Manga>? = runCatching {
        val effective = mirrorSwitcher.effectiveDomains(snapshot)
        captureListCounts(source.name, fetchContext.withDomains(effective)) { ctx ->
            runBlocking {
                val parser = ctx.newParserInstance(source)
                val order = DiscoverRanking.newestOrder(parser.availableSortOrders) ?: return@runBlocking emptyList()
                val tags = HashSet<MangaTag>()
                val types = HashSet<ContentType>()
                if (filter.genre != null || filter.type != null) {
                    val options = getOptionsCoalesced(source, parser, effective) ?: return@runBlocking emptyList()
                    if (filter.genre != null) {
                        tags += DiscoverRanking.findTag(options.availableTags, filter.genre, TAG_MATCH_THRESHOLD)
                            ?: return@runBlocking emptyList()
                    }
                    if (filter.type != null) {
                        if (filter.type in options.availableContentTypes) types += filter.type
                        else if (!source.servesOnly(filter.type)) {
                            val typeTag = DiscoverRanking.findTag(options.availableTags, filter.type.name, TAG_MATCH_THRESHOLD)
                                ?: return@runBlocking emptyList()
                            tags += typeTag
                        }
                    }
                }
                parser.getList(0, order, MangaListFilter(tags = tags, types = types)).take(MAX_PER_SOURCE)
            }
        }
    }.getOrNull()?.takeIf { it.isNotEmpty() }

    private fun resolveWorkCandidate(
        sourcesByName: Map<String, ParserMangaSource>,
        title: String,
        contentRatingAdult: Boolean,
        genres: List<String>,
        links: List<Triple<String, String, String?>>,
        snapshot: DomainSnapshot,
    ): Manga? {
        if (contentRatingAdult || genres.any(DiscoverRanking::isAdultTag)) return null
        val chosen = links.firstOrNull { (src, _, _) -> src in sourcesByName } ?: return null
        val srcObj = sourcesByName[chosen.first] ?: return null
        val effective = mirrorSwitcher.effectiveDomains(snapshot)
        val parser = runCatching { context.withDomains(effective).newParserInstance(srcObj) }.getOrNull() ?: return null
        val url = chosen.second
        val publicUrl = if (url.startsWith("http://") || url.startsWith("https://")) url
        else "https://${parser.domain}/${url.trimStart('/')}"
        return Manga(
            id = url.hashCode().toLong(),
            title = title,
            altTitles = emptySet(),
            url = url,
            publicUrl = publicUrl,
            rating = RATING_UNKNOWN,
            contentRating = null,
            coverUrl = chosen.third,
            largeCoverUrl = chosen.third,
            tags = genres.mapTo(HashSet()) { MangaTag(key = it.lowercase(Locale.ROOT), title = it, source = srcObj) },
            state = null,
            authors = emptySet(),
            source = srcObj,
        )
    }

    private fun filterAllowed(
        list: List<Manga>,
        dismissedKeys: Set<String>,
        dismissedTitles: Set<String>,
    ): List<Manga> = list.filter { manga ->
        !DiscoverRanking.isAdult(manga) &&
            "${manga.source.name}:${manga.id}" !in dismissedKeys &&
            DiscoverRanking.titleKey(manga.title) !in dismissedTitles
    }

    fun buildForYou(
        requestedSources: List<String>,
        libraryRows: List<LibraryInputRow>,
        dismissed: List<DismissedInputRow>,
        filter: DiscoverFilter,
        force: Boolean,
        snapshot: DomainSnapshot,
    ): DiscoverForYouResult {
        val sources = resolveChartSources(requestedSources, libraryRows)
        val profile = buildProfile(libraryRows, dismissed)
        val genres = genresFor(profile)
        val dismissedKeys = dismissed.mapTo(HashSet()) { "${it.source}:${it.mangaId}" }
        val dismissedTitles = dismissed.mapNotNullTo(HashSet()) { DiscoverRanking.titleKey(it.title).takeIf(String::isNotEmpty) }
        val sourcesKey = sources.joinToString(",") { it.name }

        if (sources.isEmpty()) {
            return DiscoverForYouResult(genres = genres, rows = emptyList(), more = emptyList())
        }

        val categoriesToFetch = if (filter.genre != null) {
            listOf(ReaderCategory(listOf(filter.genre)))
        } else {
            profile.categories.ifEmpty { listOf(ReaderCategory(listOf("Action")), ReaderCategory(listOf("Fantasy"))) }
        }

        val effective = mirrorSwitcher.effectiveDomains(snapshot)
        // Pre-warm source filter options once in parallel across ioPool so category jobs share them.
        val prewarmFutures = sources.take(MAX_CATEGORY_SOURCES).map { src ->
            ioPool.submit<MangaListFilterOptions?> {
                runCatching {
                    val parser = fetchContext.withDomains(effective).newParserInstance(src)
                    getOptionsCoalesced(src, parser, effective)
                }.getOrNull()
            }
        }

        val chartRanksFuture = ioPool.submit<Map<String, Int>> {
            val works = fetchChartsSafe("month")
            HashMap<String, Int>(works.size).apply {
                works.forEachIndexed { idx, work -> putIfAbsent(DiscoverRanking.titleKey(work.title), idx) }
            }
        }

        val categoryFutures = categoriesToFetch.map { cat ->
            cat to coordPool.submit<List<Manga>> {
                cachedSection("cat:${cat.key}:${filter.type?.name}:$sourcesKey", CATEGORY_MAX_AGE_MS, force) {
                    val catJobs = sources.take(MAX_CATEGORY_SOURCES).map { src ->
                        ioPool.submit<List<Manga>> { fetchCategory(src, cat, filter.type, profile.knownTitles, snapshot) }
                    }
                    val lists = awaitAllWithin(catJobs, SECTION_DEADLINE_MS)
                        .filter { it.isNotEmpty() }
                        .map { RankedList(it, 1.0) }
                    val ranks = runCatching { chartRanksFuture.get(COMMUNITY_DEADLINE_MS, TimeUnit.MILLISECONDS) }
                        .getOrDefault(emptyMap())
                    DiscoverRanking.fuse(lists, profile.taste, ranks).take(MAX_TOP)
                }
            }
        }

        val newFindsFuture = coordPool.submit<List<Manga>> {
            cachedSection("new:${filter.type?.name}:${filter.genre}:$sourcesKey", NEW_MAX_AGE_MS, force) {
                val jobs = sources.map { src ->
                    ioPool.submit<List<Manga>?> { fetchNewest(src, filter, snapshot) }
                }
                val lists = awaitAllWithin(jobs, SECTION_DEADLINE_MS)
                DiscoverRanking.newFinds(lists, profile.taste, profile.knownTitles, MAX_NEW)
            }
        }

        val sourcesByName = sources.associateBy { it.name }
        val likeFutures = if (filter.genre != null || profile.likeSeeds.isEmpty()) emptyList() else {
            profile.likeSeeds.map { seed ->
                seed to ioPool.submit<List<Manga>> {
                    cachedSection("like:${seed.source}:${seed.id}:${filter.type?.name}:$sourcesKey", LIKE_MAX_AGE_MS, force) {
                        val hints = fetchSimilarSafe(seed.source, seed.url)
                        val resolved = hints.mapNotNull { hint ->
                            resolveWorkCandidate(
                                sourcesByName = sourcesByName,
                                title = hint.title,
                                contentRatingAdult = hint.nsfw,
                                genres = hint.genres,
                                links = hint.sourceLinks.map { (s, k) -> Triple(s, k, null) },
                                snapshot = snapshot,
                            )
                        }
                        resolved.filter { manga ->
                            !DiscoverRanking.isKnown(manga, profile.knownTitles) &&
                                DiscoverRanking.matchesType(manga, filter.type, (manga.source as? ParserMangaSource)?.contentType)
                        }.take(MAX_LIKE)
                    }
                }
            }
        }

        val outerDeadlineNanos = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(OUTER_DEADLINE_MS)
        fun <T> awaitOuter(fut: Future<T>, default: T): T {
            val rem = (outerDeadlineNanos - System.nanoTime()).coerceAtLeast(1L)
            return runCatching { fut.get(rem, TimeUnit.NANOSECONDS) }
                .onFailure { if (!fut.isDone) fut.cancel(true) }
                .getOrDefault(default)
        }

        val categoryResults = categoryFutures.map { (cat, fut) ->
            cat to filterAllowed(awaitOuter(fut, emptyList()), dismissedKeys, dismissedTitles)
        }
        val findsRaw = filterAllowed(awaitOuter(newFindsFuture, emptyList()), dismissedKeys, dismissedTitles)
        val likeResults = likeFutures.map { (seed, fut) ->
            seed to filterAllowed(awaitOuter(fut, emptyList()), dismissedKeys, dismissedTitles)
        }
        prewarmFutures.forEach { if (!it.isDone) it.cancel(true) }

        val shown = HashSet<String>()
        fun Sequence<Manga>.available(): Sequence<Manga> = filter { manga ->
            val key = DiscoverRanking.titleKey(manga.title)
            key.isNotEmpty() && key !in shown && !DiscoverRanking.isKnown(manga, profile.knownTitles)
        }.distinctBy { DiscoverRanking.titleKey(it.title) }

        fun List<Manga>.notShownYet(limit: Int): List<Manga> = asSequence().available().take(limit).toList().also { picked ->
            picked.mapTo(shown) { DiscoverRanking.titleKey(it.title) }
        }

        fun List<Manga>.rotatedRow(): List<Manga> = DiscoverRanking.rotate(asSequence().available().toList(), LocalDate.now().toEpochDay(), ROW_SIZE)
            .also { picked -> picked.mapTo(shown) { DiscoverRanking.titleKey(it.title) } }

        val rows = ArrayList<DiscoverShelfRow>()
        val categoryLists = categoryResults.map { it.second }
        val recommended = DiscoverRanking.recommendedRow(
            stored = emptyList(),
            rows = categoryLists,
            others = findsRaw,
            taste = profile.taste,
            size = ROW_SIZE,
        ).notShownYet(ROW_SIZE)
        if (recommended.isNotEmpty()) {
            rows += DiscoverShelfRow(id = "for_you", kind = "for_you", title = "Dành cho bạn", items = recommended)
        }

        for ((cat, list) in categoryResults) {
            val row = list.rotatedRow()
            if (row.isNotEmpty()) {
                rows += DiscoverShelfRow(id = "cat:${cat.key}", kind = "category", title = cat.title, items = row)
            }
        }

        for ((seed, list) in likeResults) {
            val row = list.notShownYet(ROW_SIZE)
            if (row.isNotEmpty()) {
                rows += DiscoverShelfRow(
                    id = "like:${seed.source}:${seed.id}",
                    kind = "like",
                    title = "Vì bạn đã đọc ${seed.title}",
                    subtitle = seed.title,
                    items = row,
                )
            }
        }

        val newRow = findsRaw.notShownYet(ROW_SIZE)
        if (newRow.isNotEmpty()) {
            rows += DiscoverShelfRow(id = "new_finds", kind = "new_finds", title = "Mới dành cho bạn", items = newRow)
        }

        val more = (categoryLists.flatten() + findsRaw).notShownYet(MAX_GRID)
        return DiscoverForYouResult(genres = genres, rows = rows, more = more)
    }

    fun buildTop(
        requestedSources: List<String>,
        libraryRows: List<LibraryInputRow>,
        dismissed: List<DismissedInputRow>,
        window: DiscoverWindow,
        filter: DiscoverFilter,
        force: Boolean,
        snapshot: DomainSnapshot,
    ): DiscoverTopResult {
        val sources = resolveChartSources(requestedSources, libraryRows)
        val profile = buildProfile(libraryRows, dismissed)
        val genres = genresFor(profile)
        val dismissedKeys = dismissed.mapTo(HashSet()) { "${it.source}:${it.mangaId}" }
        val dismissedTitles = dismissed.mapNotNullTo(HashSet()) { DiscoverRanking.titleKey(it.title).takeIf(String::isNotEmpty) }
        val sourcesKey = sources.joinToString(",") { it.name }

        if (sources.isEmpty()) {
            return DiscoverTopResult(genres = genres, window = window, items = emptyList())
        }

        val fused = cachedSection("top:${window.wireName}:${filter.type?.name}:${filter.genre}:$sourcesKey", TOP_MAX_AGE_MS, force) {
            val chartFuture = ioPool.submit<List<CommunityChartWork>> {
                fetchChartsSafe(window.wireName).filter { DiscoverRanking.fits(it, filter) }
            }
            val jobs = sources.map { src ->
                ioPool.submit<RankedList?> {
                    val effective = mirrorSwitcher.effectiveDomains(snapshot)
                    val parser = runCatching { context.withDomains(effective).newParserInstance(src) }.getOrNull()
                        ?: return@submit null
                    val weighted = DiscoverRanking.orderFor(window, parser.availableSortOrders) ?: return@submit null
                    val list = getFilteredFromSource(src, weighted.order, filter, 0, snapshot) ?: return@submit null
                    RankedList(list, weighted.weight)
                }
            }
            val lists = awaitAllWithin(jobs, SECTION_DEADLINE_MS).toMutableList()

            val works = runCatching { chartFuture.get(COMMUNITY_DEADLINE_MS, TimeUnit.MILLISECONDS) }.getOrDefault(emptyList())
            if (works.isNotEmpty()) {
                val sourcesByName = sources.associateBy { it.name }
                val listedByTitle = HashMap<String, Manga>()
                lists.forEach { rl -> rl.manga.forEach { m -> listedByTitle.putIfAbsent(DiscoverRanking.titleKey(m.title), m) } }
                val commItems = works.mapNotNull { w ->
                    listedByTitle[DiscoverRanking.titleKey(w.title)]
                        ?: resolveWorkCandidate(sourcesByName, w.title, w.nsfw, w.genres, w.sourceLinks, snapshot)
                }
                if (commItems.isNotEmpty()) lists += RankedList(commItems, COMMUNITY_WEIGHT)
            }
            DiscoverRanking.fuse(lists).take(MAX_TOP)
        }

        val ranked = filterAllowed(fused, dismissedKeys, dismissedTitles)
            .mapIndexed { index, manga -> DiscoverRankedEntry(index + 1, manga) }
        return DiscoverTopResult(genres = genres, window = window, items = ranked)
    }

    companion object {
        private const val TOP_MAX_AGE_MS = 3 * 60 * 60 * 1000L
        private const val NEW_MAX_AGE_MS = 6 * 60 * 60 * 1000L
        private const val CATEGORY_MAX_AGE_MS = 12 * 60 * 60 * 1000L
        private const val LIKE_MAX_AGE_MS = 24 * 60 * 60 * 1000L
        private const val SECTION_DEADLINE_MS = 4_200L
        private const val COMMUNITY_DEADLINE_MS = 1_800L
        private const val OUTER_DEADLINE_MS = 5_500L
        private const val COMMUNITY_COOLDOWN_MS = 90_000L
        private const val COORD_PARALLELISM = 8
        private const val IO_PARALLELISM = 18
        private const val MAX_SOURCES = 6
        private const val MAX_CATEGORY_SOURCES = 3
        private const val MAX_CATEGORY_PAGES = 1
        private const val MAX_PER_SOURCE = 24
        private const val MAX_TOP = 100
        private const val MAX_NEW = 36
        private const val MAX_LIKE_ROWS = 2
        private const val MAX_LIKE_POOL = 7
        private const val MAX_LIKE = 8
        private const val ROW_SIZE = 15
        private const val MAX_GRID = 40
        private const val MAX_CATEGORIES = 3
        private const val RECENT_ENTRIES = 60
        private const val MAX_CHART = 200
        private const val COMMUNITY_WEIGHT = 1.2
        private const val TAG_MATCH_THRESHOLD = 0.4f
        private const val MAX_OWN_GENRES = 6
    }
}
