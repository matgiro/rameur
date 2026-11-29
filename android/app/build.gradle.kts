plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "fr.rameur.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "fr.rameur.app"
        minSdk = 26
        targetSdk = 34
        // Chaque construction GitHub augmente le numéro : la tablette accepte la mise à jour
        versionCode = (System.getenv("GITHUB_RUN_NUMBER") ?: "1").toInt()
        versionName = "1.0." + (System.getenv("GITHUB_RUN_NUMBER") ?: "0")
    }

    // Clé fixe incluse dans le projet : toutes les versions ont la même signature (usage personnel)
    signingConfigs {
        create("rameur") {
            storeFile = file("../keystore/rameur.jks")
            storePassword = "rameur-app"
            keyAlias = "rameur"
            keyPassword = "rameur-app"
        }
    }

    buildTypes {
        getByName("debug") { signingConfig = signingConfigs.getByName("rameur") }
        getByName("release") {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("rameur")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }

    lint {
        abortOnError = false
        checkReleaseBuilds = false
    }
}
