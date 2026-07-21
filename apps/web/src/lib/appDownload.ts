// Native-App-Downloads je nach Plattform. Aktuell gibt es ausschließlich die
// Android-App (Nightly-APK aus dem Git-Release); iOS/Desktop liefern nichts.
// Genutzt vom Drawer-Menü (Link „Android-App holen") und vom AppBanner
// (Hinweis-Leiste im mobilen Web).

import { isApp } from './api';
import { isAndroid } from './platform';

/** Direkte Download-URL der aktuellen (Nightly-)Android-App. */
export const ANDROID_APK_URL =
  'https://git.3dns.eu/dom1nic/MeshTube/releases/download/nightly/meshtube-nightly.apk';

export type AppPlatform = 'android';

export interface AppDownloadInfo {
  platform: AppPlatform;
  url: string;
}

/**
 * Für die aktuelle Plattform verfügbarer App-Download — oder null. Liefert nur
 * im normalen Web etwas: In der App selbst (isApp) gibt es nichts herunterzuladen.
 * Aktuell existiert nur die Android-App, daher iOS/Desktop → null. Läuft rein
 * clientseitig (navigator); im SSR immer null.
 */
export function appDownload(): AppDownloadInfo | null {
  if (typeof navigator === 'undefined' || isApp()) return null;
  if (isAndroid()) return { platform: 'android', url: ANDROID_APK_URL };
  return null;
}
