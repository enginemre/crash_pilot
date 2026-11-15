plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("com.google.gms.google-services")
    id("com.google.firebase.crashlytics")
}

android {
    namespace = "com.example.crashpilot"
    compileSdk = 34

    buildTypes {
        release {
            isMinifyEnabled = true
        }
    }

    flavorDimensions += "env"
    productFlavors {
        create("prod") { dimension = "env" }
        create("staging") { dimension = "env" }
    }
}
