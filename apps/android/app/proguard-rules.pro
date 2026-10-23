# kotlinx.serialization: generierte Serializer der @Serializable-Klassen behalten.
-keepclassmembers @kotlinx.serialization.Serializable class ** {
    *** Companion;
    kotlinx.serialization.KSerializer serializer(...);
}
-keepclasseswithmembers class ** {
    kotlinx.serialization.KSerializer serializer(...);
}

# OkHttp bringt eigene Regeln mit; optionale Plattform-Klassen fehlen auf Android.
-dontwarn org.conscrypt.**
-dontwarn org.bouncycastle.**
-dontwarn org.openjsse.**

# Release ohne Debug-Logs: Log.v und Log.d fallen weg (Info, Warnungen und Fehler bleiben).
-assumenosideeffects class android.util.Log {
    public static int v(...);
    public static int d(...);
}

# WebRTC (Livestreaming): Der native Teil ruft Java-Klassen, -Methoden und -Felder über JNI beim Namen auf
# (@CalledByNative, Observer-Schnittstellen, Encoder-/Decoder-Fabriken). R8 sieht diese Aufrufe nicht und würde sie
# entfernen oder umbenennen; das Paket bringt selbst keine Regeln mit. Dazu gehört auch org.jni_zero (Chromiums
# JNI-Generator, ab libwebrtc ~M120): JNI_OnLoad sucht org.jni_zero.JniInit beim Namen – fehlt sie, stürzt die App
# beim ersten Laden der Bibliothek nativ ab (SIGILL), und zwar NUR im Release-Build.
-keep class org.webrtc.** { *; }
-keep class org.jni_zero.** { *; }
-dontwarn org.webrtc.**
-dontwarn org.jni_zero.**
