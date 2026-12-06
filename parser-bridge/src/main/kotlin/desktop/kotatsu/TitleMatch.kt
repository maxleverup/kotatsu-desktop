// parser-bridge/src/main/kotlin/desktop/kotatsu/TitleMatch.kt — Kotlin / JVM 17 / Windows
package desktop.kotatsu

import java.text.Normalizer
import java.util.Locale

private val marks = Regex("\\p{M}+")
private val separators = Regex("[^\\p{L}\\p{N}]+")
private fun titleKey(value: String) = separators.replace(value.lowercase(Locale.ROOT), " ").trim()
private fun foldedTitle(value: String) = titleKey(marks.replace(Normalizer.normalize(value, Normalizer.Form.NFD), "").replace('đ', 'd').replace('Đ', 'D'))

internal fun titleMatch(left: String, right: String): Double {
    val a = foldedTitle(left)
    val b = foldedTitle(right)
    if (a.isEmpty() || b.isEmpty()) return 0.0
    if (titleKey(left) == titleKey(right)) return 1.0
    if (a == b) return 0.98
    val shorter = minOf(a.length, b.length)
    if (shorter >= 7 && (" $a ".contains(" $b ") || " $b ".contains(" $a "))) {
        return 0.58 + 0.25 * shorter / maxOf(a.length, b.length)
    }
    fun overlap(x: Set<String>, y: Set<String>) = 2.0 * x.intersect(y).size / (x.size + y.size).coerceAtLeast(1)
    val tokens = overlap(a.split(' ').toSet(), b.split(' ').toSet())
    val pairs = overlap(a.windowed(2).toSet(), b.windowed(2).toSet())
    return (0.5 * tokens + 0.5 * pairs) * 0.85
}
