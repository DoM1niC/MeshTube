/**
 * Typisierter Zugriff auf das native Capacitor-Plugin 'MeshTubeBridge'
 * (Kotlin, apps/mobile/android/…/MeshTubeBridge.kt) — als Referenz für die
 * Web-Seite bzw. zum direkten Import, wenn die SPA im Capacitor-Kontext läuft.
 *
 * ── Event-Vertrag (nativ → Web) ──────────────────────────────────────────────
 * Das NATIVE Plugin feuert selbst echte window-CustomEvents in die WebView
 * (per bridge.eval, weil Capacitors triggerWindowJSEvent kein `detail` setzt):
 *
 *   window.addEventListener('meshtube:auth-token',    e => e.detail.token)
 *   window.addEventListener('meshtube:push-endpoint', e => e.detail.endpoint) // string | null
 *   window.addEventListener('meshtube:push-open',     e => e.detail.url)      // Tap auf Push-Notification
 *
 * Die SPA braucht dafür KEINEN Code aus dieser Datei — die Listener genügen.
 * Zusätzlich gehen dieselben Payloads als Capacitor-Plugin-Events
 * ('authToken', 'pushEndpoint', 'pushOpen', retainUntilConsumed) raus.
 * ACHTUNG: Wer die Plugin-Events abonniert UND auf die CustomEvents lauscht,
 * sieht jedes Ereignis doppelt — einen Weg wählen.
 *
 * Kaltstart-Lücke: Kommt ein Deep-Link/Endpoint an, BEVOR die Seite ihre
 * Listener registriert hat, geht das CustomEvent ins Leere. Dafür gibt es
 * consumePendingAuthToken() / getPushEndpoint() — oder initMeshTubeBridge(),
 * das beides abfragt und als CustomEvents nachfeuert.
 */
import { Capacitor, registerPlugin } from '@capacitor/core';
import type { PluginListenerHandle } from '@capacitor/core';

export interface MeshTubeBridgePlugin {
  /**
   * Registriert die App beim UnifiedPush-Distributor (fragt auf Android 13+
   * vorher die Notification-Permission an). Liefert den zuletzt bekannten
   * Endpoint; ein neuer kommt asynchron als 'meshtube:push-endpoint'.
   * Fehler-Code 'NO_DISTRIBUTOR', wenn keine Distributor-App installiert ist.
   */
  registerPush(): Promise<{ endpoint: string | null }>;
  /** Hebt die UnifiedPush-Registrierung auf. */
  unregisterPush(): Promise<void>;
  /** Zuletzt bekannter Push-Endpoint (persistiert). */
  getPushEndpoint(): Promise<{ endpoint: string | null }>;
  /** Holt einen vor Seiten-Start eingetroffenen Auth-Token ab (einmalig). */
  consumePendingAuthToken(): Promise<{ token: string | null }>;
  /** Foreground-Service mit Notification starten, solange ein Upload läuft. */
  startUploadForeground(options?: { title?: string }): Promise<void>;
  /** Foreground-Service wieder beenden (nach Abschluss/Fehler/Abbruch!). */
  stopUploadForeground(): Promise<void>;

  addListener(
    eventName: 'authToken',
    listener: (data: { token: string }) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'pushEndpoint',
    listener: (data: { endpoint: string | null }) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'pushOpen',
    listener: (data: { url: string }) => void,
  ): Promise<PluginListenerHandle>;
  removeAllListeners(): Promise<void>;
}

export const MeshTubeBridge = registerPlugin<MeshTubeBridgePlugin>('MeshTubeBridge');

/** true, wenn die Seite in der nativen App (Android/iOS) läuft. */
export function isNativeApp(): boolean {
  return Capacitor.isNativePlatform();
}

/**
 * Schließt die Kaltstart-Lücke: fragt gepufferten Auth-Token + bekannten
 * Push-Endpoint ab und feuert sie als die vertraglichen CustomEvents nach.
 * Idealerweise einmal früh beim App-Start der SPA aufrufen (no-op im Browser).
 */
export async function initMeshTubeBridge(): Promise<void> {
  if (!isNativeApp()) return;
  const { token } = await MeshTubeBridge.consumePendingAuthToken();
  if (token) {
    window.dispatchEvent(new CustomEvent('meshtube:auth-token', { detail: { token } }));
  }
  const { endpoint } = await MeshTubeBridge.getPushEndpoint();
  if (endpoint) {
    window.dispatchEvent(new CustomEvent('meshtube:push-endpoint', { detail: { endpoint } }));
  }
}
