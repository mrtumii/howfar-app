// Android release build config — Howfar
// Gradle Kotlin DSL. Trimmed to the parts that matter for a store upload.

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "ng.howfar.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "ng.howfar.app"      // FIXED — matches the iOS bundle ID
        minSdk = 24                          // Android 7.0: what the market carries
        targetSdk = 35
        versionCode = 118
        versionName = "1.0.0"

        // Locales shipped: the app's language switcher covers these four.
        resourceConfigurations += setOf("en", "ha", "yo", "ig")
    }

    signingConfigs {
        create("release") {
            // Upload key only. Play App Signing holds the real app-signing key,
            // so a lost upload key is recoverable and never strands users.
            storeFile = file(System.getenv("UPLOAD_KEYSTORE") ?: "upload.jks")
            storePassword = System.getenv("UPLOAD_KEY_PASSWORD")
            keyAlias = "howfar-upload"
            keyPassword = System.getenv("UPLOAD_KEY_PASSWORD")
        }
    }

    buildTypes {
        release {
            signingConfig = signingConfigs.getByName("release")
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
            // API base is injected, never hardcoded — going live is a config
            // rotation, not a rebuild.
            manifestPlaceholders["API_BASE"] =
                System.getenv("API_BASE") ?: "https://api.sandbox.howfar.com.ng"
            ndk { debugSymbolLevel = "FULL" }   // native crash symbols for Play
        }
        debug {
            applicationIdSuffix = ".debug"      // side-by-side with release
            isMinifyEnabled = false
        }
    }

    bundle {
        language { enableSplit = false }        // keep all 4 locales in one install
        density  { enableSplit = true }
        abi      { enableSplit = true }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }

    packaging {
        resources.excludes += setOf("META-INF/*.kotlin_module", "**/*.proto")
    }
}

dependencies {
    implementation("androidx.biometric:biometric:1.2.0-alpha05")   // PIN alternative
    implementation("com.google.android.play:integrity:1.4.0")      // transfer attest
    implementation("com.google.android.gms:play-services-location:21.3.0")
}
