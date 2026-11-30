plugins {
    id("com.android.application")
}

/** A Firebase setting from gradle.properties, -P… or OPENBOT_FCM_<NAME>; empty means no push. */
fun fcm(name: String): String =
    (findProperty("openbot.fcm.$name") as String?) ?: System.getenv("OPENBOT_FCM_" + name.replace(Regex("([A-Z])"), "_$1").uppercase()) ?: ""

/** Release signing from the environment (the release workflow sets these when the keystore secret exists). */
val keystore: String? = System.getenv("OPENBOT_KEYSTORE")?.takeIf { file(it).exists() }

android {
    namespace = "dev.openbot.android"
    // androidx.core 1.19 needs API 37 to compile against; the app still targets 36.
    compileSdk = 37

    defaultConfig {
        applicationId = "dev.openbot.android"
        minSdk = 26
        targetSdk = 36
        // The release workflow passes the tag's version.
        versionCode = (findProperty("openbot.versionCode") as String?)?.toInt() ?: 1
        versionName = (findProperty("openbot.version") as String?) ?: "0.1.0"
        buildConfigField("String", "FCM_PROJECT_ID", "\"${fcm("projectId")}\"")
        buildConfigField("String", "FCM_APP_ID", "\"${fcm("appId")}\"")
        buildConfigField("String", "FCM_API_KEY", "\"${fcm("apiKey")}\"")
        buildConfigField("String", "FCM_SENDER_ID", "\"${fcm("senderId")}\"")
    }

    signingConfigs {
        if (keystore != null) {
            create("release") {
                storeFile = file(keystore)
                storePassword = System.getenv("OPENBOT_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("OPENBOT_KEY_ALIAS")
                keyPassword = System.getenv("OPENBOT_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            // Unsigned without a keystore (the APK then needs signing before it installs).
            if (keystore != null) signingConfig = signingConfigs.getByName("release")
        }
    }

    buildFeatures {
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation("androidx.appcompat:appcompat:1.8.0")
    implementation("androidx.core:core-ktx:1.19.1")
    implementation("androidx.webkit:webkit:1.18.0")
    implementation("androidx.biometric:biometric:1.1.0")
    implementation("com.google.firebase:firebase-messaging:26.0.2")
}
