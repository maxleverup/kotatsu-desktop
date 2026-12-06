// parser-bridge/src/test/kotlin/desktop/kotatsu/TitleMatchTest.kt — Kotlin / JVM 17 / Windows
package desktop.kotatsu

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class TitleMatchTest {
    @Test fun ranksTitleVariants() {
        val title = "Tôi Bị Ném Vào Một Bộ Truyện Tranh Đình Đám"
        assertEquals(1.0, titleMatch(title, title.lowercase()))
        assertEquals(0.98, titleMatch(title, "Toi Bi Nem Vao Mot Bo Truyen Tranh Dinh Dam"))
        assertTrue(titleMatch(title, "$title: Ngoại truyện") in 0.5..0.96)
        assertTrue(titleMatch(title, "Moonlight Garden") < 0.25)
        assertEquals(0.0, titleMatch("---", "!!!"))
    }
}
