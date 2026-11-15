pluginManagement {
    repositories {
        google {
            content {
                includeGroupByRegex("com\\.android.*")
                includeGroupByRegex("com\\.google.*")
                includeGroupByRegex("androidx.*")
            }
        }
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        maven("https://maven-central.storage-download.googleapis.com/maven2") {
            content { includeGroup("junit"); includeGroup("org.hamcrest") }
        }
        mavenCentral()
        maven(url = "https://jitpack.io")
    }
}

rootProject.name = "KaraokeMusic"
include(":app")

include(":feature_smb")
