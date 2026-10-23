// Native-App-Downloads je nach Plattform. Aktuell gibt es ausschließlich die
// Android-App (Nightly-APK aus dem Git-Release); iOS/Desktop liefern nichts.
// Genutzt vom Drawer-Menü (Link „Android-App holen") und vom AppBanner
// (Hinweis-Leiste im mobilen Web).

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
 * Für die aktuelle Plattform verfügbarer App-Download — oder null. Aktuell
 * existiert nur die Android-App, daher iOS/Desktop → null. Die native App
 * spricht nur die REST-API und zeigt diese Web-Oberfläche nie — wer sie sieht,
 * sitzt also immer in einem Browser. Läuft rein clientseitig (navigator); im
 * SSR immer null.
 */
export function appDownload(): AppDownloadInfo | null {
  if (typeof navigator === 'undefined') return null;
  if (isAndroid()) return { platform: 'android', url: ANDROID_APK_URL };
  return null;
}
