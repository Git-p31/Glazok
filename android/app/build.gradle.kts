plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Номер сборки приходит из CI (GitHub run number); локально — 1.
val buildNumber = (System.getenv("BUILD") ?: "1").toInt()

android {
    namespace = "app.glazok.camera"
    compileSdk = 35

    defaultConfig {
        applicationId = "app.glazok.camera"
        minSdk = 24
        targetSdk = 35
        versionCode = buildNumber
        versionName = System.getenv("VERSION") ?: "1.0.$buildNumber"
    }

    signingConfigs {
        // Постоянный ключ: обновления ставятся поверх старой версии без удаления.
        // Можно заменить своим через секреты ANDROID_KEYSTORE_* (см. android/README.md).
        create("release") {
            storeFile = file(System.getenv("ANDROID_KEYSTORE_FILE") ?: "../glazok.p12")
            storeType = "pkcs12"
            storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD") ?: "glazok123"
            keyAlias = System.getenv("ANDROID_KEY_ALIAS") ?: "glazok"
            keyPassword = System.getenv("ANDROID_KEY_PASSWORD") ?: "glazok123"
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("release")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.webkit:webkit:1.12.1")
}
