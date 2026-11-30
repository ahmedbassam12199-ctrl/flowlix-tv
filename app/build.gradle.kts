plugins {
    id("com.android.application")
}

android {
    namespace = "studio.flowlix.tv"
    compileSdk = 34

    defaultConfig {
        applicationId = "studio.flowlix.tv"
        minSdk = 21
        targetSdk = 34
        versionCode = 1
        versionName = "1.0"
    }

    signingConfigs {
        create("flowlix") {
            storeFile = file("flowlix.keystore")
            storePassword = "flowlixtv"
            keyAlias = "flowlix"
            keyPassword = "flowlixtv"
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("flowlix")
        }
        debug {
            signingConfig = signingConfigs.getByName("flowlix")
        }
    }

    lint {
        abortOnError = false
        checkReleaseBuilds = false
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }
}

dependencies {
    val media3 = "1.3.1"
    implementation("androidx.media3:media3-exoplayer:$media3")
    implementation("androidx.media3:media3-exoplayer-hls:$media3")
    implementation("androidx.media3:media3-ui:$media3")
    implementation("androidx.annotation:annotation:1.8.0")
    implementation("androidx.annotation:annotation-experimental:1.4.1")
}
