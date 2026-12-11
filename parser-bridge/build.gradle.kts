// parser-bridge/build.gradle.kts — Kotlin / Gradle 8.13 / JVM 17
plugins {
    kotlin("jvm") version "2.2.10"
    kotlin("plugin.serialization") version "2.2.10"
    id("com.gradleup.shadow") version "8.3.6"
    application
}
repositories {
    mavenCentral()
    google()
    maven("https://jitpack.io") { content { includeGroup("com.github.clquwu") } }
}
dependencies {
    implementation(
        files("../android-kotatsu-redo/kotatsu-parsers-redo/build/libs/kotatsu-parsers-1.0.jar"),
    )
    implementation("org.json:json:20240303")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-core-jvm:1.10.2")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.9.0")
    implementation("com.squareup.okhttp3:okhttp-jvm:5.1.0")
    implementation("com.squareup.okio:okio-jvm:3.16.0")
    implementation("org.jsoup:jsoup:1.21.2")
    implementation("androidx.collection:collection-jvm:1.5.0")
    implementation("com.twelvemonkeys.imageio:imageio-webp:3.12.0")
    implementation("com.twelvemonkeys.imageio:imageio-jpeg:3.12.0")
    testImplementation(kotlin("test-junit5"))
    testRuntimeOnly("org.junit.platform:junit-platform-launcher:1.10.3")
}
kotlin {
    jvmToolchain(17)
    compilerOptions {
        optIn.addAll("org.koitharu.kotatsu.parsers.InternalParsersApi", "org.koitharu.kotatsu.parsers.DirectParsersAccess")
    }
}
application { mainClass.set("desktop.kotatsu.BridgeServerKt") }
tasks.test { useJUnitPlatform() }
tasks.shadowJar {
    archiveFileName.set("kotatsu-parser-bridge-v34.jar")
    duplicatesStrategy = DuplicatesStrategy.EXCLUDE
    mergeServiceFiles()
}
