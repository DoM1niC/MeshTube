import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'eu.threedns.meshtube',
  appName: 'MeshTube',
  // SPA-Build aus apps/web (anderer Agent / `pnpm --filter @meshtube/web build:app`)
  webDir: '../web/build-app',
  server: {
    // http-Scheme: Die App ist instanz-agnostisch und muss auch selbstgehostete
    // Instanzen erreichen, die im LAN nur per http laufen (z. B. Dev-Server
    // http://10.4.0.2:3000). Unter https://localhost würde die WebView deren
    // Bilder/HLS als „Mixed Content" blockieren. `http://localhost` bleibt ein
    // Secure Context (localhost-Ausnahme) — Crypto/MediaSession funktionieren —,
    // und http- wie https-Instanzen sind von dort kein Mixed Content.
    androidScheme: 'http',
  },
  android: {},
  plugins: {
    // WebView schrumpft, wenn die Tastatur erscheint → Composer/Kommentar-
    // Bottom-Sheet bleiben sichtbar (sonst verdeckt die Tastatur die Eingabe).
    Keyboard: {
      resize: 'native',
    },
  },

  // ── Dev / Live-Reload gegen den Vite-Dev-Server im LAN ──────────────────
  // Zum Aktivieren den server-Block oben ersetzen durch:
  //
  // server: {
  //   url: 'http://10.4.0.2:5173',
  //   cleartext: true,
  // },
  //
  // Voraussetzung: `pnpm --filter @meshtube/web dev -- --host` (Vite muss im
  // LAN lauschen) und danach `npx cap sync android`. Details: docs/mobile.md
};

export default config;
