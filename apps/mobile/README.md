# @meshtube/mobile

Capacitor-8-App für MeshTube (Android zuerst; iOS vorbereitet, aber noch nicht
generiert). Ausführliche Doku: [`docs/mobile.md`](../../docs/mobile.md).

## Struktur

```
capacitor.config.ts   appId eu.dns3.meshtube, webDir ../web/build-app,
                      auskommentierter Live-Reload-Block (http://10.4.0.2:5173)
android/              generiertes Nativprojekt (eingecheckt) mit unseren Anpassungen:
  …/AndroidManifest.xml          Permissions (INTERNET, ACCESS_LOCAL_NETWORK,
                                 POST_NOTIFICATIONS, FOREGROUND_SERVICE[_DATA_SYNC]),
                                 Deep-Link meshtube://auth, Services
  …/res/xml/network_security_config.xml   Klartext NUR für 10.4.0.2 + localhost
  …/java/eu/dns3/meshtube/
      MeshTubeBridge.kt          Capacitor-Plugin: Push-Registrierung, Upload-FGS,
                                 Events an die WebView
      MeshTubePushService.kt     UnifiedPush-Connector-3.x-Service (+ Notifications)
      UploadForegroundService.kt Foreground-Service (dataSync) für Uploads
      PushStore.kt               persistierter Push-Endpoint
src/bridge.ts         typisierter Plugin-Zugriff + Event-Vertrag (Doku für die SPA)
scripts/generate-icons.mjs   Icons/Splash aus dem MeshTube-Logo (sharp)
```

## Wichtigste Befehle

```bash
pnpm app:sync                 # (Root) Web-SPA bauen + cap sync android
pnpm app:run                  # (Root) auf Gerät bauen/installieren
npx cap sync android          # nur Assets/Plugins syncen (in apps/mobile)
pnpm icons                    # Icons/Splash neu generieren
```

## Event-Vertrag zur Web-Seite (Kurzfassung)

Das native Plugin feuert `CustomEvent`s ins `window` der WebView:

- `meshtube:auth-token` → `{ detail: { token } }` (Deep-Link
  `meshtube://auth/callback?token=…`)
- `meshtube:push-endpoint` → `{ detail: { endpoint | null } }` (UnifiedPush)
- `meshtube:push-open` → `{ detail: { url } }` (Tap auf Push-Notification)

Plugin-Methoden: `registerPush`, `unregisterPush`, `getPushEndpoint`,
`consumePendingAuthToken`, `startUploadForeground({ title? })`,
`stopUploadForeground`. Details + Kaltstart-Verhalten: `src/bridge.ts` und
`docs/mobile.md`.
