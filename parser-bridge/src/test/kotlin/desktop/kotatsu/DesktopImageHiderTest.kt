// parser-bridge/src/test/kotlin/desktop/kotatsu/DesktopImageHiderTest.kt — Kotlin / JVM 17 / Windows
package desktop.kotatsu

import java.awt.Color
import java.awt.image.BufferedImage
import java.util.zip.ZipFile
import javax.imageio.ImageIO
import kotlinx.serialization.json.*
import org.koitharu.kotatsu.reader.domain.erase.*
import kotlin.test.*

class DesktopImageHiderTest {
    @Test fun headerDimensionsAndRuleRevision() {
        val hider = DesktopImageHider()
        val fixture = BufferedImage(79, 123, BufferedImage.TYPE_INT_RGB)
        val bytes = java.io.ByteArrayOutputStream().use { out ->
            assertTrue(ImageIO.write(fixture, "png", out)); out.toByteArray()
        }
        assertFalse(hider.hasRules())
        assertEquals(0L, hider.version())
        assertEquals(79 to 123, hider.peekDimensions(bytes))
        assertNull(hider.peekDimensions(byteArrayOf(1, 2, 3)))
        val rule = buildJsonObject {
            put("hash_horizontal", 0L); put("hash_vertical", 0L); put("mean", 0)
            put("aspect", 1f); put("x_start", 0f); put("x_end", 1f)
        }
        assertEquals(1, hider.loadRules(JsonArray(listOf(rule))))
        assertTrue(hider.hasRules())
        assertEquals(1L, hider.version())
        assertEquals(0, hider.loadRules(JsonArray(emptyList())))
        assertFalse(hider.hasRules())
        assertEquals(2L, hider.version())
    }

    @Test fun webpReaderRegistered() {
        assertTrue(ImageIO.getImageReadersByMIMEType("image/webp").hasNext())
    }

    @Test fun importsAndroidRules() {
        val file = System.getenv("KOTATSU_TEST_BACKUP") ?: return
        val records = ZipFile(file).use { zip ->
            val entry = requireNotNull(zip.getEntry("hidden_images"))
            zip.getInputStream(entry).bufferedReader().use { Json.parseToJsonElement(it.readText()).jsonArray }
        }
        assertEquals(34, DesktopImageHider().loadRules(records))
    }

    @Test fun repeatedBannerIsMatchedAcrossPages() {
        fun page(offset: Int?, shift: Int, seed: Int): BufferedImage {
            val image = BufferedImage(600, 1200, BufferedImage.TYPE_INT_RGB)
            val g = image.createGraphics()
            try {
                g.color = Color.WHITE; g.fillRect(0, 0, 600, 1200)
                val random = java.util.Random(seed.toLong())
                for (top in listOf(20, 900)) {
                    g.color = Color(50, 70, 90); g.fillRect(20, top, 560, 260)
                    g.color = Color.LIGHT_GRAY
                    repeat(16) { g.fillOval(35 + random.nextInt(490), top + random.nextInt(200), 55, 42) }
                }
                if (offset != null) {
                    g.color = Color(28 + shift, 36 + shift, 47 + shift); g.fillRect(0, offset, 600, 200)
                    g.color = Color(220 + shift, 170 + shift, 38 + shift)
                    for (x in 0..11) for (y in 0..3) if ((x*x + y*x + y) % 7 < 3)
                        g.fillRect(10 + x*49, offset + 10 + y*47, 37, 33)
                    g.color = Color(230 + shift, 231 + shift, 230 + shift)
                    g.font = java.awt.Font("SansSerif", java.awt.Font.BOLD, 40)
                    g.drawString("REPEATED BANNER", 75, offset + 120)
                }
            } finally { g.dispose() }
            val bytes = java.io.ByteArrayOutputStream().use { check(ImageIO.write(image, "png", it)); it.toByteArray() }
            return assertNotNull(DesktopImageHider().decodeImage(bytes))
        }
        val hider = DesktopImageHider()
        val first = page(380, 0, 1)
        val proposal = hider.propose(first, SourceRegion(45, 455, 555, 490), 1f)
        assertTrue(proposal.region.top <= 455 && proposal.region.bottom >= 490)
        val rule = assertNotNull(hider.remember(first, SourceRegion(0, 380, 600, 580), 1L, "Fixture"))
        assertEquals(1, hider.loadRules(JsonArray(listOf(rule))))
        val originalOutcome = assertIs<PageResolution.Masked>(hider.resolve(1L, first))
        assertTrue(assertNotNull(hider.renderMask(first, originalOutcome.mask)).height < first.height)
        val second = page(500, 8, 2)
        val outcome = assertIs<PageResolution.Masked>(hider.resolve(2L, second))
        val masked = assertNotNull(hider.renderMask(second, outcome.mask))
        assertTrue(masked.height < second.height)
        assertIs<PageResolution.Visible>(hider.resolve(3L, page(null, 0, 3)))
    }

    @Test fun maskRemovesRowsWithoutMovingLocalPatchesHorizontally() {
        val image = BufferedImage(80, 120, BufferedImage.TYPE_INT_RGB)
        val g = image.createGraphics()
        try {
            g.color = Color.WHITE; g.fillRect(0, 0, 80, 120)
            g.color = Color.RED; g.fillRect(0, 20, 80, 30)
            g.color = Color.BLUE; g.fillRect(20, 70, 20, 15)
            g.color = Color.GREEN; g.fillRect(45, 70, 20, 15)
        } finally { g.dispose() }
        val hider = DesktopImageHider()
        val band = SourceRegion(0, 20, 80, 50)
        val logo = SourceRegion(20, 70, 40, 85)
        val masked = assertNotNull(hider.renderMask(image, PageMask(80, 120, listOf(band), listOf(logo))))
        assertEquals(90, masked.height)
        assertEquals(Color.WHITE.rgb, masked.getRGB(25, 42))
        assertEquals(Color.GREEN.rgb, masked.getRGB(50, 42))
        assertEquals(Color.RED.rgb, image.getRGB(0, 25))
        val patched = assertNotNull(hider.renderMask(image, PageMask(80, 120, emptyList(), listOf(logo))))
        assertEquals(120, patched.height)
        assertEquals(Color.BLUE.rgb, image.getRGB(25, 75))
    }

    @Test fun ultraTallWebtoonStripResolvesAndMasksWithoutHttp400() {
        val w = 850
        val h = 31338
        val strip = BufferedImage(w, h, BufferedImage.TYPE_INT_RGB)
        val g = strip.createGraphics()
        try {
            g.color = Color.WHITE
            g.fillRect(0, 0, w, h)
            g.color = Color(40, 50, 70)
            g.fillRect(40, 200, w - 80, 900)
            g.fillRect(40, 18000, w - 80, 900)
            g.color = Color(25, 32, 42)
            g.fillRect(0, 29000, w, 300)
            g.color = Color.YELLOW
            g.fillRect(80, 29060, w - 160, 180)
        } finally {
            g.dispose()
        }
        val bytes = java.io.ByteArrayOutputStream().use {
            assertTrue(ImageIO.write(strip, "jpg", it))
            it.toByteArray()
        }
        val hider = DesktopImageHider()
        assertEquals(w to h, hider.peekDimensions(bytes))
        val (dimsNoRules, resNoRules) = hider.resolveBytes(10L, bytes)
        assertEquals(w to h, dimsNoRules)
        assertIs<PageResolution.Visible>(resNoRules)

        val rule = assertNotNull(hider.remember(strip, SourceRegion(0, 29000, w, 29300), 10L, "LongStrip"))
        assertEquals(1, hider.loadRules(JsonArray(listOf(rule))))
        val (dimsWithRules, resWithRules) = hider.resolveBytes(10L, bytes)
        assertEquals(w to h, dimsWithRules)
        val maskedRes = assertIs<PageResolution.Masked>(resWithRules)
        val decoded = assertNotNull(hider.decodeImage(bytes))
        val rendered = assertNotNull(hider.renderMask(decoded, maskedRes.mask))
        assertTrue(rendered.height < h)
    }
}
