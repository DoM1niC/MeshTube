package eu.dns3.meshtube;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Eigene Plugins VOR super.onCreate registrieren (Capacitor-Konvention)
        registerPlugin(MeshTubeBridge.class);
        super.onCreate(savedInstanceState);
    }
}
