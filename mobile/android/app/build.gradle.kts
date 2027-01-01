import groovy.json.JsonSlurper
import java.util.Base64

plugins {
    id("com.android.application")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
}

val stagingClient = providers.gradleProperty("dart-defines").orNull.orEmpty()
    .split(",").filter { it.isNotBlank() }.map { String(Base64.getDecoder().decode(it)) }
    .contains("POINT_ENVIRONMENT=staging")

android {
    namespace = "com.point.point"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = flutter.ndkVersion
    buildFeatures {
        resValues = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    defaultConfig {
        // TODO: Specify your own unique Application ID (https://developer.android.com/studio/build/application-id.html).
        applicationId = if (stagingClient) "com.point.point.staging" else "com.point.point"
        manifestPlaceholders["appLabel"] = if (stagingClient) "Cobrario Staging" else "Cobrario"
        manifestPlaceholders["linkScheme"] = if (stagingClient) "point-staging" else "point"
        // Native FCM can start before Dart after the OS stops the process.
        // Only public app identifiers are packaged. Never include a service key.
        providers.environmentVariable("POINT_FCM_ANDROID").orNull?.takeIf { it.isNotBlank() }?.let {
            val app = JsonSlurper().parseText(it) as Map<*, *>
            mapOf("google_app_id" to "appId", "google_api_key" to "apiKey",
                "gcm_defaultSenderId" to "messagingSenderId", "project_id" to "projectId").forEach { (key, field) ->
                val value = app[field] as String
                require(Regex("[A-Za-z0-9:_-]+").matches(value))
                resValue("string", key, value)
            }
        }
        // You can update the following values to match your application needs.
        // For more information, see: https://flutter.dev/to/review-gradle-config.
        minSdk = flutter.minSdkVersion
        targetSdk = flutter.targetSdkVersion
        // Uses the version code from pubspec.yaml. When using split APKs, 1000 * ABI_VERSION
        // is added automatically by Flutter. (https://developer.android.com/studio/build/configure-apk-splits#configure-APK-versions)
        // You can force using the value of versionCode by specifying the `-P force-version-code-ignoring-abi=true`
        // flag during build.
        versionCode = flutter.versionCode
        versionName = flutter.versionName
    }

    buildTypes {
        release {
            // Distribution signing is supplied by the release environment.
            signingConfig = null
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
    }
}

flutter {
    source = "../.."
}
