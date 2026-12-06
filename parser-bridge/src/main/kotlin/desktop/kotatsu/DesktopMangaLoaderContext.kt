// parser-bridge/src/main/kotlin/desktop/kotatsu/DesktopMangaLoaderContext.kt
// Kotlin / parser host / JVM 17 / Windows
package desktop.kotatsu

import java.awt.image.BufferedImage
import java.io.ByteArrayOutputStream
import java.util.Locale
import javax.imageio.ImageIO
import okhttp3.CookieJar
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.koitharu.kotatsu.parsers.MangaLoaderContext
import org.koitharu.kotatsu.parsers.MangaParser
import org.koitharu.kotatsu.parsers.ParsersBundle
import org.koitharu.kotatsu.parsers.bitmap.Bitmap
import org.koitharu.kotatsu.parsers.bitmap.Rect
import org.koitharu.kotatsu.parsers.config.ConfigKey
import org.koitharu.kotatsu.parsers.config.MangaSourceConfig
import org.koitharu.kotatsu.parsers.core.ParsersBundleImpl
import org.koitharu.kotatsu.parsers.model.MangaSource
import org.koitharu.kotatsu.parsers.network.UserAgents

internal class ProtectedSourceException(val url: String) : RuntimeException("Source requires browser verification")

internal class DesktopMangaLoaderContext(
    override val httpClient: OkHttpClient,
    internal val domainOverrides: Map<String, String> = emptyMap(),
) : MangaLoaderContext() {
    fun withDomains(snapshot: DomainSnapshot): DesktopMangaLoaderContext =
        if (snapshot.domains == domainOverrides) this else DesktopMangaLoaderContext(httpClient, snapshot.domains)

    override val cookieJar: CookieJar get() = httpClient.cookieJar
    override val parsers: ParsersBundle get() = ParsersBundleImpl

    override fun getPreferredLocales(): List<Locale> = listOf(Locale.forLanguageTag("vi"), Locale.ENGLISH, Locale.JAPANESE)

    private object Defaults : MangaSourceConfig {
        override fun <T> get(key: ConfigKey<T>): T = key.defaultValue
    }

    override fun getConfig(source: MangaSource): MangaSourceConfig {
        val domain = domainOverrides[source.name] ?: VietnameseSourceMirrors.defaultDomains[source.name] ?: return Defaults
        return object : MangaSourceConfig {
            @Suppress("UNCHECKED_CAST")
            override fun <T> get(key: ConfigKey<T>): T = if (key is ConfigKey.Domain) domain as T else key.defaultValue
        }
    }

    override fun getDefaultUserAgent(): String = UserAgents.CHROME_MOBILE

    @Deprecated("Provide a base URL")
    override suspend fun evaluateJs(script: String): String? = throw UnsupportedOperationException("JavaScript evaluation is unavailable")
    override suspend fun evaluateJs(baseUrl: String, script: String, timeout: Long): String? =
        throw UnsupportedOperationException("JavaScript evaluation is unavailable")
    override fun requestBrowserAction(parser: MangaParser, url: String): Nothing = throw ProtectedSourceException(url)
    override fun requestCloudflareVerification(parser: MangaParser, url: String): Nothing = throw ProtectedSourceException(url)

    override fun createBitmap(width: Int, height: Int): Bitmap {
        require(width > 0 && height > 0 && width.toLong() * height <= 80_000_000L) { "Invalid bitmap dimensions" }
        return DesktopBitmap(BufferedImage(width, height, BufferedImage.TYPE_INT_ARGB))
    }

    override fun redrawImageResponse(response: Response, redraw: (Bitmap) -> Bitmap): Response = response.use {
        val body = requireNotNull(it.body)
        val bitmap = ImageIO.createImageInputStream(body.byteStream()).use { input ->
            requireNotNull(input) { "Unable to open image" }
            val reader = ImageIO.getImageReaders(input).asSequence().firstOrNull() ?: error("Unsupported image format")
            try {
                reader.input = input
                require(reader.getWidth(0).toLong() * reader.getHeight(0) <= 80_000_000L) { "Image too large" }
                DesktopBitmap(reader.read(0))
            } finally { reader.dispose() }
        }
        val result = redraw(bitmap) as DesktopBitmap
        val outImg = if (result.image.type == BufferedImage.TYPE_INT_RGB) result.image else {
            BufferedImage(result.image.width, result.image.height, BufferedImage.TYPE_INT_RGB).also { dst ->
                val g = dst.createGraphics()
                try {
                    if (result.image.colorModel.hasAlpha()) {
                        g.color = java.awt.Color.WHITE
                        g.fillRect(0, 0, dst.width, dst.height)
                    }
                    g.drawImage(result.image, 0, 0, null)
                } finally { g.dispose() }
            }
        }
        var mime = "image/jpeg"
        val bytes = ByteArrayOutputStream().use { output ->
            val writer = ImageIO.getImageWritersByFormatName("jpeg").asSequence().firstOrNull()
            if (writer != null) {
                try {
                    javax.imageio.stream.MemoryCacheImageOutputStream(output).use { imgOut ->
                        val param = writer.defaultWriteParam.apply {
                            if (canWriteCompressed()) {
                                compressionMode = javax.imageio.ImageWriteParam.MODE_EXPLICIT
                                compressionQuality = 0.92f
                            }
                        }
                        writer.output = imgOut
                        writer.write(null, javax.imageio.IIOImage(outImg, null, null), param)
                        imgOut.flush()
                    }
                } finally { writer.dispose() }
            } else {
                mime = "image/png"
                check(ImageIO.write(result.image, "png", output))
            }
            output.toByteArray()
        }
        it.newBuilder().removeHeader("Content-Encoding").header("Content-Type", mime)
            .header("Content-Length", bytes.size.toString()).body(bytes.toResponseBody(mime.toMediaType())).build()
    }
}

private class DesktopBitmap(val image: BufferedImage) : Bitmap {
    override val width: Int get() = image.width
    override val height: Int get() = image.height
    override fun drawBitmap(bitmap: Bitmap, src: Rect, dst: Rect) {
        val graphics = image.createGraphics()
        try {
            graphics.drawImage((bitmap as DesktopBitmap).image, dst.left, dst.top, dst.right, dst.bottom,
                src.left, src.top, src.right, src.bottom, null)
        } finally { graphics.dispose() }
    }
}
