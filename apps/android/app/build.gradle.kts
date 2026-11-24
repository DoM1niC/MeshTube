import java.util.Properties
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    // AGP 9 bringt Kotlin-Android built-in mit — kein separates kotlin-android-Plugin.
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
}

// Release-Keystore, Quellen in dieser Reihenfolge (alle gitignored bzw. nur in der CI gesetzt):
//   1. Umgebungsvariablen RELEASE_KEYSTORE_PATH, RELEASE_STORE_PASSWORD, RELEASE_KEY_ALIAS, RELEASE_KEY_PASSWORD —
//      dieselben Namen, die schon die Nightly der alten Capacitor-App benutzte,
//   2. keystore.properties (Vorlage: keystore.properties.example).
// Fehlt beides, wird der Release-Build mit dem Debug-Key signiert — installierbar, aber ohne Update in der App.
//
// Es MUSS derselbe Schlüssel sein wie bei der alten App: Nur dann installiert Android diese App als Update über die
// Capacitor-Fassung (gleiche applicationId, höherer versionCode), und die Anmeldung wird übernommen (LegacyMigration).
data class ReleaseSigning(val storeFile: File, val storePassword: String, val keyAlias: String, val keyPassword: String)

fun loadProperties(name: String) = Properties().apply {
    val file = rootProject.file(name)
    if (file.exists()) file.inputStream().use { load(it) }
}

val releaseSigning: ReleaseSigning? = run {
    val env = listOf("RELEASE_KEYSTORE_PATH", "RELEASE_STORE_PASSWORD", "RELEASE_KEY_ALIAS", "RELEASE_KEY_PASSWORD")
        .map { providers.environmentVariable(it).orNull?.trim() }
    val props = loadProperties("keystore.properties").let { p ->
        listOf("storeFile", "storePassword", "keyAlias", "keyPassword").map { p.getProperty(it)?.trim() }
    }
    listOf(env, props).firstNotNullOfOrNull { values ->
        if (values.any { it.isNullOrBlank() }) return@firstNotNullOfOrNull null
        val storeFile = rootProject.file(values[0]!!)
        if (!storeFile.exists()) {
            logger.warn("Release-Keystore $storeFile existiert nicht — Release wird mit dem Debug-Key signiert")
            return@firstNotNullOfOrNull null
        }
        ReleaseSigning(storeFile, values[1]!!, values[2]!!, values[3]!!)
    }
}

// Versionsnummer je Build. Die Nightly-CI setzt MESHTUBE_VERSION_CODE auf die Bauzeit (Minuten seit 1.1.2024 UTC) und
// MESHTUBE_VERSION_NAME auf „nightly-JJJJMMTT-HHMM“: Jeder Build ist so eine neue, größere Version — auch derselbe
// Commit noch einmal gebaut —, die das Update in der App erkennt. Die alte Capacitor-App trug versionCode 1, jede
// Nightly liegt also weit darüber. Lokal zählt git die Commits („dev-<Anzahl>“); ohne git (Quell-Archiv) gilt 2.
fun git(vararg args: String): String? = runCatching {
    providers.exec {
        commandLine("git", *args)
        isIgnoreExitValue = true
    }.standardOutput.asText.get().trim()
}.getOrNull()?.takeIf { it.isNotEmpty() }

val appVersionCode: Int = providers.environmentVariable("MESHTUBE_VERSION_CODE").orNull?.trim()?.toIntOrNull()
    ?: git("rev-list", "--count", "HEAD")?.toIntOrNull()
    ?: 2
val gitCommit: String = git("rev-parse", "--short", "HEAD")?.takeIf { it.matches(Regex("[0-9a-f]{4,40}")) } ?: ""
val appVersionName: String = providers.environmentVariable("MESHTUBE_VERSION_NAME").orNull?.trim()?.takeIf { it.isNotEmpty() }
    ?: "dev-$appVersionCode"

// Update in der App: Metadaten der neuesten Nightly (versionCode, APK-Name, Größe, SHA-256, Signatur).
val updateUrl = "https://git.3dns.eu/dom1nic/MeshTube/releases/download/nightly/meshtube-nightly.json"

// FCM (Firebase Cloud Messaging) als Ausweg, wenn kein UnifiedPush-Verteiler (ntfy) installiert ist. Die Angaben kommen
// aus app/google-services.json (in der CI aus dem Secret GOOGLE_SERVICES_JSON_BASE64). Bewusst ohne das
// Google-Services-Plugin: Es bricht den Build ab, wenn die Datei fehlt oder darin der Client für die applicationId einer
// Variante (etwa „.debug“). So baut jede Variante immer – ohne passenden Client bleiben die Felder leer, und FCM ist in
// dieser Variante schlicht nicht verfügbar. Firebase startet von Hand mit FirebaseOptions aus diesen Feldern
// (push/FcmConfig.kt): kein automatischer Start, keine Analytics.
data class FirebaseClient(val appId: String, val apiKey: String, val projectId: String, val senderId: String)

val firebaseClients: Map<String, FirebaseClient> = run {
    val file = project.file("google-services.json")
    val text = providers.fileContents(objects.fileProperty().fileValue(file)).asText.orNull ?: return@run emptyMap()
    runCatching {
        val root = groovy.json.JsonSlurper().parseText(text) as Map<*, *>
        val projectInfo = root["project_info"] as? Map<*, *> ?: emptyMap<String, Any?>()
        val projectId = projectInfo["project_id"]?.toString().orEmpty()
        val senderId = projectInfo["project_number"]?.toString().orEmpty()
        (root["client"] as? List<*>).orEmpty().mapNotNull { entry ->
            val client = entry as Map<*, *>
            val info = client["client_info"] as? Map<*, *> ?: return@mapNotNull null
            val pkg = (info["android_client_info"] as? Map<*, *>)?.get("package_name")?.toString() ?: return@mapNotNull null
            val appId = info["mobilesdk_app_id"]?.toString() ?: return@mapNotNull null
            val apiKey = ((client["api_key"] as? List<*>)?.firstOrNull() as Map<*, *>?)?.get("current_key")?.toString() ?: return@mapNotNull null
            pkg to FirebaseClient(appId, apiKey, projectId, senderId)
        }.toMap()
    }.onFailure { logger.warn("google-services.json unlesbar – FCM nicht verfügbar: ${it.message}") }
        .getOrDefault(emptyMap())
}

/** FCM-Angaben für [applicationId] als BuildConfig-Felder; leer = FCM in dieser Variante nicht verfügbar. */
fun com.android.build.api.dsl.VariantDimension.fcmFields(applicationId: String) {
    val client = firebaseClients[applicationId]
    fun field(name: String, value: String?) =
        buildConfigField("String", name, "\"${value.orEmpty().replace("\\", "\\\\").replace("\"", "\\\"")}\"")
    field("FCM_APP_ID", client?.appId)
    field("FCM_API_KEY", client?.apiKey)
    field("FCM_PROJECT_ID", client?.projectId)
    field("FCM_SENDER_ID", client?.senderId)
}

val baseApplicationId = "eu.threedns.meshtube"

android {
    namespace = "eu.threedns.meshtube"
    compileSdk {
        version = release(37) { minorApiLevel = 2 }
    }

    defaultConfig {
        // Dieselbe ID wie die alte Capacitor-App: Die native App ersetzt sie als Update.
        applicationId = baseApplicationId
        // 28 = Android 9. Die alte App lief ab 24; für 24–27 fehlen dem Update in der App die Signatur-APIs
        // (PackageInfo.signingInfo, longVersionCode), und Material You gibt es ohnehin erst ab 31.
        minSdk = 28
        targetSdk = 37
        versionCode = appVersionCode
        versionName = appVersionName

        vectorDrawables { useSupportLibrary = true }
        // WebRTC bringt große native Bibliotheken je Architektur mit (~6–15 MB). 32-Bit-x86 trägt kein aktuelles Gerät
        // mehr (Emulatoren und Chromebooks sind x86_64, Handys/TV-Boxen ARM) – weglassen spart 12 MB im universellen APK.
        ndk { abiFilters += listOf("arm64-v8a", "armeabi-v7a", "x86_64") }
        manifestPlaceholders["appLabel"] = "MeshTube"

        buildConfigField("String", "GIT_COMMIT", "\"$gitCommit\"")
        buildConfigField("String", "UPDATE_URL", "\"$updateUrl\"")
        buildConfigField("boolean", "SELF_UPDATE", "true")
        // Voreinstellung im Onboarding (die App ist instanz-agnostisch, jede MeshTube-Instanz geht).
        buildConfigField("String", "DEFAULT_INSTANCE", "\"https://meshtube.eu\"")
        fcmFields(baseApplicationId)
    }

    signingConfigs {
        releaseSigning?.let { signing ->
            create("release") {
                storeFile = signing.storeFile
                storePassword = signing.storePassword
                keyAlias = signing.keyAlias
                keyPassword = signing.keyPassword
            }
        }
    }

    buildTypes {
        // Debug-Builds sind anders signiert als die Nightly, ein Update daraus ließe sich nicht installieren: kein Update in
        // der App. Zum Testen lässt es sich mit eigener Adresse einschalten, z. B.
        // MESHTUBE_UPDATE_URL=http://10.0.2.2:8765/meshtube-nightly.json (Emulator → Rechner).
        // Eigene Paket-ID, damit Debug neben der Nightly auf demselben Handy läuft und sie nicht überschreibt.
        debug {
            applicationIdSuffix = ".debug"
            manifestPlaceholders["appLabel"] = "MeshTube Debug"
            fcmFields(baseApplicationId + applicationIdSuffix.orEmpty())
            val testUpdateUrl = providers.environmentVariable("MESHTUBE_UPDATE_URL").orNull?.trim()?.takeIf { it.isNotEmpty() }
            buildConfigField("boolean", "SELF_UPDATE", "${testUpdateUrl != null}")
            if (testUpdateUrl != null) buildConfigField("String", "UPDATE_URL", "\"$testUpdateUrl\"")
        }
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
            // Ohne Release-Keystore mit dem Debug-Key signiert, damit das APK installierbar ist.
            signingConfig = signingConfigs.findByName("release") ?: signingConfigs.getByName("debug")
            // Mit dem Debug-Key ließe sich keine Nightly darüber installieren: dann kein Update in der App.
            buildConfigField("boolean", "SELF_UPDATE", "${releaseSigning != null}")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_21
        targetCompatibility = JavaVersion.VERSION_21
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
            excludes += listOf(
                "/*.proto",
                "/google/protobuf/*.proto",
                "/kotlin/*.kotlin_builtins",
                "/kotlin/**/*.kotlin_builtins",
                "/DebugProbesKt.bin",
                "/META-INF/LICENSE*",
                "/META-INF/NOTICE*",
                "/META-INF/**/LICENSE.txt",
            )
        }
    }

    // Oberfläche auf Deutsch und Englisch (wie das Web-Frontend): Übersetzungen der Bibliotheken darauf beschränken.
    androidResources {
        localeFilters += listOf("en", "de")
    }

    testOptions { unitTests.isReturnDefaultValues = true }

    // Media3 markiert große Teile (OkHttpDataSource, ResolvingDataSource, Player-Feinheiten) als „UnstableApi“ – eine
    // Lint-Regel, kein Kotlin-Opt-in. Bewusst genutzt; Versionssprünge prüft der Build.
    lint {
        disable += "UnsafeOptInUsageError"
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_21)
        freeCompilerArgs.addAll(
            "-opt-in=androidx.compose.material3.ExperimentalMaterial3Api",
            "-opt-in=androidx.compose.material3.ExperimentalMaterial3ExpressiveApi",
            "-opt-in=androidx.compose.foundation.ExperimentalFoundationApi",
            "-opt-in=androidx.compose.foundation.layout.ExperimentalLayoutApi",
            "-opt-in=kotlinx.coroutines.ExperimentalCoroutinesApi",
            "-opt-in=kotlinx.coroutines.FlowPreview",
            "-opt-in=kotlinx.serialization.ExperimentalSerializationApi",
        )
    }
}

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.core.splashscreen)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.lifecycle.viewmodel.navigation3)
    implementation(libs.androidx.lifecycle.process)
    implementation(libs.androidx.lifecycle.service)
    implementation(libs.androidx.activity.compose)
    // Custom Tabs: OIDC-Anmeldung und „Im Browser öffnen“ (Studio, Verwaltung).
    implementation(libs.androidx.browser)

    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.ui.graphics)
    implementation(libs.androidx.compose.ui.tooling.preview)
    implementation(libs.androidx.compose.foundation)
    implementation(libs.androidx.compose.material3)
    implementation(libs.androidx.compose.material.icons.extended)

    implementation(libs.androidx.navigation3.runtime)
    implementation(libs.androidx.navigation3.ui)

    implementation(libs.androidx.datastore.preferences)

    // Wiedergabe: HLS (Runner-Ausgabe, PeerTube, Live über MediaMTX), MediaSession für Benachrichtigung,
    // Hintergrundwiedergabe und Bluetooth-Tasten, Compose-Oberfläche (PlayerSurface), Netz über OkHttp.
    implementation(libs.androidx.media3.exoplayer)
    implementation(libs.androidx.media3.exoplayer.hls)
    implementation(libs.androidx.media3.session)
    implementation(libs.androidx.media3.ui.compose)
    implementation(libs.androidx.media3.datasource.okhttp)
    implementation(libs.androidx.media3.common)

    // Uploads laufen als Arbeit im Hintergrund weiter (tus, Fortsetzen nach Netzwechsel und Neustart).
    implementation(libs.androidx.work.runtime.ktx)

    implementation(libs.kotlinx.serialization.json)
    implementation(libs.kotlinx.coroutines.android)

    implementation(libs.okhttp)
    implementation(libs.coil.compose)
    implementation(libs.coil.network.okhttp)
    // QR-Code der Anmeldung per Zahlencode (Fernseher).
    implementation(libs.zxing.core)
    // Livestreaming per WebRTC: vom Handy senden (WHIP) und Streams ohne HLS ansehen (WHEP), beides gegen MediaMTX.
    implementation(libs.webrtc)
    // UnifiedPush: der Verteiler (ntfy o. Ä.) hält die Verbindung, die App meldet sich nur an.
    implementation(libs.unifiedpush.connector)
    // Nur Firebase Messaging (zieht die nötigen Play-Dienste-Teile mit); keine Analytics, kein Plugin.
    implementation(platform(libs.firebase.bom))
    implementation(libs.firebase.messaging)
    constraints {
        // Die Play-Dienste-Teile von Firebase ziehen Fragment 1.1.0 (Lint: registerForActivityResult braucht ≥ 1.3).
        implementation(libs.androidx.fragment)
    }

    debugImplementation(libs.androidx.compose.ui.tooling)

    testImplementation(libs.junit)
    testImplementation(libs.kotlinx.coroutines.test)
}
