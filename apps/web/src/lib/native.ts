// Aufrufe an das native MeshTubeBridge-Plugin (Capacitor). Ohne @capacitor-
// Import — die native Schicht injiziert `window.Capacitor` inkl. Plugins.
// Im Browser sind alle Funktionen No-ops.

interface MeshTubeBridgePlugin {
  applyTheme?: (options: { dark: boolean }) => Promise<void>;
  lockLandscape?: () => Promise<void>;
  unlockOrientation?: () => Promise<void>;
  setImmersive?: (options: { enabled: boolean }) => Promise<void>;
  ensureNotificationPermission?: () => Promise<void>;
  // OIDC-Deep-Link-Token, der beim Kaltstart ankam, bevor die WebView-Listener
  // standen — einmalig abrufbar (nativ danach geleert).
  consumePendingAuthToken?: () => Promise<{ token: string | null }>;
}
interface AppPlugin {
  addListener?: (
    event: 'backButton',
    cb: (data: { canGoBack?: boolean }) => void,
  ) => Promise<unknown>;
  exitApp?: () => Promise<void>;
}

/** @capgo/capacitor-media-session — spiegelt die Web-MediaSession ins Android-System. */
export type MediaAction = 'play' | 'pause' | 'seekbackward' | 'seekforward' | 'seekto' | 'stop';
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
    Plugins?: {
      MeshTubeBridge?: MeshTubeBridgePlugin;
      App?: AppPlugin;
      MediaSession?: NativeMediaSessionPlugin;
      Share?: SharePlugin;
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
 * Hardware-/Gesten-Zurück navigiert im App-Verlauf zurück statt die App zu
 * schließen; erst auf der Startseite (keine Historie) wird die App beendet.
 */
export function initBackButton(): void {
  if (backButtonBound) return;
  const app = capacitor()?.Plugins?.App;
  if (!app?.addListener) return;
  backButtonBound = true;
  void app.addListener('backButton', ({ canGoBack }) => {
    if (canGoBack ?? window.history.length > 1) window.history.back();
    else void app.exitApp?.();
  });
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
    await share.share({ title: opts.title, text: opts.text, url: opts.url, dialogTitle: 'Teilen' });
  } catch {
    /* Nutzer hat abgebrochen o. Ä. — Sheet war offen, kein Fallback nötig */
  }
  return true;
}
