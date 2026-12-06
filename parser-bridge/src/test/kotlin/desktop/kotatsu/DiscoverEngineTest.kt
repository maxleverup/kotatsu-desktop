// parser-bridge/src/test/kotlin/desktop/kotatsu/DiscoverEngineTest.kt
package desktop.kotatsu

import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import org.koitharu.kotatsu.parsers.model.ContentRating
import org.koitharu.kotatsu.parsers.model.Manga
import org.koitharu.kotatsu.parsers.model.MangaParserSource
import org.koitharu.kotatsu.parsers.model.MangaTag
import org.koitharu.kotatsu.parsers.model.RATING_UNKNOWN

class DiscoverEngineTest {

    private fun testManga(
        id: Long,
        title: String,
        tags: List<String> = emptyList(),
        adult: Boolean = false,
        source: MangaParserSource = MangaParserSource.TRUYENQQ,
    ) = Manga(
        id = id,
        title = title,
        altTitles = emptySet(),
        url = "/truyen/$id",
        publicUrl = "https://example.com/$id",
        rating = RATING_UNKNOWN,
        contentRating = if (adult) ContentRating.ADULT else null,
        coverUrl = null,
        tags = tags.mapTo(HashSet()) { MangaTag(key = it.lowercase(), title = it, source = source) },
        state = null,
        authors = emptySet(),
        source = source,
    )

    @Test
    fun summarizeGroupsRecurringCoOccurringGenresAndStripsNoiseTags() {
        val entries = listOf(
            LibraryEntry(listOf("Action", "Truyện Màu", "Manhua"), 2.0),
            LibraryEntry(listOf("Action", "Truyện Màu", "Webtoon"), 2.0),
            LibraryEntry(listOf("Action", "Truyện Màu", "Full Color"), 1.5),
            LibraryEntry(listOf("Fantasy", "Adventure"), 1.5),
            LibraryEntry(listOf("Fantasy"), 1.2),
            LibraryEntry(listOf("Fantasy"), 1.0),
        )
        val summary = DiscoverRanking.summarize(entries, limit = 3)
        assertFalse("manhua" in summary.taste)
        assertFalse("webtoon" in summary.taste)
        assertEquals(listOf("action", "truyện màu"), summary.categories.first().tags)
        assertTrue(summary.categories.any { it.tags == listOf("fantasy") })
    }

    @Test
    fun fuseExcludesAdultAcrossSourcesAndRewardsAgreement() {
        val clean = testManga(1L, "Solo Adventure", listOf("Action"))
        val second = testManga(2L, "Dungeon Craft", listOf("Fantasy"))
        val disguisedAdult = testManga(3L, "Secret Work", listOf("Romance"), adult = false, source = MangaParserSource.TRUYENQQ)
        val flaggedAdult = testManga(4L, "Secret Work", listOf("Hentai"), adult = true, source = MangaParserSource.LUOTTRUYEN)

        val fused = DiscoverRanking.fuse(
            lists = listOf(
                RankedList(listOf(second, disguisedAdult, clean), 1.0),
                RankedList(listOf(clean, flaggedAdult), 0.8),
            ),
            taste = mapOf("action" to 0.6),
        )
        assertEquals(listOf("Solo Adventure", "Dungeon Craft"), fused.map { it.title })
    }

    @Test
    fun newFindsBalancesTasteAndNoveltyWithoutKnownDuplicates() {
        val known = setOf("alreadyread")
        val a = testManga(10L, "Already Read", listOf("Action"))
        val b = testManga(11L, "Taste Match", listOf("Action"))
        val c = testManga(12L, "Fresh Untapped", emptyList())
        val d = testManga(13L, "Extra Pick", listOf("Fantasy"))

        val picks = DiscoverRanking.newFinds(
            candidates = listOf(listOf(a, c), listOf(b, d)),
            taste = mapOf("action" to 0.8),
            known = known,
            limit = 4,
        )
        assertFalse(picks.any { it.title == "Already Read" })
        assertTrue(picks.any { it.title == "Taste Match" })
        assertTrue(picks.any { it.title == "Fresh Untapped" })
    }

    @Test
    fun applyDismissalsPenalizesDismissedGenresAndRotateIsDeterministic() {
        val taste = DiscoverRanking.applyDismissals(
            mapOf("romance" to 0.2),
            listOf(listOf("Drama"), listOf("Drama"), listOf("Drama")),
        )
        assertTrue((taste["drama"] ?: 0.0) < 0.0)

        val items = (1..20).map { testManga(it.toLong(), "Manga $it") }
        val r1 = DiscoverRanking.rotate(items, day = 20000L, limit = 15)
        val r2 = DiscoverRanking.rotate(items, day = 20000L, limit = 15)
        assertEquals(r1.map { it.id }, r2.map { it.id })
        assertEquals(items.take(5).map { it.id }, r1.take(5).map { it.id })
    }

    @Test
    fun boundedParallelDeadlineSkipsSlowFuturesAndPreventsNestedStarvation() {
        val coordPool = Executors.newFixedThreadPool(4)
        val ioPool = Executors.newFixedThreadPool(8)
        try {
            val startNs = System.nanoTime()
            val outer = (1..4).map { idx ->
                coordPool.submit<List<Int>> {
                    val inner = listOf(
                        ioPool.submit<Int> { idx * 10 },
                        ioPool.submit<Int> {
                            if (idx == 1) Thread.sleep(2_500)
                            idx * 10 + 1
                        },
                    )
                    val deadlineNs = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(180)
                    val picked = ArrayList<Int>(inner.size)
                    for (fut in inner) {
                        val rem = deadlineNs - System.nanoTime()
                        if (rem <= 0L) {
                            if (!fut.isDone) fut.cancel(true)
                        } else {
                            runCatching { fut.get(rem, TimeUnit.NANOSECONDS) }
                                .onFailure { if (!fut.isDone) fut.cancel(true) }
                                .getOrNull()?.let { picked += it }
                        }
                    }
                    picked
                }
            }
            val collected = outer.flatMap { it.get(1_500, TimeUnit.MILLISECONDS) }
            val elapsedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startNs)
            assertTrue(elapsedMs < 900L, "Expected non-blocking bounded completion under 900ms, got ${elapsedMs}ms")
            assertTrue(10 in collected && 20 in collected && 21 in collected && 41 in collected)
        } finally {
            coordPool.shutdownNow()
            ioPool.shutdownNow()
        }
    }
}
