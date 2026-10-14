// Aufrufe an das native MeshTubeBridge-Plugin (Capacitor). Ohne @capacitor-
// Import — die native Schicht injiziert `window.Capacitor` inkl. Plugins.
// Im Browser sind alle Funktionen No-ops.

import { dismissTopOverlay } from './backButton';

import { t } from '#lib/i18n/index.svelte.ts';
interface MeshTubeBridgePlugin {
  applyTheme?: (options: { dark: boolean }) => Promise<void>;
  lockLandscape?: () => Promise<void>;
  unlockOrientation?: () => Promise<void>;
  setImmersive?: (options: { enabled: boolean }) => Promise<void>;
  ensureNotificationPermission?: () => Promise<void>;
  // Picture-in-Picture: dem Native melden, ob gerade ein Video läuft (dann
  // wechselt onUserLeaveHint automatisch in den PiP-Modus) inkl. Seitenverhältnis.
  setPipEnabled?: (options: {
    enabled: boolean;
    aspectW?: number;
    aspectH?: number;
  }) => Promise<void>;
  // Hintergrundwiedergabe: solange eine Media-Notification aktiv ist, darf die
  // WebView beim Bildschirm-Aus nicht angehalten werden.
  setBackgroundPlayback?: (options: { enabled: boolean }) => Promise<void>;
  // Fremde Links im System-Browser öffnen statt in der WebView (nimmt dabei
  // auch den PiP-Wunsch zurück).
  openExternal?: (options: { url: string }) => Promise<void>;
  // UnifiedPush: Registrierung beim Distributor (z. B. ntfy) anstoßen bzw.
  // lösen; der Endpoint kommt asynchron als 'meshtube:push-endpoint'-Event.
  registerPush?: () => Promise<{ endpoint: string | null }>;
  unregisterPush?: () => Promise<void>;
  getPushEndpoint?: () => Promise<{ endpoint: string | null; kind?: string }>;
  // FCM (Play-Store-Build mit google-services.json): Token abrufen. Wirft
  // NO_FCM, wenn Firebase nicht verfügbar ist → Aufrufer nutzt UnifiedPush.
  registerFcm?: () => Promise<{ endpoint: string | null }>;
  // Welche Push-Wege sind verfügbar (für die Auswahl in den Einstellungen)?
  getPushCapabilities?: () => Promise<{ fcm: boolean; unifiedpush: boolean }>;
  // Session-Token + Instanz-URL nativ spiegeln (Notification-Aktions-Buttons)
  setAuth?: (options: { token: string | null; baseUrl: string | null }) => Promise<void>;
  // OIDC-Deep-Link-Token, der beim Kaltstart ankam, bevor die WebView-Listener
  // standen — einmalig abrufbar (nativ danach geleert).
  consumePendingAuthToken?: () => Promise<{ token: string | null }>;
  // Geteilte URL („Teilen an MeshTube" aus YouTube & Co.), die beim Kaltstart
  // ankam — einmalig abrufbar (nativ danach geleert).
  consumePendingSharedUrl?: () => Promise<{ url: string | null }>;
  // Dito für eine geteilte VIDEODATEI (aus Galerie/Chat/Dateimanager).
  consumePendingSharedFile?: () => Promise<{ file: SharedFile | null }>;
  // Dauer-Notification, solange ein Upload läuft — ohne sie friert Android den
  // Prozess ein, sobald die App in den Hintergrund geht, und große Uploads
  // sterben mitten im Lauf.
  startUploadForeground?: (options: { title?: string; progress?: number }) => Promise<void>;
  updateUploadForeground?: (options: { title?: string; progress?: number }) => Promise<void>;
  stopUploadForeground?: () => Promise<void>;
  // Tap auf Push-Benachrichtigung bzw. geteilter Link: beide Events werden
  // retainUntilConsumed gefeuert und überleben so den Kaltstart.
  addListener?: {
    (event: 'pushOpen', cb: (data: { url: string }) => void): Promise<unknown>;
    (event: 'sharedUrl', cb: (data: { url: string }) => void): Promise<unknown>;
    (event: 'sharedFile', cb: (data: SharedFile) => void): Promise<unknown>;
  };
}

/** Aus einer anderen App geteilte Videodatei (Android ACTION_SEND, video/*). */
export interface SharedFile {
  /** content://-URI — für die WebView erst über convertFileSrc() lesbar */
  uri: string;
  name: string;
  /** Bytes; -1, wenn der ContentResolver keine Größe kennt */
  size: number;
  mimeType: string;
}
interface AppPlugin {
  addListener?: {
    (event: 'backButton', cb: (data: { canGoBack?: boolean }) => void): Promise<unknown>;
    (event: 'appUrlOpen', cb: (data: { url: string }) => void): Promise<unknown>;
  };
  /** URL, mit der die App (kalt) gestartet wurde — für App-Link-Kaltstarts. */
  getLaunchUrl?: () => Promise<{ url?: string } | null>;
  exitApp?: () => Promise<void>;
}

/** @capgo/capacitor-media-session — spiegelt die Web-MediaSession ins Android-System. */
export type MediaAction =
  | 'play'
  | 'pause'
  | 'seekbackward'
  | 'seekforward'
  | 'seekto'
  | 'stop'
  | 'previoustrack'
  | 'nexttrack';
export interface NativeMediaSessionPlugin {
  setMetadata: (opts: {
    title?: string;
    artist?: string;
    album?: string;
    artwork?: { src: string; sizes?: string; type?: string }[];
  }) => Promise<void>;
  setPlaybackState: (opts: { playbackState: 'none' | 'paused' | 'playing' }) => Promise<void>;
  setPositionState: (opts: {
    duration?: number;
    position?: number;
    playbackRate?: number;
  }) => Promise<void>;
  setActionHandler: (
    opts: { action: MediaAction },
    handler: ((details: { action: MediaAction; seekTime?: number }) => void) | null,
  ) => Promise<void>;
}

/** @capacitor/keyboard — hier nur zum Öffnen der Bildschirmtastatur (Fernseher). */
interface KeyboardPlugin {
  show?: () => Promise<void>;
}

/** @capacitor/share — öffnet das native System-Share-Sheet (Android/iOS). */
interface SharePlugin {
  share?: (options: {
    title?: string;
    text?: string;
    url?: string;
    dialogTitle?: string;
  }) => Promise<unknown>;
}

interface CapacitorGlobal {
  Capacitor?: {
    isNativePlatform?: () => boolean;
    /** file://- bzw. content://-Pfad → in der WebView ladbare http://localhost-URL */
    convertFileSrc?: (path: string) => string;
    Plugins?: {
      MeshTubeBridge?: MeshTubeBridgePlugin;
      App?: AppPlugin;
      MediaSession?: NativeMediaSessionPlugin;
      Share?: SharePlugin;
      Keyboard?: KeyboardPlugin;
    };
  };
}

function capacitor(): NonNullable<CapacitorGlobal['Capacitor']> | null {
  if (typeof window === 'undefined') return null;
  const cap = (globalThis as CapacitorGlobal).Capacitor;
  return cap?.isNativePlatform?.() ? cap : null;
}

function bridge(): MeshTubeBridgePlugin | null {
  return capacitor()?.Plugins?.MeshTubeBridge ?? null;
}

let backButtonBound = false;

/**
 * Hardware-/Gesten-Zurück schließt zuerst ein offenes Overlay (Bottom-Sheet,
 * Dialog, Menü); ist keins offen, navigiert es im App-Verlauf zurück statt die
 * App zu schließen; erst auf der Startseite (keine Historie) wird die App beendet.
 * Fernseher: Steht die Startseite weiter unten, springt „Zurück" erst nach oben
 * (wie YouTube) — sonst beendete ein Druck zu viel die App mitten im Feed.
 */
export function initBackButton(): void {
  if (backButtonBound) return;
  const app = capacitor()?.Plugins?.App;
  if (!app?.addListener) return;
  backButtonBound = true;
  void app.addListener('backButton', ({ canGoBack }) => {
    // Offenes Overlay hat Vorrang — „Zurück" schließt es, statt zu navigieren.
    if (dismissTopOverlay()) return;
    if (canGoBack ?? window.history.length > 1) window.history.back();
    else if (!document.documentElement.classList.contains('tv')) void app.exitApp?.();
    // tvNav nur am Fernseher — dort ist es mit der Fernbedienung längst geladen
    else
      void import('./tvNav').then(({ tvBackToTop }) => {
        if (!tvBackToTop()) void app.exitApp?.();
      });
  });
}

/**
 * Bildschirmtastatur öffnen (Fernseher: OK auf einem Eingabefeld). Die WebView
 * zeigt sie dort nicht von selbst — ohne Touch gibt es keinen Tipp ins Feld.
 */
export function nativeShowKeyboard(): void {
  void capacitor()
    ?.Plugins?.Keyboard?.show?.()
    ?.catch?.(() => {});
}

// Hosts, deren https-Links als verifizierte App Links in-App geöffnet werden,
// und die Inhaltspfade dafür (müssen zu den Manifest-pathPrefixes passen).
const APP_LINK_HOSTS = new Set(['meshtube.eu']);
const DEEPLINK_CONTENT_PREFIXES = [
  '/watch/',
  '/shorts',
  '/channel/',
  '/live/',
  '/playlist/',
  '/tag/',
  '/tv',
];

/**
 * Wandelt eine App-Link-URL (https://meshtube.eu/…) in einen In-App-Pfad um,
 * oder null, wenn es keiner unserer Inhaltslinks ist. Exportiert für Tests.
 */
export function extractAppPath(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  try {
    const u = new URL(rawUrl);
    if (!APP_LINK_HOSTS.has(u.hostname)) return null;
    if (!DEEPLINK_CONTENT_PREFIXES.some((p) => u.pathname.startsWith(p))) return null;
    return u.pathname + u.search;
  } catch {
    return null;
  }
}

let deepLinksBound = false;

/**
 * Verifizierte https://meshtube.eu/…-App-Links in In-App-Navigation umsetzen
 * (die App liegt unter http://localhost, die URL wird NICHT geladen). onPath
 * erhält einen In-App-Pfad wie "/watch/xyz?t=10".
 */
export function initDeepLinks(onPath: (path: string) => void): void {
  if (deepLinksBound) return;
  const app = capacitor()?.Plugins?.App;
  if (!app) return;
  deepLinksBound = true;

  // Kaltstart feuert getLaunchUrl UND appUrlOpen für dieselbe URL → nur einmal
  // navigieren; nach kurzer Zeit wird dieselbe URL wieder zugelassen.
  let recent: string | null = null;
  const handle = (rawUrl?: string | null) => {
    if (!rawUrl || rawUrl === recent) return;
    const path = extractAppPath(rawUrl);
    if (!path) return;
    recent = rawUrl;
    setTimeout(() => {
      if (recent === rawUrl) recent = null;
    }, 1500);
    onPath(path);
  };

  // Kaltstart: Launch-URL kann angekommen sein, bevor der Listener stand.
  void app
    .getLaunchUrl?.()
    .then((res) => handle(res?.url))
    .catch(() => {});
  void app.addListener?.('appUrlOpen', ({ url }) => handle(url));
}

let pushOpenBound = false;

/**
 * Tap auf eine Push-Benachrichtigung → In-App-Navigation zur Ziel-URL
 * (relativer Pfad wie /watch/<id>). Nutzt das retainUntilConsumed-Plugin-Event
 * 'pushOpen', damit auch ein Kaltstart aus der Notification die URL nicht
 * verliert. NICHT zusätzlich das window-Event 'meshtube:push-open' abonnieren
 * (sonst doppelte Navigation).
 */
export function initPushOpen(onUrl: (url: string) => void): void {
  if (pushOpenBound) return;
  const bridge = capacitor()?.Plugins?.MeshTubeBridge;
  if (!bridge?.addListener) return;
  pushOpenBound = true;
  void bridge.addListener('pushOpen', ({ url }) => {
    if (url && url.startsWith('/')) onUrl(url);
  });
}

let sharedUrlBound = false;

/**
 * „Teilen an MeshTube": Links aus anderen Apps (YouTube, TikTok, Browser …)
 * kommen als ACTION_SEND an und landen hier. Der Aufrufer bekommt die rohe
 * URL und entscheidet, was damit passiert (Import-Ansicht öffnen).
 *
 * Deckt beide Fälle ab: laufende App (Event) und Kaltstart (der Intent ist
 * schon da, bevor die Seite ihre Listener registriert — deshalb zusätzlich
 * einmalig `consumePendingSharedUrl`).
 */
export function initSharedUrl(onUrl: (url: string) => void): void {
  if (sharedUrlBound) return;
  const plugin = capacitor()?.Plugins?.MeshTubeBridge;
  if (!plugin?.addListener) return;
  sharedUrlBound = true;
  void plugin.addListener('sharedUrl', ({ url }) => {
    if (url) onUrl(url);
  });
  void plugin
    .consumePendingSharedUrl?.()
    ?.then(({ url }) => {
      if (url) onUrl(url);
    })
    ?.catch?.(() => {});
}

let sharedFileBound = false;

/**
 * „Teilen an MeshTube" mit einer VIDEODATEI. Gleiches Muster wie
 * {@link initSharedUrl}: laufende App über das Plugin-Event, Kaltstart über den
 * einmaligen consume-Aufruf.
 */
export function initSharedFile(onFile: (file: SharedFile) => void): void {
  if (sharedFileBound) return;
  const plugin = capacitor()?.Plugins?.MeshTubeBridge;
  if (!plugin?.addListener) return;
  sharedFileBound = true;
  void plugin.addListener('sharedFile', (file) => {
    if (file?.uri) onFile(file);
  });
  void plugin
    .consumePendingSharedFile?.()
    ?.then(({ file }) => {
      if (file?.uri) onFile(file);
    })
    ?.catch?.(() => {});
}

/**
 * Geteilte Datei in ein `File` überführen, das der tus-Upload verarbeiten kann.
 * Die content-URI ist für JS nicht direkt lesbar; `convertFileSrc` mappt sie auf
 * Capacitors lokale Route (`_capacitor_content_`), von der aus `fetch` sie holt.
 * Bewusst OHNE vorherige Kopie ins App-Verzeichnis — bei mehreren GB wäre die
 * Kopie teurer als der Upload selbst.
 */
export async function readSharedFile(file: SharedFile): Promise<File> {
  const src = capacitor()?.convertFileSrc?.(file.uri) ?? file.uri;
  const res = await fetch(src);
  if (!res.ok) throw new Error(`Geteilte Datei nicht lesbar (HTTP ${res.status})`);
  const blob = await res.blob();
  return new File([blob], file.name, { type: file.mimeType || blob.type || 'video/mp4' });
}

/**
 * Dauer-Notification an/aus, solange ein Upload läuft. Ohne sie darf Android den
 * Prozess einfrieren, sobald die App in den Hintergrund geht — ein großer Upload
 * stirbt dann mitten im Lauf. Im Browser No-op.
 */
export function startUploadForeground(title?: string): void {
  void bridge()
    ?.startUploadForeground?.({ title })
    ?.catch?.(() => {});
}

/**
 * Fortschritt (0–100) in die laufende Notification schreiben. Eigener Aufruf,
 * weil `startUploadForeground` beim ersten Mal nach der Notification-Permission
 * fragt — das darf nicht bei jedem Prozentschritt passieren.
 */
export function updateUploadForeground(title: string, progress: number): void {
  void bridge()
    ?.updateUploadForeground?.({ title, progress })
    ?.catch?.(() => {});
}

export function stopUploadForeground(): void {
  void bridge()
    ?.stopUploadForeground?.()
    ?.catch?.(() => {});
}

/** Statusleiste/Navigationsleiste an Dark/Light angleichen (Icon-Kontrast). */
export function applyNativeTheme(dark: boolean): void {
  void bridge()
    ?.applyTheme?.({ dark })
    ?.catch?.(() => {});
}

/** Video-Vollbild: Gerät ins Querformat drehen. */
export function lockLandscape(): void {
  void bridge()
    ?.lockLandscape?.()
    ?.catch?.(() => {});
}

/** Vollbild verlassen: Ausrichtung wieder freigeben. */
export function unlockOrientation(): void {
  void bridge()
    ?.unlockOrientation?.()
    ?.catch?.(() => {});
}

/** Video-Vollbild: System-Leisten (Status-/Navigationsleiste) aus- bzw. einblenden. */
export function setImmersive(enabled: boolean): void {
  void bridge()
    ?.setImmersive?.({ enabled })
    ?.catch?.(() => {});
}

/** Notification-Berechtigung anfragen (Android 13+) — für die Media-Notification. */
export function ensureNotificationPermission(): void {
  void bridge()
    ?.ensureNotificationPermission?.()
    ?.catch?.(() => {});
}

/**
 * Dem Native melden, ob gerade ein Video läuft: bei enabled=true wechselt die
 * App automatisch in Picture-in-Picture, sobald sie in den Hintergrund geht
 * (Home-Geste). aspect setzt das Seitenverhältnis des PiP-Fensters. No-op im Browser.
 */
export function nativeSetPip(enabled: boolean, aspectW?: number, aspectH?: number): void {
  void bridge()
    ?.setPipEnabled?.({ enabled, aspectW, aspectH })
    ?.catch?.(() => {});
}

/**
 * Einen fremden Link im System-Browser öffnen statt in der WebView.
 *
 * Rückgabe `false` heißt: Die native Schicht kennt die Methode nicht (älterer
 * App-Build) — dann muss der Aufrufer den Link normal weiterlaufen lassen,
 * sonst wäre er dort tot. Deshalb bewusst synchron: Die Entscheidung fällt im
 * Klick-Handler, wo `preventDefault()` noch wirkt.
 */
export function nativeOpenExternal(url: string): boolean {
  const plugin = bridge();
  if (!plugin?.openExternal) return false;
  void plugin.openExternal({ url })?.catch?.(() => {});
  return true;
}

/**
 * Wie {@link nativeOpenExternal}, meldet aber, ob sich der Link öffnen ließ —
 * auf Fernsehern fehlt oft jeder Browser (SSO-Anmeldung). false auch, wenn die
 * native Schicht die Methode nicht kennt.
 */
export async function nativeTryOpenExternal(url: string): Promise<boolean> {
  const plugin = bridge();
  if (!plugin?.openExternal) return false;
  try {
    await plugin.openExternal({ url });
    return true;
  } catch {
    return false;
  }
}

/**
 * Dem Native melden, dass eine Media-Notification aktiv ist. Nur dann hält die
 * App die Wiedergabe bei ausgeschaltetem Bildschirm am Laufen — ohne dieses
 * Signal pausiert Chromium das Video, sobald das Fenster unsichtbar wird, und
 * die Benachrichtigung ließe sich nicht mehr starten. No-op im Browser.
 */
export function nativeSetBackgroundPlayback(enabled: boolean): void {
  void bridge()
    ?.setBackgroundPlayback?.({ enabled })
    ?.catch?.(() => {});
}

// ── UnifiedPush (App) ────────────────────────────────────────────────
// Registrierung beim Distributor anstoßen; der Endpoint kommt asynchron als
// 'meshtube:push-endpoint'-CustomEvent (initAppBridge registriert ihn am Server).
// Fehler (z. B. NO_DISTRIBUTOR — Reject-Message ist deutsch) propagieren an den
// Aufrufer, damit die Settings-UI sie anzeigen kann.
export async function nativeRegisterPush(): Promise<string | null> {
  const plugin = bridge();
  if (!plugin?.registerPush) return null;
  const res = await plugin.registerPush();
  return res?.endpoint ?? null;
}

export async function nativeUnregisterPush(): Promise<void> {
  await bridge()
    ?.unregisterPush?.()
    ?.catch?.(() => {});
}

// FCM-Token abrufen (Play-Store-Build). Liefert das Token ODER einen konkreten
// Grund (native Meldung) — der Aufrufer kann so genau erklären, warum FCM nicht
// geht, statt pauschal „keine Google-Dienste" zu behaupten.
export async function nativeRegisterFcm(): Promise<{ token?: string; error?: string }> {
  const plugin = bridge();
  if (!plugin?.registerFcm) return { error: t('settings.fcmUnsupported') };
  try {
    const res = await plugin.registerFcm();
    return res?.endpoint ? { token: res.endpoint } : { error: t('settings.fcmNoToken') };
  } catch (err) {
    return {
      error: err instanceof Error && err.message ? err.message : t('settings.fcmUnavailable'),
    };
  }
}

// Welche Push-Wege bietet das Gerät? Im Browser beide false (dort gilt Web-Push).
export async function nativePushCapabilities(): Promise<{ fcm: boolean; unifiedpush: boolean }> {
  try {
    const res = await bridge()?.getPushCapabilities?.();
    return { fcm: res?.fcm ?? false, unifiedpush: res?.unifiedpush ?? false };
  } catch {
    return { fcm: false, unifiedpush: false };
  }
}

export async function nativeGetPushEndpoint(): Promise<string | null> {
  try {
    const res = await bridge()?.getPushEndpoint?.();
    return res?.endpoint ?? null;
  } catch {
    return null;
  }
}

/** Session-Token + Instanz-URL in die native Schicht spiegeln (No-op im Browser). */
export function nativeSetAuth(token: string | null, baseUrl: string | null): void {
  void bridge()
    ?.setAuth?.({ token, baseUrl })
    ?.catch?.(() => {});
}

/**
 * Beim Kaltstart aus dem OIDC-Deep-Link (App vom OS beendet, während der
 * System-Browser den Login machte) feuert das native 'meshtube:auth-token'-Event,
 * BEVOR die SPA seinen Listener registriert hat — der Token ginge verloren.
 * Die native Schicht puffert ihn; hier wird er einmalig nachgeholt (danach leer).
 */
export async function consumePendingAuthToken(): Promise<string | null> {
  const b = bridge();
  if (!b?.consumePendingAuthToken) return null;
  try {
    const { token } = await b.consumePendingAuthToken();
    return token ?? null;
  } catch {
    return null;
  }
}

/**
 * Natives Media-Session-Plugin (nur App). In der Android-WebView zeigt die
 * Web-`navigator.mediaSession` KEINE System-Notification — das übernimmt dieses
 * Plugin (MediaSessionCompat + MediaStyle-Notification). Im Web/Desktop null.
 */
export function nativeMediaSession(): NativeMediaSessionPlugin | null {
  return capacitor()?.Plugins?.MediaSession ?? null;
}

/**
 * Öffnet das native System-Share-Sheet (App). Gibt true zurück, wenn das Plugin
 * die Freigabe übernommen hat (auch bei Abbruch durch den Nutzer) — dann braucht
 * der Aufrufer keinen eigenen Fallback. Im Web/ohne Plugin: false.
 */
export async function nativeShare(opts: {
  title?: string;
  text?: string;
  url: string;
}): Promise<boolean> {
  const share = capacitor()?.Plugins?.Share;
  if (!share?.share) return false;
  try {
    await share.share({
      title: opts.title,
      text: opts.text,
      url: opts.url,
      dialogTitle: t('share.title'),
    });
  } catch {
    /* Nutzer hat abgebrochen o. Ä. — Sheet war offen, kein Fallback nötig */
  }
  return true;
}
