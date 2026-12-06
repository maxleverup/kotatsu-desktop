// parser-bridge/src/test/kotlin/desktop/kotatsu/AdvancedSearchEngineTest.kt
package desktop.kotatsu

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import org.koitharu.kotatsu.parsers.model.ContentRating
import org.koitharu.kotatsu.parsers.model.ContentType
import org.koitharu.kotatsu.parsers.model.Manga
import org.koitharu.kotatsu.parsers.model.MangaListFilter
import org.koitharu.kotatsu.parsers.model.MangaParserSource
import org.koitharu.kotatsu.parsers.model.MangaState
import org.koitharu.kotatsu.parsers.model.MangaTag
import org.koitharu.kotatsu.parsers.model.RATING_UNKNOWN
import org.koitharu.kotatsu.parsers.model.SortOrder

class AdvancedSearchEngineTest {

    private fun tag(title: String, key: String = title.lowercase(), source: MangaParserSource = MangaParserSource.TRUYENQQ) =
        MangaTag(key = key, title = title, source = source)

    private fun testManga(
        id: Long,
        title: String,
        tags: List<String> = emptyList(),
        state: MangaState? = null,
        rating: ContentRating? = null,
        source: MangaParserSource = MangaParserSource.TRUYENQQ,
    ) = Manga(
        id = id,
        title = title,
        altTitles = emptySet(),
        url = "/m/$id",
        publicUrl = "https://example.com/$id",
        rating = RATING_UNKNOWN,
        contentRating = rating,
        coverUrl = null,
        tags = tags.mapTo(HashSet()) { tag(it, source = source) },
        state = state,
        authors = emptySet(),
        source = source,
    )

    @Test
    fun matchesMultilingualGenresToNativeTags() {
        val tags = listOf(
            tag("Hành Động", "hanh-dong"),
            tag("Ngôn Tình", "ngon-tinh"),
            tag("アクション", "action-ja"),
            tag("판타지", "fantasy-ko"),
            tag("动作", "dongzuo-zh"),
        )
        val matchedVi = AdvancedSearchEngine.matchGenresToTags(tags, listOf("Action", "Romance"))
        assertTrue(matchedVi.any { it.key == "hanh-dong" })
        assertTrue(matchedVi.any { it.key == "ngon-tinh" })

        val matchedCjk = AdvancedSearchEngine.matchGenresToTags(listOf(tag("アクション", "ja"), tag("ファンタジー", "fa")), listOf("Action", "Fantasy"))
        assertEquals(setOf("ja", "fa"), matchedCjk.mapTo(HashSet()) { it.key })

        val matchedKoZh = AdvancedSearchEngine.matchGenresToTags(listOf(tag("액션", "ko-a"), tag("恋爱", "zh-r")), listOf("Action", "Romance"))
        assertEquals(setOf("ko-a", "zh-r"), matchedKoZh.mapTo(HashSet()) { it.key })
    }

    @Test
    fun resolveTolerantSortOrderFallsBackGracefully() {
        val available = setOf(SortOrder.POPULARITY, SortOrder.UPDATED)
        assertEquals(SortOrder.POPULARITY, AdvancedSearchEngine.resolveTolerantSortOrder("POPULARITY_MONTH", available))
        assertEquals(SortOrder.POPULARITY, AdvancedSearchEngine.resolveTolerantSortOrder("RATING", available))
        assertEquals(SortOrder.UPDATED, AdvancedSearchEngine.resolveTolerantSortOrder("NEWEST", available))
    }

    @Test
    fun postFilterMangaAppliesExcludesQueryStateAndPreservesUnknownListFields() {
        val plan = AdvancedSearchEngine.TolerantPlan(
            filter = MangaListFilter(),
            nativeMinChapters = null,
            postIncludeGenres = setOf("action"),
            postExcludeGenres = setOf("horror"),
            postStates = setOf(MangaState.ONGOING),
            postRatings = emptySet(),
            postTypes = emptySet(),
            postAuthor = null,
            postQuery = "solo",
            postMinChapters = 50,
        )
        val keepNoMeta = testManga(1L, "Solo Hunter", tags = emptyList(), state = null)
        val keepExact = testManga(2L, "Solo Blade", tags = listOf("Hành động"), state = MangaState.ONGOING)
        val dropHorror = testManga(3L, "Solo Horror", tags = listOf("Action", "Kinh dị"), state = MangaState.ONGOING)
        val dropFinished = testManga(4L, "Solo Done", tags = listOf("Action"), state = MangaState.FINISHED)
        val dropLowCh = testManga(5L, "Solo Short", tags = listOf("Action"), state = MangaState.ONGOING)
        val dropQuery = testManga(6L, "Other Title", tags = listOf("Action"), state = MangaState.ONGOING)

        val out = AdvancedSearchEngine.postFilterManga(
            listOf(keepNoMeta, keepExact, dropHorror, dropFinished, dropLowCh, dropQuery),
            MangaParserSource.TRUYENQQ,
            plan,
        ) { id -> if (id == 5L) 12 else if (id == 2L) 90 else null }

        assertEquals(listOf(1L, 2L), out.map { it.id })
        assertFalse(dropHorror in out)
        assertFalse(dropFinished in out)
        assertFalse(dropLowCh in out)
        assertFalse(dropQuery in out)
    }
}
