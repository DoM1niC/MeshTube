package eu.dns3.meshtube;

import android.app.PictureInPictureParams;
import android.content.pm.ActivityInfo;
import android.content.res.Configuration;
import android.os.Build;
import android.os.Bundle;
import android.util.Rational;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Eigene Plugins VOR super.onCreate registrieren (Capacitor-Konvention)
        registerPlugin(MeshTubeBridge.class);
        super.onCreate(savedInstanceState);
        // Handys (< 600dp): Hochformat als Standard (YouTube-Verhalten, nur das
        // Video-Vollbild dreht per Plugin). Tablets (>= 600dp): frei drehbar.
        boolean tablet = getResources().getConfiguration().smallestScreenWidthDp >= 600;
        setRequestedOrientation(tablet
                ? ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
                : ActivityInfo.SCREEN_ORIENTATION_PORTRAIT);
    }

    // Home-Geste bei laufendem Video → automatisch ins Picture-in-Picture-Fenster
    // (die Web-Schicht meldet über MeshTubeBridge.setPipEnabled, ob etwas läuft).
    @Override
    public void onUserLeaveHint() {
        super.onUserLeaveHint();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && MeshTubeBridge.isPipAllowed()) {
            try {
                enterPictureInPictureMode(buildPipParams());
            } catch (IllegalStateException | IllegalArgumentException e) {
                // PiP nicht möglich (z. B. in den Systemeinstellungen deaktiviert) → ignorieren
            }
        }
    }

    private PictureInPictureParams buildPipParams() {
        Rational ratio = clampRatio(MeshTubeBridge.pipAspectWidth(), MeshTubeBridge.pipAspectHeight());
        return new PictureInPictureParams.Builder().setAspectRatio(ratio).build();
    }

    // Android akzeptiert Seitenverhältnisse zwischen 1:2.39 und 2.39:1 — extreme
    // Werte (Hochformat-Shorts) auf das Erlaubte begrenzen.
    private Rational clampRatio(int w, int h) {
        if (w <= 0 || h <= 0) return new Rational(16, 9);
        double value = (double) w / (double) h;
        if (value > 2.39) return new Rational(239, 100);
        if (value < 1.0 / 2.39) return new Rational(100, 239);
        return new Rational(w, h);
    }

    @Override
    public void onPictureInPictureModeChanged(boolean isInPictureInPictureMode, Configuration newConfig) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig);
        // Web-Schicht informieren → Chrome (Topbar/Nav) ausblenden, nur Video zeigen
        MeshTubeBridge.notifyPipChanged(isInPictureInPictureMode);
    }
}
