// parser-bridge/src/main/kotlin/desktop/kotatsu/DesktopImageHider.kt — Kotlin / JVM 17 / Windows
package desktop.kotatsu

import java.awt.image.BufferedImage
import java.io.ByteArrayInputStream
import java.util.Base64
import javax.imageio.ImageIO
import javax.imageio.stream.MemoryCacheImageInputStream
import kotlinx.serialization.json.*
import org.koitharu.kotatsu.reader.domain.erase.*

internal class DesktopImageHider {
    private data class Rules(val revision: Long, val entries: List<HiddenImageRule>)
    private val rules = java.util.concurrent.atomic.AtomicReference(Rules(0, emptyList()))

    fun hasRules(): Boolean = rules.get().entries.isNotEmpty()
    fun version(): Long = rules.get().revision

    fun loadRules(records: JsonArray): Int {
        require(records.size <= 2048)
        val parsed = records.mapIndexed { i, item ->
            val row = item.jsonObject
            fun field(key: String) = row[key]?.jsonPrimitive
            fun finite(key: String) = field(key)?.floatOrNull?.also { require(it.isFinite()) }
            fun binary(key: String, limit: Int) = field(key)?.contentOrNull?.let {
                require(it.length <= ((limit + 2) / 3) * 4)
                Base64.getDecoder().decode(it).also { bytes -> require(bytes.size <= limit) }
            }
            val left = requireNotNull(finite("x_start"))
            val right = requireNotNull(finite("x_end"))
            val aspect = requireNotNull(finite("aspect"))
            require(left in 0f..1f && right in 0f..1f && right > left && aspect > 0f)
            HiddenImageRule(
                id = i + 1L,
                fingerprint = ImageFingerprint(
                    requireNotNull(field("hash_horizontal")?.longOrNull),
                    requireNotNull(field("hash_vertical")?.longOrNull),
                    requireNotNull(field("mean")?.intOrNull).also { require(it in 0..255) },
                ),
                aspect = aspect, xStart = left, xEnd = right,
                signature = binary("signature", 256), pageId = field("page_id")?.longOrNull,
                yStart = finite("y_start"), padTop = finite("pad_top") ?: 0f,
                padBottom = finite("pad_bottom") ?: 0f, removesRows = field("removes_rows")?.booleanOrNull,
                colour = binary("colour", 256), keypoints = binary("keypoints", 1024 * 1024),
            )
        }
        rules.updateAndGet { Rules(it.revision + 1, parsed) }
        return parsed.size
    }

    private inline fun <T> withReader(bytes: ByteArray, read: (javax.imageio.ImageReader, Int, Int) -> T): T? =
        runCatching {
            MemoryCacheImageInputStream(ByteArrayInputStream(bytes)).use { input ->
                val reader = ImageIO.getImageReaders(input).asSequence().firstOrNull() ?: return null
                try {
                    reader.setInput(input, true, true)
                    val w = reader.getWidth(0)
                    val h = reader.getHeight(0)
                    read(reader, w, h)
                } finally { reader.dispose() }
            }
        }.getOrNull()

    fun peekDimensions(bytes: ByteArray): Pair<Int, Int>? = withReader(bytes) { _, w, h ->
        if (w in 1..65535 && h in 1..65535) w to h else null
    }

    fun decodeImage(bytes: ByteArray): BufferedImage? = withReader(bytes) { reader, w, h ->
        if (w !in 1..16384 || h !in 1..65535 || w.toLong() * h > 80_000_000L) return@withReader null
        reader.read(0)
    }

    fun resolveBytes(pageId: Long?, bytes: ByteArray): Pair<Pair<Int, Int>?, PageResolution> {
        val dims = peekDimensions(bytes) ?: return null to PageResolution.Visible
        val (fullW, fullH) = dims
        if (fullW !in 1..32768 || fullH !in 1..65535 || fullW.toLong() * fullH > 120_000_000L) {
            return dims to PageResolution.Visible
        }
        val active = rules.get().entries.filter { it.pageId == null || it.pageId == pageId }
        if (active.isEmpty()) return dims to PageResolution.Visible
        val withDetail = active.any { it.keypoints != null }
        var sample = if (withDetail) DetailedPageBuilder.sampleSizeFor(fullW, fullH) else PageLuma.sampleSizeFor(fullW, fullH)
        while (((fullW + sample - 1L) / sample) * ((fullH + sample - 1L) / sample) > 20_000_000L) {
            sample *= 2
        }
        val subImage = withReader(bytes) { reader, _, _ ->
            val param = reader.defaultReadParam.apply {
                if (sample > 1) setSourceSubsampling(sample, sample, 0, 0)
            }
            reader.read(0, param)
        } ?: return dims to PageResolution.Visible
        val subW = subImage.width
        val subH = subImage.height
        if (subW <= 0 || subH <= 0) return dims to PageResolution.Visible
        val row = IntArray(subW)
        val lumaPage = if (withDetail) {
            val builder = DetailedPageBuilder(subW, subH, fullW, fullH, sample)
            for (y in 0 until subH) {
                subImage.getRGB(0, y, subW, 1, row, 0, subW)
                builder.addRow(row)
            }
            builder.build()
        } else {
            val luma = ByteArray(subW * subH)
            val colour = PageColour.Builder(subW, subH)
            for (y in 0 until subH) {
                subImage.getRGB(0, y, subW, 1, row, 0, subW)
                val offset = y * subW
                for (x in 0 until subW) {
                    val pixel = row[x]
                    val r = (pixel shr 16) and 255
                    val g = (pixel shr 8) and 255
                    val b = pixel and 255
                    luma[offset + x] = ((77 * r + 150 * g + 29 * b) shr 8).toByte()
                    colour.add(x, y, r, g, b)
                }
            }
            PageLuma(subW, subH, fullW, fullH, luma, null, colour.build())
        }
        return dims to HiddenImageMatcher.resolve(lumaPage, active)
    }

    fun toLuma(image: BufferedImage, withChroma: Boolean, withDetail: Boolean): PageLuma {
        val fullW = image.width
        val fullH = image.height
        val sample = if (withDetail) DetailedPageBuilder.sampleSizeFor(fullW, fullH) else PageLuma.sampleSizeFor(fullW, fullH)
        val w = (fullW + sample - 1) / sample
        val h = (fullH + sample - 1) / sample
        val row = IntArray(w)
        fun fill(y: Int) { for (x in row.indices) row[x] = image.getRGB(x * sample, y * sample) }
        if (withDetail) {
            val builder = DetailedPageBuilder(w, h, fullW, fullH, sample)
            for (y in 0 until h) { fill(y); builder.addRow(row) }
            return builder.build()
        }
        val luma = ByteArray(w * h)
        val chroma = if (withChroma) ByteArray(w * h) else null
        val colour = PageColour.Builder(w, h)
        for (y in 0 until h) {
            fill(y)
            for (x in row.indices) {
                val pixel = row[x]
                val r = pixel shr 16 and 255
                val g = pixel shr 8 and 255
                val b = pixel and 255
                luma[y * w + x] = ((77 * r + 150 * g + 29 * b) shr 8).toByte()
                chroma?.set(y * w + x, (maxOf(r, g, b) - minOf(r, g, b)).toByte())
                colour.add(x, y, r, g, b)
            }
        }
        return PageLuma(w, h, fullW, fullH, luma, chroma, colour.build())
    }

    fun resolve(pageId: Long?, image: BufferedImage): PageResolution {
        val active = rules.get().entries.filter { it.pageId == null || it.pageId == pageId }
        if (active.isEmpty()) return PageResolution.Visible
        return HiddenImageMatcher.resolve(toLuma(image, false, active.any { it.keypoints != null }), active)
    }

    fun renderMask(image: BufferedImage, mask: PageMask): BufferedImage? {
        if (mask.visibleHeight <= 0) return null
        val outType = if (image.colorModel.hasAlpha()) BufferedImage.TYPE_INT_ARGB else BufferedImage.TYPE_INT_RGB
        val output = BufferedImage(image.width, mask.visibleHeight, outType)
        val graphics = output.createGraphics()
        try {
            var dest = 0
            for (slice in mask.slices(0, mask.visibleHeight)) {
                val end = dest + slice.count()
                graphics.drawImage(image, 0, dest, image.width, end, 0, slice.first,
                    image.width, slice.last + 1, null)
                dest = end
            }
            for (patch in mask.patches) {
                val top = mask.toVisible(patch.top)
                val bottom = mask.toVisible(patch.bottom)
                if (bottom <= top) continue
                val sampleX = if (patch.left > 0) patch.left - 1 else patch.right.coerceAtMost(image.width - 1)
                val sampleY = ((patch.top + patch.bottom) / 2).coerceIn(0, image.height - 1)
                graphics.color = java.awt.Color(image.getRGB(sampleX, sampleY))
                graphics.fillRect(patch.left, top, patch.width, bottom - top)
            }
        } finally { graphics.dispose() }
        return output
    }

    fun propose(image: BufferedImage, region: SourceRegion, viewportAspect: Float): EraseProposal {
        require(viewportAspect.isFinite() && viewportAspect > 0)
        return EraseProposer.propose(toLuma(image, true, false), clamp(image, region), viewportAspect)
    }

    fun remember(image: BufferedImage, selection: SourceRegion, pageId: Long, title: String?): JsonObject? {
        val region = clamp(image, selection)
        val shape = EraseProposer.describe(toLuma(image, true, false), region) ?: return null
        val detail = if (shape.isRecognisable) {
            val src = shape.content
            var sample = 1
            while (src.width / (sample * 2) >= PageDetail.MAX_WIDTH) sample *= 2
            val row = IntArray((src.width + sample - 1) / sample)
            RuleDetail.ofRows(row.size, (src.height + sample - 1) / sample, src.width, src.height) { y ->
                for (x in row.indices) row[x] = image.getRGB(src.left + x * sample, src.top + y * sample)
                row
            }.encode()
        } else null
        fun encoded(bytes: ByteArray?) = bytes?.let { Base64.getEncoder().encodeToString(it) }
        return buildJsonObject {
            put("hash_horizontal", shape.fingerprint?.horizontal ?: 0L)
            put("hash_vertical", shape.fingerprint?.vertical ?: 0L)
            put("mean", shape.fingerprint?.mean ?: 0)
            put("aspect", shape.aspect); put("x_start", shape.xStart); put("x_end", shape.xEnd)
            put("y_start", shape.yStart); put("pad_top", shape.padTop); put("pad_bottom", shape.padBottom)
            put("removes_rows", shape.removesRows); put("manga_title", title)
            put("created_at", System.currentTimeMillis()); put("page_id", if (shape.isRecognisable) null else pageId)
            put("signature", encoded(shape.signature)); put("colour", encoded(shape.colour)); put("keypoints", encoded(detail))
        }
    }

    private fun clamp(image: BufferedImage, region: SourceRegion): SourceRegion {
        val result = SourceRegion(region.left.coerceIn(0, image.width), region.top.coerceIn(0, image.height),
            region.right.coerceIn(0, image.width), region.bottom.coerceIn(0, image.height))
        require(result.width > 0 && result.height > 0)
        return result
    }
}
