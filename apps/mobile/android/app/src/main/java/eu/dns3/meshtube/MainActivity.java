package eu.dns3.meshtube;

import android.content.pm.ActivityInfo;
import android.os.Bundle;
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
}
