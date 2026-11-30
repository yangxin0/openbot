plugins {
    id("com.android.application")
}

/** A Firebase setting from gradle.properties (or -P…); empty means no push. */
fun fcm(name: String): String = (findProperty("openbot.fcm.$name") as String?) ?: ""

android {
    namespace = "dev.openbot.android"
    // androidx.core 1.19 needs API 37 to compile against; the app still targets 36.
    compileSdk = 37

    defaultConfig {
        applicationId = "dev.openbot.android"
        minSdk = 26
        targetSdk = 36
        versionCode = 1
        versionName = "0.1.0"
        buildConfigField("String", "FCM_PROJECT_ID", "\"${fcm("projectId")}\"")
        buildConfigField("String", "FCM_APP_ID", "\"${fcm("appId")}\"")
        buildConfigField("String", "FCM_API_KEY", "\"${fcm("apiKey")}\"")
        buildConfigField("String", "FCM_SENDER_ID", "\"${fcm("senderId")}\"")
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
