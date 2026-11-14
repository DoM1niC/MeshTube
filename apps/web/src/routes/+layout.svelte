<script lang="ts">
  import '../app.css';
  import { page } from '$app/state';
  import { fade } from 'svelte/transition';
  import { afterNavigate, beforeNavigate } from '$app/navigation';
  import { apiFetch } from '#lib/api.ts';
  import { getLocale } from '#lib/i18n/index.svelte.ts';
  import { stabilizeSafeInsets } from '#lib/platform.ts';
  import AppBanner from '#lib/components/AppBanner.svelte';
  import BottomNav from '#lib/components/BottomNav.svelte';
  import Drawer from '#lib/components/Drawer.svelte';
  import Sidebar from '#lib/components/Sidebar.svelte';
  import Topbar from '#lib/components/Topbar.svelte';
  import MiniPlayer from '#lib/components/MiniPlayer.svelte';
  import { setSensitiveContext } from '#lib/sensitive.svelte.ts';
  import { listenForPushNavigation } from '#lib/pushNavigate.ts';
  import { loadMyChannels, resetMyChannels } from '#lib/myChannels.svelte.ts';
  import UiHost from '#lib/components/UiHost.svelte';
  import { initTv, tv, tvAfterNavigate, tvBeforeNavigate } from '#lib/tv.svelte.ts';
  import { tick, untrack } from 'svelte';
  import type { Snapshot } from './$types';
  import { initCastSender } from '#lib/cast/sender.svelte.ts';
  import CastMiniBar from '#lib/components/CastMiniBar.svelte';
  import { hasStoredParty, partyPresence } from '#lib/party/presence.svelte.ts';
  import { lazyComponent } from '#lib/lazy.svelte.ts';
  import { uploadPresence } from '#lib/uploadPresence.svelte.ts';
  import CastPicker from '#lib/components/CastPicker.svelte';

  let { data, children } = $props();

  // Richtlinie für sensible Inhalte global bereitstellen (Karten/Player lesen sie)
  $effect(() => {
    setSensitiveContext(data.user?.sensitivePrefs ?? null, data.config?.sensitiveDefaultPolicy);
  });

  // Oberflächensprache beim Server merken: Push-Nachrichten und Mails entstehen
  // ohne Anfrage und gehen in dieser Sprache raus (users.locale). Die Anmeldung
  // merkt sie schon; hier kommt jeder spätere Wechsel an — und einmal der
  // Abgleich für Konten, die älter sind als diese Spalte.
  // Nach der eigenen Meldung zählt SIE als Serverstand — data.user bleibt bis
  // zum nächsten Laden auf dem alten, und ein Vergleich damit verschluckte den
  // Wechsel zurück auf genau diese Sprache.
  let reported: { userId: string; locale: string } | null = null;
  $effect(() => {
    const locale = getLocale();
    const user = data.user;
    if (!user) return;
    const known = reported?.userId === user.id ? reported.locale : user.locale;
    if (known === locale) return;
    reported = { userId: user.id, locale };
    void apiFetch('/api/v1/users/me/locale', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ locale }),
    }).catch(() => (reported = null));
  });

  // Eigene Kanäle einmal holen — daran hängt der „Bearbeiten"-Eintrag in den
  // Karten-Menüs. Bewusst hier und nicht erst beim Öffnen des Menüs: Sonst
  // erscheint der Eintrag erst einen Wimpernschlag später und schiebt die
  // schon sichtbaren Einträge nach unten. Gäste lösen keinen Request aus.
  // Klick auf eine Push-Benachrichtigung: Der Tab wechselt selbst (kein Neuladen —
  // Uploads, Miniplayer und Party bleiben)
  $effect(() => listenForPushNavigation());

  // Wechselt das KONTO ohne Neuladen (Sitzung abgelaufen, dann anders angemeldet),
  // gehört die Liste dem vorigen — erst verwerfen, dann neu holen.
  const userId = $derived(data.user?.id ?? null);
  let channelsFor: string | null | undefined;
  $effect(() => {
    const id = userId;
    if (channelsFor !== undefined && channelsFor !== id) resetMyChannels();
    channelsFor = id;
    if (id) void loadMyChannels();
  });
  let userMenuOpen = $state(false);
  let drawerOpen = $state(false);
  // Mobil scrollt <main> intern (Dokument-Scroll ist deaktiviert, damit die
  // iOS-Toolbar nicht kollabiert). SvelteKit scrollt sonst window nach oben —
  // das läuft hier ins Leere, daher setzen wir den main-Scroll bei echtem
  // Seitenwechsel (Pfadwechsel) selbst zurück. Query-only-Navigationen
  // (Feed-/Sortier-Filter, noScroll) lassen die Position unberührt.
  let mainEl: HTMLElement | undefined = $state();
  let prevPath = '';
  afterNavigate((nav) => {
    const path = nav.to?.url.pathname ?? '';
    if (mainEl && path && path !== prevPath) mainEl.scrollTop = 0;
    prevPath = path;
    // Fernseher: Fokus auf die neue Seite (nach „Zurück" auf die zuletzt gewählte Karte)
    tvAfterNavigate(nav.type);
  });
  beforeNavigate(() => tvBeforeNavigate());

  // Zurück/Vor: an dieselbe Stelle. SvelteKit merkt sich nur den Fenster-Scroll
  // und setzt ihn, BEVOR die Seiten ihre Snapshots zurückspielen (Reiter,
  // nachgeladene Listen) — die Seite ist in dem Moment oft kürzer als vorher.
  // Den <main>-Scroll (mobil) stellte bisher niemand wieder her: Zurück hieß
  // dort immer „ganz nach oben" (das Zurücksetzen oben läuft vorher).
  export const snapshot: Snapshot<{ main: number; x: number; y: number }> = {
    capture: () => ({ main: mainEl?.scrollTop ?? 0, x: window.scrollX, y: window.scrollY }),
    restore: (saved) => {
      if (!saved) return;
      // Die Seite spielt ihren Snapshot im selben Durchgang NACH dem Layout
      // zurück; tick() wendet ihn an, danach stimmt die Höhe wieder.
      void tick().then(() => {
        if (mainEl) mainEl.scrollTop = saved.main;
        window.scrollTo(saved.x, saved.y);
      });
    },
  };

  // Fernseher-Oberfläche + Fernbedienung (html.tv setzt theme-init.js schon vorher)
  $effect(() => {
    initTv();
  });

  // Seite bedienbar: Effekte laufen erst, wenn der ganze Baum hydratisiert ist.
  // Die E2E-Tests warten nach goto/reload darauf (e2e/lib/browser.mjs) — seit
  // SvelteKit 3 feuert `load`, bevor die App geladen ist, ein Klick dazwischen
  // verpuffte.
  $effect(() => {
    document.documentElement.dataset.hydrated = '';
  });

  // „Auf dem Fernseher abspielen": Der Fernseher meldet sich als Bildschirm an,
  // jedes andere angemeldete Gerät kann ihn steuern. Die Konto-ID als eigenes
  // $derived — ein refreshAll liefert ein neues data-Objekt, die Effekte
  // sollen aber nur bei einem ECHTEN Kontowechsel neu laufen.
  const castUserId = $derived(data.user?.id ?? null);
  // Empfänger nur am Fernseher — nachgeladen, statt in jedem Start-Bundle
  const castReceiver = () => import('#lib/cast/receiver.svelte.ts');
  $effect(() => {
    if (!tv.active) return;
    const uid = untrack(() => castUserId);
    let stop: (() => void) | undefined;
    let cancelled = false;
    void castReceiver().then((receiver) => {
      if (!cancelled) stop = receiver.startCastReceiver(uid);
    });
    return () => {
      cancelled = true;
      stop?.();
    };
  });
  $effect(() => {
    const uid = castUserId;
    if (tv.active) void castReceiver().then((receiver) => receiver.setCastReceiverUser(uid));
  });
  $effect(() => {
    if (tv.active) return;
    return initCastSender(castUserId);
  });
  // Gemeinsam ansehen (Watch Party): die Party dieses Tabs nach einem
  // Neuladen fortsetzen — gleiche Konto-ID-Logik wie beim Cast. Die Logik wird
  // nur geladen, wenn dieser Tab eine Party gemerkt hat oder eine Seite sie
  // ohnehin lädt (Watch/Remote/Party) — dann aber IMMER mit der Konto-ID, sonst
  // überlebte eine dort gestartete Party kein Neuladen.
  const partyBar = lazyComponent(() => import('#lib/components/PartyMiniBar.svelte'));
  const partyModule = () => import('#lib/party/party.svelte.ts');
  // Gemerkte Party: Modul laden — es meldet sich über partyPresence.loaded
  $effect(() => {
    if (hasStoredParty()) void partyModule();
  });
  // Getrennt davon starten, sobald es geladen ist (egal von wem). In EINEM
  // Effekt liefe er durch das eigene Laden ein zweites Mal — samt Abbau und
  // Neuaufbau der gerade fortgesetzten Party.
  $effect(() => {
    if (!partyPresence.loaded) return;
    const uid = castUserId;
    void partyBar.ensure();
    let stop: (() => void) | undefined;
    let cancelled = false;
    void partyModule().then((party) => {
      if (!cancelled) stop = party.initParty(uid);
    });
    return () => {
      cancelled = true;
      stop?.();
    };
  });

  // Uploads laufen weiter, wenn man die Upload-Seite verlässt — die Leiste
  // dazu (samt Warteschlange und tus-js-client) kommt erst, wenn es welche gibt.
  const uploadBar = lazyComponent(() => import('#lib/components/UploadMiniBar.svelte'));
  $effect(() => {
    if (uploadPresence.active) void uploadBar.ensure();
  });

  // Shorts mobil: immersiv wie YouTube — Topbar ausgeblendet, kein Top-Padding
  // (das Video nutzt die volle Höhe bis unter die Statusleiste); der Feed
  // bringt dafür einen eigenen Zurück-Pfeil mit. Desktop bleibt unverändert.
  const shortsImmersive = $derived(page.url.pathname.startsWith('/shorts'));

  // Einbettung (/embed/*): komplett ohne Chrome — nur der Player füllt den iframe.
  // Der ausgelagerte Livechat (/live/@handle/chat) läuft in einem winzigen
  // Popup-Fenster; Topbar, Sidebar und BottomNav wären dort nur im Weg.
  const chromeless = $derived(
    page.url.pathname.startsWith('/embed') || /^\/live\/[^/]+\/chat\/?$/.test(page.url.pathname),
  );

  $effect(() => {
    // iOS-Safari: verhindern, dass die BottomNav beim Scrollen springt
    // (env(safe-area-inset-bottom) oszilliert mit der Browser-Toolbar).
    stabilizeSafeInsets();
  });
  // Akzentfarbe der Instanz (Admin → Einstellungen). Beim ersten Bild stampft
  // sie schon hooks.server.ts ins <html style> (kein Farbsprung); hier wird sie
  // nachgezogen, wenn sie sich ändert — nach dem Speichern im Admin (refreshAll).
  // Das Hex-Muster wird ERNEUT geprüft: Ins style-Attribut darf aus der
  // Konfiguration nichts anderes als eine Farbe gelangen.
  $effect(() => {
    const color = data.config?.accentColor ?? '';
    const root = document.documentElement;
    if (/^#[0-9a-fA-F]{6}$/.test(color)) root.style.setProperty('--mt-accent', color);
    else root.style.removeProperty('--mt-accent');
  });
</script>

{#if chromeless}
  {@render children()}
{:else}
  <div class={shortsImmersive ? 'max-sm:hidden' : ''}>
    <Topbar
      user={data.user}
      onOpenDrawer={() => (drawerOpen = true)}
      bind:menuOpen={userMenuOpen}
      livestreaming={data.config?.livestreaming ?? false}
    />
  </div>
  {#if shortsImmersive}
    <!-- Randlos (viewport-fit=cover, z. B. iPhone mit Notch): Die
         Statusleisten-Zone bleibt ein eigener schwarzer Balken über dem
         Shorts-Feed — das Video schneidet nicht hinein, und helle
         Statusbar-Icons bleiben auch im Light-Mode lesbar. -->
    <div
      class="fixed inset-x-0 top-0 z-40 h-[var(--mt-safe-top)] bg-black sm:hidden"
      aria-hidden="true"
    ></div>
  {/if}
  <Sidebar livestreaming={data.config?.livestreaming ?? false} />
  <Drawer
    bind:open={drawerOpen}
    user={data.user}
    livestreaming={data.config?.livestreaming ?? false}
    legal={data.config?.legal}
  />

  <main
    bind:this={mainEl}
    class="max-sm:h-full max-sm:overflow-y-auto max-sm:overscroll-contain pt-[calc(3.5rem+var(--mt-safe-top))] pb-[calc(4rem+var(--mt-safe-bottom))] sm:pb-4 sm:pl-20 {shortsImmersive
      ? 'max-sm:pt-[var(--mt-safe-top)]'
      : ''}"
  >
    <div class="p-4 sm:p-6">
      <!-- App-Hinweis (mobiles Web, Android): oben im Inhalt, wegklickbar.
           Nicht im immersiven Shorts-Feed, der die volle Höhe nutzt. -->
      {#if !shortsImmersive && !tv.active}
        <AppBanner />
      {/if}
      <!-- Sanfter Einblend-Übergang bei Seitenwechsel (bewusst ohne out:, sonst Layout-Sprünge).
           KEIN delay: ohne out:-Transition überlappt hier nichts, was zu entzerren wäre — die
           Wartezeit landete ungefiltert in der gefühlten Ladezeit JEDES Seitenwechsels (50 ms
           unsichtbarer Inhalt + 150 ms Einblendung). Die Dauer bleibt bewusst kurz: Svelte
           animiert die Deckkraft per rAF am Container, und der rastert auf schwächeren Android-Geräten
           den kompletten Seiteninhalt neu — je voller die Seite, desto teurer jeder Frame. -->
      {#key page.url.pathname}
        <div in:fade={{ duration: 90 }}>
          {@render children()}
        </div>
      {/key}
    </div>
  </main>

  <BottomNav user={data.user} livestreaming={data.config?.livestreaming ?? false} />
  <MiniPlayer />
  <CastMiniBar />
  {#if partyBar.component}
    <partyBar.component />
  {/if}
  {#if uploadBar.component}
    <uploadBar.component />
  {/if}
  <CastPicker />
  <UiHost />
{/if}
