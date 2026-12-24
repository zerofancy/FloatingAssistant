import org.jetbrains.compose.desktop.application.dsl.TargetFormat

plugins {
    kotlin("jvm") version "2.1.21"
    kotlin("plugin.compose") version "2.1.21"
    kotlin("plugin.serialization") version "2.1.21"
    id("org.jetbrains.compose") version "1.8.2"
}

group = "com.floatingassistant"
version = "0.1.0-m0"

kotlin {
    jvmToolchain(21)
}

val universalDesktopRuntime: Configuration by configurations.creating {
    extendsFrom(configurations.runtimeClasspath.get())
    isCanBeConsumed = false
    isCanBeResolved = true
    attributes {
        attribute(Usage.USAGE_ATTRIBUTE, objects.named(Usage.JAVA_RUNTIME))
        attribute(Category.CATEGORY_ATTRIBUTE, objects.named(Category.LIBRARY))
        attribute(Attribute.of("org.jetbrains.kotlin.platform.type", String::class.java), "jvm")
        attribute(Attribute.of("ui", String::class.java), "awt")
    }
}

dependencies {
    implementation(compose.desktop.currentOs)
    implementation(compose.material3)
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.8.1")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-swing:1.10.2")
    implementation("net.java.dev.jna:jna:5.17.0")
    implementation("net.java.dev.jna:jna-platform:5.17.0")
    implementation("com.github.kwhat:jnativehook:2.2.2")

    // Extra platform Skiko runtimes for the single cross-platform Universal Uber-JAR
    universalDesktopRuntime(compose.desktop.macos_arm64)
    universalDesktopRuntime(compose.desktop.macos_x64)
    universalDesktopRuntime(compose.desktop.windows_x64)
    universalDesktopRuntime(compose.desktop.linux_x64)

    testImplementation(kotlin("test"))
    testImplementation("org.jetbrains.kotlinx:kotlinx-coroutines-test:1.10.2")
}

tasks.register<Jar>("packageUniversalUberJar") {
    group = "compose desktop"
    description = "Packages a single cross-platform Uber-JAR (macOS arm64/x64, Windows x64, Linux x64)."
    archiveBaseName.set("FloatingAssistant-universal")
    archiveVersion.set("1.0.0")
    destinationDirectory.set(layout.buildDirectory.dir("compose/jars"))
    duplicatesStrategy = DuplicatesStrategy.EXCLUDE
    isZip64 = true

    manifest {
        attributes["Main-Class"] = "com.floatingassistant.desktop.MainKt"
    }

    dependsOn(tasks.named("jar"))
    from(zipTree(tasks.named<Jar>("jar").get().archiveFile))
    from({
        universalDesktopRuntime.resolve().map { file ->
            if (file.isDirectory) file else zipTree(file)
        }
    }) {
        exclude("META-INF/*.SF", "META-INF/*.DSA", "META-INF/*.RSA", "META-INF/INDEX.LIST")
    }
}

tasks.test {
    useJUnitPlatform()
}

compose.desktop {
    application {
        mainClass = "com.floatingassistant.desktop.MainKt"

        jvmArgs += listOf(
            "-Dapple.awt.application.appearance=system",
            "-Dapple.awt.UIElement=true"
        )

        nativeDistributions {
            targetFormats(TargetFormat.Dmg, TargetFormat.Msi, TargetFormat.Deb)
            packageName = "FloatingAssistant"
            packageVersion = "1.0.0"
            description = "Cross-platform DSH Desktop Pet (M0 Spike)"
        }
    }
}
