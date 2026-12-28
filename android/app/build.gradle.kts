plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Like the Rust agent: build number = commit time, commit hash, and an
// optional baked-in production server (RDESK_PROD_SIGNAL_URL, https:// or wss://).
fun env(name: String) = System.getenv(name)?.takeIf { it.isNotBlank() }
val tabdoorBuild = env("RDESK_BUILD")?.toLongOrNull() ?: 0L
val prodServer = env("RDESK_PROD_SIGNAL_URL")?.replaceFirst("wss://", "https://")?.replaceFirst("ws://", "http://") ?: ""

android {
    namespace = "com.tabdoor.agent"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.tabdoor.agent"
        minSdk = 26
        targetSdk = 34
        // Build number as versionCode so nightly builds install over each other.
        versionCode = if (tabdoorBuild > 0) (tabdoorBuild / 60).toInt() else 1
        versionName = "0.1.0"
        buildConfigField("long", "RDESK_BUILD", "${tabdoorBuild}L")
        buildConfigField("String", "RDESK_COMMIT", "\"${env("RDESK_COMMIT") ?: "dev"}\"")
        buildConfigField("String", "DEFAULT_SERVER", "\"$prodServer\"")
        ndk {
            // Phones, plus x86_64 for emulators.
            abiFilters += listOf("arm64-v8a", "armeabi-v7a", "x86_64")
        }
    }

    // Release signing from the environment (CI secrets); without it, release
    // builds are unsigned and CI publishes the debug build instead.
    val ks = env("RDESK_ANDROID_KEYSTORE")
    signingConfigs {
        if (ks != null) {
            create("release") {
                storeFile = file(ks)
                storePassword = env("RDESK_ANDROID_KEYSTORE_PASSWORD")
                keyAlias = env("RDESK_ANDROID_KEY_ALIAS") ?: "tabdoor"
                keyPassword = env("RDESK_ANDROID_KEY_PASSWORD") ?: env("RDESK_ANDROID_KEYSTORE_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            if (ks != null) signingConfig = signingConfigs.getByName("release")
        }
    }

    buildFeatures {
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    testOptions {
        unitTests.isReturnDefaultValues = true
    }

    packaging {
        resources.excludes += listOf("META-INF/versions/9/OSGI-INF/MANIFEST.MF")
    }
}

// Unit tests read the shared vectors in packages/protocol.
tasks.withType<Test>().configureEach {
    systemProperty("tabdoor.protocol", rootProject.file("../packages/protocol").absolutePath)
}

dependencies {
    implementation("io.getstream:stream-webrtc-android:1.3.10")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.7.3")
    implementation("org.bouncycastle:bcprov-jdk18on:1.80")
    testImplementation("junit:junit:4.13.2")
}
