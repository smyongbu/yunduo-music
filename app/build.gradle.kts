import java.security.MessageDigest
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.io.FileInputStream
import java.util.Properties

plugins {
    alias(libs.plugins.application)
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.ksp)
    alias(libs.plugins.room)
    alias(libs.plugins.hilt)
    alias(libs.plugins.compose.compiler)

}

fun readProperties(file: File): Properties {
    val properties = Properties()
    var stream: FileInputStream? = null
    try {
        stream = FileInputStream(file)
        properties.load(stream)
    } catch (throwable: Throwable) {
        logger.warn("Fail to read properties from file $file: $throwable")
    } finally {
        stream?.close()
    }
    return properties
}

val properties = readProperties(rootProject.file("local.properties"))

kotlin {
    compilerOptions {
        freeCompilerArgs.addAll(listOf("-module-name", "remix.myplayer"))
    }
}

android {
    namespace = "remix.myplayer"
    sourceSets["main"].assets.srcDir(rootProject.file("web"))
    sourceSets["main"].kotlin.srcDir(rootProject.file("third-party/taglib/src/main/java"))

    compileSdk = 36
    ndkVersion = "28.2.13676358"
    packaging { jniLibs { pickFirsts += "**/libsherpa-onnx-c-api.so" } }

    defaultConfig {
        applicationId = "xyz.karaoke.music"
        minSdk = 21
        targetSdk = 36

        versionCode = 12
        versionName = "0.2.10"

        vectorDrawables.useSupportLibrary = true

        buildConfigField(
            "String",
            "LASTFM_API_KEY",
            "\"${properties.getProperty("LASTFM_API_KEY")}\""
        )
        buildConfigField(
            "String",
            "GOOGLE_PLAY_LICENSE_KEY",
            "\"${properties.getProperty("GOOGLE_PLAY_LICENSE_KEY")}\""
        )
//        buildConfigField(
//            "String",
//            "GITHUB_SHA",
//            "\"${System.getenv("GITHUB_SHA")}\""
//        )

        ndk {
            abiFilters += listOf(
                "armeabi-v7a",
                "arm64-v8a",
//                "x86",
                "x86_64"
            )
        }
    }

    androidResources {
        localeFilters += listOf(
            "en",
            "ja",
            "ja-rJP",
            "zh",
            "zh-rCN",
            "zh-rHK",
            "zh-rTW"
        )
    }

    buildTypes {
        debug {
            signingConfig = null
            isDebuggable = true
            isMinifyEnabled = false

            applicationIdSuffix = ".debug"
            versionNameSuffix = "-DEBUG"
        }

        release {
            signingConfig = null
            isDebuggable = false
            isMinifyEnabled = true
            isShrinkResources = true
            setProguardFiles(
                listOf(
                    getDefaultProguardFile("proguard-android-optimize.txt"),
                    "proguard-rules.pro"
                )
            )
        }
    }

    sourceSets["main"].jniLibs.setSrcDirs(listOf(layout.buildDirectory.dir("generated/packaged-native-libs").get().asFile))

    flavorDimensions += "distribution"
    productFlavors {
        create("normal") {
            dimension = "distribution"
            isDefault = false
            buildConfigField(
                "String",
                "BUGLY_APP_ID",
                "\"${properties.getProperty("BUGLY_APP_ID")}\""
            )
            buildConfigField("boolean", "ENABLE_UPDATE", "true")
        }
        create("foss") {
            isDefault = true
            dimension = "distribution"
            buildConfigField("boolean", "ENABLE_UPDATE", "false")
        }
        create("google") {
            dimension = "distribution"
            buildConfigField("boolean", "ENABLE_UPDATE", "false")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    lint {
        abortOnError = false
        checkReleaseBuilds = false
        disable += listOf("MissingTranslation", "InvalidPackage")
    }

    buildFeatures {
        buildConfig = true
        viewBinding = true
        compose = true
    }
    // composeOptions {
    //     kotlinCompilerExtensionVersion = "1.5.13"
    // }
    dependenciesInfo {
        includeInApk = false
    }

    dynamicFeatures += setOf(":feature_smb")

    room {
        schemaDirectory("$projectDir/schemas")
    }
}

androidComponents {
    onVariants { variant ->
        if (variant.buildType == "release") {
            val flavor = variant.productFlavors
                .firstOrNull { it.first == "distribution" }?.second
            if (flavor == "normal" || flavor == "foss") {
                val sortPrefix = when (flavor) {
                    "normal" -> "1"
                    "foss" -> "2"
                    else -> ""
                }
                if (sortPrefix.isNotEmpty()) {
                    val versionName = android.defaultConfig.versionName ?: ""
                    variant.outputs.forEach { output ->
                        output.outputFileName.set("${sortPrefix}-APlayer-v${versionName}-${flavor}-release.apk")
                    }
                }
            }
        }
    }
}


dependencies {
    testImplementation("junit:junit:4.13.2")
    implementation(libs.kotlinx.coroutines)
//    implementation(libs.kotlinx.serialization)

    implementation(libs.appcompat)
    implementation(libs.androidx.core.splashscreen)
    implementation(libs.media)
    implementation(libs.androidx.media3.exoplayer)
    implementation(files("libs/lib-decoder-ffmpeg-release.aar"))
    implementation(libs.palette.ktx)

    implementation(libs.material)

    implementation(libs.glide)
    ksp(libs.glide.ksp)
    implementation(libs.glide.compose)

    implementation(libs.retrofit)
    implementation(libs.retrofit.converter.kotlinx.serialization)

    ksp(libs.room.compiler)
    implementation(libs.room.ktx)
    implementation(libs.room.runtime)

    implementation(libs.image.cropper)
    implementation(libs.xxpermissions)
    implementation(libs.sardine.android) {
        // https://github.com/thegrizzlylabs/sardine-android/issues/70
        // 上游已经exclude了，但是不知道为什么还是会有
        // https://github.com/thegrizzlylabs/sardine-android/blob/d0af7ae8e7ee0654a763c4c6f638a5e98b1782e9/build.gradle#L46
        exclude(group = "xpp3", module = "xpp3")
    }
    implementation(libs.timber)

    debugImplementation(libs.leakcanary)

    val normalImplementation by configurations
    normalImplementation(libs.bugly)

    val googleImplementation by configurations
    googleImplementation(libs.billingclient)
    googleImplementation(libs.play.feature.delivery)
    googleImplementation(libs.play.feature.delivery.ktx)

    implementation(libs.androidx.lifecycle.runtime.ktx)
    implementation(libs.androidx.activity.compose)
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.ui)
    implementation(libs.androidx.ui.tooling.preview)
    implementation(libs.androidx.material3)
    implementation(libs.androidx.material.icons.core)
    debugImplementation(libs.androidx.ui.tooling)
    debugImplementation(libs.androidx.ui.test.manifest)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.nav)
    implementation(libs.androidx.hilt.navi.compose)
    implementation(libs.reorderable)
    implementation(libs.kotlinx.serialization)
    implementation(libs.androidx.work.runtime.ktx)

    implementation(libs.hilt.android)
    ksp(libs.hilt.android.compiler)

    implementation(libs.androidx.profileinstaller)


}

// 上传mapping文件
if (properties.getProperty("BUGLY_UPLOAD") == "1") {
    val uploadMapping by tasks.registering(Exec::class) {
        description = "upload bugly"
        val jarFile = File(properties.getProperty("BUGLY_JAR") ?: "")
        if (!jarFile.exists()) {
            logger.warn("jarFile: ${jarFile.absolutePath} don't exist")
            return@registering
        }

        val appId = properties.getProperty("BUGLY_APP_ID")
        val appKey = properties.getProperty("BUGLY_APP_KEY")
        if (appId.isNullOrEmpty() || appKey.isNullOrEmpty()) {
            logger.warn("appId or appKey for bugly is invalid")
            return@registering
        }

        val mappingFile =
            file("${project.layout.buildDirectory.asFile.get()}/outputs/mapping/normalRelease/mapping.txt")
        val args = listOf(
            "-appid",
            appId,
            "-appkey",
            appKey,
            "-bundleid",
            android.defaultConfig.applicationId ?: "",
            "-version",
            android.defaultConfig.versionName ?: "",
            "-buildNo",
            (android.defaultConfig.versionCode ?: 0).toString(),
            "-platform",
            "Android",
            "-inputMapping",
            mappingFile.absolutePath
        )

        commandLine = listOf("java", "-jar", jarFile.absolutePath) + args
        standardOutput = System.out
        errorOutput = System.out
    }

    tasks.whenTaskAdded {
        if (name == "assembleNormalRelease") {
            finalizedBy(uploadMapping)
        }
    }
}

// 用户明确要求：两套分离模型随安装包提供，规范权重保持在仓库外。
val bundledSeparationAssets = layout.buildDirectory.dir("generated/bundled-separation-models")
val sharedModelRoot = providers.gradleProperty("sharedModelRoot").orElse(rootProject.file("../../../共享模型仓库").path)
val prepareBundledSeparationModels by tasks.registering {
    inputs.file(rootProject.file("web/app/separation-model.json"))
    outputs.dir(bundledSeparationAssets)
    // 每次校验规范文件，避免缺失或损坏时沿用旧生成目录。
    outputs.upToDateWhen { false }
    val catalogFile = rootProject.file("web/app/separation-model.json")
    val modelRootValue = sharedModelRoot.get()
    val outputDirectory = bundledSeparationAssets.get()
    doLast {
        val catalog = groovy.json.JsonSlurper().parse(catalogFile) as Map<*, *>
        val models = catalog["models"] as List<Map<String, Any>>
        for (model in models) {
            if (model["bundled"] == false) continue
            for (file in model["files"] as List<Map<String, Any>>) {
                val source = File(modelRootValue, "${model["relativeDirectory"]}/${file["path"]}")
                check(source.isFile && source.length() == (file["bytes"] as Number).toLong()) { "内置模型规范文件缺失或大小不匹配：${model["id"]}" }
                val sha = MessageDigest.getInstance("SHA-256")
                source.inputStream().buffered().use { input -> val bytes = ByteArray(131072); while(true) { val n=input.read(bytes); if(n<0)break; sha.update(bytes,0,n) } }
                check(sha.digest().joinToString("") { "%02x".format(it) } == file["sha256"]) { "内置模型SHA-256不匹配：${model["id"]}" }
                val destination = outputDirectory.file("separation-models/${model["id"]}/${model["version"]}/${file["path"]}").asFile
                destination.parentFile.mkdirs()
                val part = File(destination.parentFile,destination.name+".part")
                source.copyTo(part,overwrite=true)
                Files.move(part.toPath(),destination.toPath(),StandardCopyOption.REPLACE_EXISTING)
            }
        }
    }
}
android.sourceSets["main"].assets.srcDir(bundledSeparationAssets.get().asFile)
tasks.named("preBuild").configure { dependsOn(prepareBundledSeparationModels) }

// ndk-build直接产生打包目录，避免Windows中文路径在AGP原生输出解析中损坏。
val buildNativeAudio by tasks.registering(Exec::class) {
    dependsOn("prepareBundledSeparationModels")
    inputs.dir("src/main/cpp")
    inputs.dir(rootProject.file("third-party/taglib/src/main/cpp"))
    inputs.dir("src/main/jniLibs")
    outputs.dir(layout.buildDirectory.dir("generated/native-libs"))
    val sdkRoot = properties.getProperty("sdk.dir") ?: System.getenv("ANDROID_HOME") ?: error("请配置Android SDK")
    val ndkRoot = File(sdkRoot,"ndk/28.2.13676358")
    val executable = File(ndkRoot, if(System.getProperty("os.name").startsWith("Windows")) "ndk-build.cmd" else "ndk-build")
    environment("PYTHONUTF8","1")
    commandLine(executable.absolutePath, "NDK_PROJECT_PATH=null",
        "APP_BUILD_SCRIPT=${file("src/main/cpp/Android.mk").absolutePath}",
        "NDK_APPLICATION_MK=${file("src/main/cpp/Application.mk").absolutePath}",
        "NDK_OUT=${layout.buildDirectory.dir("native-obj").get().asFile.absolutePath}",
        "NDK_LIBS_OUT=${layout.buildDirectory.dir("generated/native-libs").get().asFile.absolutePath}",
        "APP_ABI=armeabi-v7a arm64-v8a x86_64", "APP_PLATFORM=android-21", "NDK_DEBUG=1", "-j4")
}
val collectNativeAudio by tasks.registering(Sync::class) {
    dependsOn(buildNativeAudio)
    from(layout.buildDirectory.dir("generated/native-libs"))
    into(layout.buildDirectory.dir("generated/packaged-native-libs"))
}
tasks.named("preBuild").configure { dependsOn(collectNativeAudio) }
// 本机Gradle测试worker在中文路径下无法加载测试类，使用短类路径直接运行同一组JUnit。
tasks.register<JavaExec>("verifyAudioMath") {
    dependsOn("compileFossDebugUnitTestKotlin")
    mainClass.set("org.junit.runner.JUnitCore")
    args("remix.myplayer.karaoke.AudioMathTest", "remix.myplayer.karaoke.KaraokeNoteScoreTest")
    classpath = configurations.getByName("fossDebugUnitTestRuntimeClasspath").filter {
        it.name.startsWith("junit-") || it.name.startsWith("hamcrest-core-") || it.name.startsWith("kotlin-stdlib-")
    } + files(layout.buildDirectory.dir("intermediates/built_in_kotlinc/fossDebug/compileFossDebugKotlin/classes"),
        layout.buildDirectory.dir("intermediates/built_in_kotlinc/fossDebugUnitTest/compileFossDebugUnitTestKotlin/classes"))
}
