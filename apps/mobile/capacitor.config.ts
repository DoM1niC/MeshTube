import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'eu.dns3.meshtube',
  appName: 'MeshTube',
  // SPA-Build aus apps/web (anderer Agent / `pnpm --filter @meshtube/web build:app`)
  webDir: '../web/build-app',
  server: {
    // https-Scheme, damit Web-APIs (Crypto, Service Worker, MediaSession) verfügbar sind
    androidScheme: 'https',
  },
  android: {},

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
