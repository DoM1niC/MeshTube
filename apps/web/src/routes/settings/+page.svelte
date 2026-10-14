<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { goto, refreshAll } from '$app/navigation';
  import type {
    BlockedChannel,
    HiddenFeedResolved,
    NotificationPrefKey,
    NotificationPrefs,
  } from '@meshtube/shared';
  import {
    apiFetch,
    clearInstanceUrl,
    clearSessionToken,
    getInstanceUrl,
    isApp,
    resolveUrl,
  } from '#lib/api.ts';
  import ImageCropUpload from '#lib/components/ImageCropUpload.svelte';
  import LiveAvatar from '#lib/components/LiveAvatar.svelte';
  import Select from '#lib/components/Select.svelte';
  import { setTvPreference, tv, tvPreference, type TvPreference } from '#lib/tv.svelte.ts';
  import CastScreensSettings from '#lib/components/CastScreensSettings.svelte';
  import {
    changeLocale,
    getLocale,
    SUPPORTED_LOCALES,
    t,
    type Locale,
    type MessageKey,
  } from '#lib/i18n/index.svelte.ts';
  import { categoryName } from '#lib/categories.ts';
  import {
    playerPrefs,
    seekOptions,
    setAutoplay,
    setPip,
    setQuality,
    setSeekSeconds,
    type QualityPref,
  } from '#lib/playerPrefs.svelte.ts';
  import {
    disablePush,
    enablePush,
    getPreferredPushMethod,
    getPushStatus,
    setPreferredPushMethod,
    type PushMethod,
  } from '#lib/push.ts';
  import { nativeGetPushEndpoint } from '#lib/native.ts';
  import {
    SENSITIVE_POLICY_LABELS,
    SENSITIVE_TYPE_LABELS,
    type SensitivePolicy,
    type SensitivePrefs,
  } from '#lib/sensitive.svelte.ts';
  import { confirmDialog, toast } from '#lib/ui.svelte.ts';
  import { instanceName } from '#lib/instance.svelte.ts';

  let { data } = $props();

  const appMode = isApp();

  // Tab-Navigation der Einstellungen
  let tab = $state<'allgemein' | 'privatsphaere' | 'benachrichtigungen'>('allgemein');

  // ── Blockierte Kanäle (lokal + föderiert) ──────────────────────────
  let blockedChannels = $state<BlockedChannel[]>([]);
  async function unblock(ch: BlockedChannel) {
    const body = ch.kind === 'remote' ? { remoteActorId: ch.id } : { channelId: ch.id };
    const res = await apiFetch('/api/v1/users/me/blocked-channels', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (res.ok) blockedChannels = (await res.json()) as BlockedChannel[];
  }

  // Sprachnamen nativ (nicht übersetzt) — Konvention wie überall im Web.
  const LOCALE_NAMES: Record<Locale, string> = { de: 'Deutsch', en: 'English' };

  // ── Sensible Inhalte (NSFW) ────────────────────────────────────────
  const POLICIES: SensitivePolicy[] = ['hide', 'blur', 'warn', 'show'];
  let sensitivePrefs = $state<SensitivePrefs>(
    untrack(() => ({ ...(data.user?.sensitivePrefs ?? {}) })),
  );
  // effektive globale Wahl (Nutzerwert, sonst Instanz-Standard)
  const globalPolicy = $derived(
    sensitivePrefs.default ?? data.config?.sensitiveDefaultPolicy ?? 'blur',
  );
  let sensitiveSaving = $state(false);

  async function patchSensitive(patch: SensitivePrefs) {
    if (sensitiveSaving) return;
    sensitiveSaving = true;
    try {
      const res = await apiFetch('/api/v1/users/me/sensitive-prefs', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      if (res.ok) {
        const body = (await res.json()) as { sensitivePrefs: SensitivePrefs | null };
        sensitivePrefs = { ...(body.sensitivePrefs ?? {}) };
        await refreshAll(); // Karten/Player übernehmen die neue Richtlinie sofort
      } else {
        toast(t('settings.saveFailed'), 'error');
      }
    } catch {
      toast(t('settings.saveFailed'), 'error');
    } finally {
      sensitiveSaving = false;
    }
  }
  const instanceUrl = appMode ? getInstanceUrl() : null;

  // ── Benachrichtigungen ─────────────────────────────────────────────
  let pushSupported = $state(true);
  let pushActive = $state(false);
  let pushBusy = $state(false);
  let notifPrefs = $state<NotificationPrefs | null>(null);
  let pushMethod = $state<PushMethod>('fcm');
  // Die Auswahl erscheint in der App IMMER. (Die frühere native Kapazitäts-
  // Erkennung war unzuverlässig — u. a. Package-Visibility bei getDistributors,
  // leeres FirebaseApp.getApps im Debug-Build — und hat die Auswahl fälschlich
  // versteckt.) Welcher Weg wirklich klappt, zeigt sich beim Umschalten über die
  // echten Registrierungswege; ein Fehlversuch lässt die alte Registrierung heil.
  const pushMethodChoice = $derived(appMode);

  const prefRows: { key: NotificationPrefKey; labelKey: MessageKey; hintKey: MessageKey }[] = [
    { key: 'new-video', labelKey: 'settings.prefNewVideo', hintKey: 'settings.prefNewVideoHint' },
    { key: 'live', labelKey: 'settings.prefLive', hintKey: 'settings.prefLiveHint' },
    { key: 'comments', labelKey: 'settings.prefComments', hintKey: 'settings.prefCommentsHint' },
    { key: 'mentions', labelKey: 'settings.prefMentions', hintKey: 'settings.prefMentionsHint' },
    { key: 'vod-ready', labelKey: 'settings.prefVodReady', hintKey: 'settings.prefVodReadyHint' },
    { key: 'collab', labelKey: 'settings.prefCollab', hintKey: 'settings.prefCollabHint' },
  ];

  async function togglePush() {
    if (pushBusy) return;
    pushBusy = true;
    try {
      if (pushActive) {
        await disablePush();
        pushActive = false;
        toast(t('settings.pushDisabled'), 'success');
      } else {
        await enablePush();
        const status = await getPushStatus();
        pushActive = status.active;
        toast(
          pushActive ? t('settings.pushEnabled') : t('settings.pushRequested'),
          pushActive ? 'success' : 'info',
        );
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : t('settings.pushChangeFailed'), 'error');
    } finally {
      pushBusy = false;
    }
  }

  // Zustellweg wechseln. Robust: erst den NEUEN Weg registrieren; klappt das,
  // die ALTE Subscription am Server entfernen. So bleibt bei einem Fehlversuch
  // (z. B. kein ntfy installiert) die bisherige Registrierung erhalten, und es
  // entstehen keine doppelten Subscriptions. Verlässt sich NICHT auf die
  // (unzuverlässige) native Kapazitäts-Erkennung.
  async function changePushMethod(method: PushMethod) {
    if (method === pushMethod || pushBusy) return;
    const previous = pushMethod;
    const wasActive = pushActive;
    pushBusy = true;
    try {
      // War Push aktiv, den alten Endpoint merken, um ihn NACH erfolgreicher
      // Neu-Registrierung zu entfernen (sonst zwei Subscriptions → doppelte Pushes).
      const oldEndpoint = wasActive ? await nativeGetPushEndpoint() : null;
      // Direkt mit dem gewählten Weg (re-)aktivieren. enablePush wirft bei echtem
      // Fehler → wird es nicht geworfen, gilt Push als aktiv (kein nachgelagerter
      // Status-Recheck, der bei UnifiedPush kurz „noch nicht bestätigt" meldet und
      // den Schalter fälschlich ausschaltete). Bei fehlendem FCM Fallback → der
      // tatsächlich registrierte Weg wird übernommen.
      const effective = (await enablePush(method)) ?? method;
      pushMethod = effective;
      setPreferredPushMethod(effective);
      pushActive = true;
      if (oldEndpoint) {
        await apiFetch('/api/v1/push/subscriptions', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ endpoint: oldEndpoint }),
        }).catch(() => {});
      }
      toast(t('settings.pushEnabled'), 'success');
    } catch (err) {
      pushMethod = previous;
      setPreferredPushMethod(previous);
      toast(err instanceof Error ? err.message : t('settings.pushChangeFailed'), 'error');
    } finally {
      pushBusy = false;
    }
  }

  async function togglePref(key: NotificationPrefKey) {
    if (!notifPrefs) return;
    const next = !notifPrefs[key];
    notifPrefs = { ...notifPrefs, [key]: next };
    const res = await apiFetch('/api/v1/notifications/prefs', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ [key]: next }),
    }).catch(() => null);
    if (!res?.ok) {
      notifPrefs = { ...notifPrefs, [key]: !next }; // zurückrollen
      toast(t('settings.saveFailed'), 'error');
    }
  }

  // Ausgeblendete Feed-Inhalte (Kategorien/Tags)
  let hiddenFeed = $state<HiddenFeedResolved>({ categories: [], tags: [] });
  async function unhide(kind: 'category' | 'tag', value: string) {
    const res = await apiFetch('/api/v1/users/me/hidden-feed', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind, value }),
    });
    if (res.ok) hiddenFeed = (await res.json()) as HiddenFeedResolved;
  }

  // Interessenprofil + Auslieferungs-Gedächtnis verwerfen. Der Feed verhält
  // sich danach wie bei einem frisch angelegten Konto.
  async function resetInterests() {
    const ok = await confirmDialog({
      title: t('settings.resetInterests'),
      message: t('settings.resetInterestsConfirm'),
      confirmLabel: t('settings.resetInterests'),
      danger: true,
    });
    if (!ok) return;
    const res = await apiFetch('/api/v1/users/me/interests', { method: 'DELETE' });
    if (res.ok) toast(t('settings.resetInterestsDone'), 'success');
    else toast(t('settings.saveFailed'), 'error');
  }

  // Fernseher-Oberfläche: Wahl steht im localStorage — erst im Browser lesbar
  let tvChoice = $state<TvPreference>('auto');

  onMount(() => {
    tvChoice = tvPreference();
    if (!data.user) {
      void goto('/login');
      return;
    }
    void apiFetch('/api/v1/users/me/hidden-feed')
      .then((res) => (res.ok ? (res.json() as Promise<HiddenFeedResolved>) : null))
      .then((h) => {
        if (h) hiddenFeed = h;
      })
      .catch(() => {});
    void apiFetch('/api/v1/users/me/blocked-channels')
      .then((res) => (res.ok ? (res.json() as Promise<BlockedChannel[]>) : null))
      .then((list) => {
        if (list) blockedChannels = list;
      })
      .catch(() => {});
    void getPushStatus().then((status) => {
      pushSupported = status.supported;
      pushActive = status.active;
    });
    // Gewählte Zustellweg-Präferenz laden (Default FCM)
    pushMethod = getPreferredPushMethod();
    void apiFetch('/api/v1/notifications/prefs')
      .then((res) => (res.ok ? (res.json() as Promise<NotificationPrefs>) : null))
      .then((prefs) => {
        if (prefs) notifPrefs = prefs;
      })
      .catch(() => {});
  });

  async function switchInstance() {
    const ok = await confirmDialog({
      title: t('settings.switchInstance'),
      message: t('settings.switchInstanceMessage'),
      confirmLabel: t('settings.switchInstance'),
      danger: true,
    });
    if (!ok) return;
    clearInstanceUrl();
    clearSessionToken();
    location.reload();
  }
</script>

<svelte:head>
  <title>{t('settings.title')} — {instanceName()}</title>
</svelte:head>

{#if data.user}
  <div class="mx-auto max-w-2xl">
    <h1 class="mb-4 text-2xl font-bold">{t('settings.title')}</h1>

    <!-- Tab-Navigation -->
    <div class="border-line mb-6 flex gap-1 border-b text-sm">
      {#each [['allgemein', t('settings.tabGeneral')], ['privatsphaere', t('settings.tabPrivacy')], ['benachrichtigungen', t('settings.tabNotifications')]] as [id, label] (id)}
        <button
          type="button"
          onclick={() => (tab = id as typeof tab)}
          class="-mb-px border-b-2 px-4 py-2 font-medium transition-colors {tab === id
            ? 'border-accent text-accent-text'
            : 'border-transparent text-zinc-400 hover:text-zinc-200'}"
        >
          {label}
        </button>
      {/each}
    </div>

    {#if tab === 'allgemein'}
      <div class="border-line bg-surface-2 rounded-2xl border p-6">
        <h2 class="mb-4 font-semibold">{t('settings.profile')}</h2>
        <div class="mb-5">
          <span class="mb-1 block text-sm text-zinc-400">{t('settings.avatarLabel')}</span>
          {#if data.user.authProvider === 'local'}
            <ImageCropUpload
              endpoint="/api/v1/users/me/avatar"
              aspect={1}
              shape="round"
              label={t('settings.changeAvatar')}
              currentUrl={data.user.avatarUrl}
              fallbackText={data.user.displayName}
              onUpdated={() => void refreshAll()}
            />
          {:else}
            <!-- OIDC: Avatar kommt vom SSO-Provider — nur Anzeige, kein Upload
               (der Server lehnt den Upload für OIDC-Konten ohnehin ab) -->
            <LiveAvatar
              avatarUrl={data.user.avatarUrl}
              name={data.user.displayName}
              size="h-20 w-20"
              initialClass="text-2xl"
              pill={false}
            />
            <p class="mt-2 text-xs text-zinc-500">
              {t('settings.avatarSsoHint')}
            </p>
          {/if}
        </div>
        <dl class="space-y-2 text-sm">
          <div class="flex gap-4">
            <dt class="w-32 text-zinc-400">{t('settings.displayName')}</dt>
            <dd>{data.user.displayName}</dd>
          </div>
          <div class="flex gap-4">
            <dt class="w-32 text-zinc-400">{t('settings.email')}</dt>
            <dd>{data.user.email}</dd>
          </div>
          <div class="flex gap-4">
            <dt class="w-32 text-zinc-400">{t('settings.role')}</dt>
            <dd>{data.user.role === 'admin' ? t('settings.roleAdmin') : t('settings.roleUser')}</dd>
          </div>
          <div class="flex gap-4">
            <dt class="w-32 text-zinc-400">{t('settings.signInMethod')}</dt>
            <dd>
              {data.user.authProvider === 'local'
                ? t('settings.authLocal')
                : t('settings.authOidc')}
            </dd>
          </div>
        </dl>
      </div>

      <!-- API-Token: eigene Seite, weil dort die komplette Doku mit hängt -->
      <a
        href="/settings/api-tokens"
        class="border-line bg-surface-2 hover:bg-surface-3 mt-6 flex items-center gap-4 rounded-2xl border p-6"
      >
        <svg
          class="text-accent-text h-5 w-5 shrink-0"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
        >
          <path
            stroke-linecap="round"
            stroke-linejoin="round"
            d="M15 7a4 4 0 1 1-3.9 5H7v3H4v-3H2.5l2-2h6.6A4 4 0 0 1 15 7m1.5 3.5h.01"
          />
        </svg>
        <span class="min-w-0 flex-1">
          <span class="block font-semibold">{t('settings.apiTokens')}</span>
          <span class="block text-xs text-zinc-500">{t('settings.apiTokensHint')}</span>
        </span>
        <svg
          class="h-4 w-4 shrink-0 text-zinc-500"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
        >
          <path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7" />
        </svg>
      </a>

      <div class="border-line bg-surface-2 mt-6 rounded-2xl border p-6">
        <h2 class="mb-4 font-semibold">{t('settings.language')}</h2>
        <div class="flex items-center justify-between gap-4 py-1">
          <span class="min-w-0">
            <span class="block text-sm font-medium">{t('settings.languageLabel')}</span>
            <span class="block text-xs text-zinc-500">{t('settings.languageHint')}</span>
          </span>
          <Select
            value={getLocale()}
            options={SUPPORTED_LOCALES.map((loc) => ({ value: loc, label: LOCALE_NAMES[loc] }))}
            onChange={(v) => void changeLocale(v as Locale, true)}
            wrapperClass="w-40 shrink-0"
            ariaLabel={t('settings.languageLabel')}
          />
        </div>
      </div>

      <!-- Fernseher verbinden: Zahlencode eines Fernsehers (oder anderen Geräts)
         eingeben — auf dem Fernseher selbst sinnlos -->
      {#if !tv.active}
        <div class="border-line bg-surface-2 mt-6 rounded-2xl border p-6">
          <h2 class="mb-1 font-semibold">{t('settings.connectDevice')}</h2>
          <p class="mb-4 text-xs text-zinc-500">{t('settings.connectDeviceHint')}</p>
          <a
            href="/tv"
            class="bg-surface-3 hover:bg-line inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold transition-colors"
          >
            <svg
              class="h-4 w-4"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
            >
              <path
                stroke-linecap="round"
                stroke-linejoin="round"
                d="M4 5h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zm4 15h8M12 17v3"
              />
            </svg>
            {t('settings.connectDeviceButton')}
          </a>
        </div>

        <!-- Fernseher, auf denen dieses Konto abspielen darf („Auf Fernseher abspielen") -->
        <div class="border-line bg-surface-2 mt-6 rounded-2xl border p-6">
          <h2 class="mb-1 font-semibold">{t('cast.settingsTitle')}</h2>
          <p class="mb-4 text-xs text-zinc-500">{t('cast.settingsHint')}</p>
          <CastScreensSettings />
        </div>
      {:else}
        <!-- Am Fernseher: Handys koppeln, damit sie ihn steuern können -->
        <a
          href="/tv/link"
          class="border-line bg-surface-2 hover:bg-surface-3 mt-6 flex items-center gap-4 rounded-2xl border p-6"
        >
          <svg
            class="text-accent-text h-5 w-5 shrink-0"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
          >
            <rect x="7" y="2.5" width="10" height="19" rx="2" />
            <path stroke-linecap="round" d="M11 18.5h2" />
          </svg>
          <span class="min-w-0 flex-1">
            <span class="block font-semibold">{t('topbar.linkPhone')}</span>
            <span class="block text-xs text-zinc-500">{t('cast.linkIntro')}</span>
          </span>
        </a>
      {/if}

      <!-- Fernseher-Oberfläche: gilt pro Gerät (localStorage), wie die Sprache -->
      <div class="border-line bg-surface-2 mt-6 rounded-2xl border p-6">
        <h2 class="mb-4 font-semibold">{t('settings.tvMode')}</h2>
        <div class="flex items-center justify-between gap-4 py-1">
          <span class="min-w-0 text-xs text-zinc-500">{t('settings.tvModeHint')}</span>
          <Select
            value={tvChoice}
            options={[
              { value: 'auto', label: t('settings.tvModeAuto') },
              { value: 'on', label: t('settings.tvModeOn') },
              { value: 'off', label: t('settings.tvModeOff') },
            ]}
            onChange={(v) => {
              tvChoice = v as TvPreference;
              setTvPreference(tvChoice);
            }}
            wrapperClass="w-40 shrink-0"
            ariaLabel={t('settings.tvMode')}
          />
        </div>
      </div>
    {/if}

    {#if tab === 'privatsphaere'}
      <div class="border-line bg-surface-2 rounded-2xl border p-6">
        <h2 class="mb-1 font-semibold">{t('settings.blockedChannels')}</h2>
        <p class="mb-4 text-xs text-zinc-500">{t('settings.blockedChannelsHint')}</p>
        {#if blockedChannels.length === 0}
          <p class="text-sm text-zinc-500">{t('settings.blockedNone')}</p>
        {:else}
          <div class="space-y-2">
            {#each blockedChannels as ch (ch.kind + ch.id)}
              <div
                class="border-line bg-surface-2/40 flex items-center gap-3 rounded-xl border p-2.5"
              >
                <div class="bg-surface-3 h-9 w-9 shrink-0 overflow-hidden rounded-full">
                  {#if ch.avatarUrl}
                    <img src={resolveUrl(ch.avatarUrl)} alt="" class="h-full w-full object-cover" />
                  {:else}
                    <div
                      class="from-accent flex h-full w-full items-center justify-center bg-gradient-to-br to-purple-600 text-xs font-bold text-white"
                    >
                      {ch.name.slice(0, 1).toUpperCase()}
                    </div>
                  {/if}
                </div>
                <span class="min-w-0 flex-1">
                  <span class="block truncate text-sm font-medium">{ch.name}</span>
                  <span class="block truncate text-xs text-zinc-500">
                    {ch.kind === 'remote' ? ch.handle : '@' + ch.handle}
                  </span>
                </span>
                <button
                  type="button"
                  onclick={() => void unblock(ch)}
                  class="border-line hover:bg-surface-3 shrink-0 rounded-lg border px-3 py-1.5 text-sm font-medium"
                >
                  {t('settings.unblock')}
                </button>
              </div>
            {/each}
          </div>
        {/if}
      </div>

      <div class="border-line bg-surface-2 mt-6 rounded-2xl border p-6">
        <h2 class="mb-1 font-semibold">{t('settings.hiddenContent')}</h2>
        <p class="mb-4 text-xs text-zinc-500">{t('settings.hiddenContentHint')}</p>
        {#if hiddenFeed.categories.length === 0 && hiddenFeed.tags.length === 0}
          <p class="text-sm text-zinc-500">{t('settings.hiddenNone')}</p>
        {:else}
          {#if hiddenFeed.categories.length > 0}
            <div class="mb-3">
              <p class="mb-1.5 text-xs font-medium text-zinc-400">
                {t('settings.hiddenCategoriesLabel')}
              </p>
              <div class="flex flex-wrap gap-2">
                {#each hiddenFeed.categories as cat (cat.id)}
                  <button
                    type="button"
                    onclick={() => unhide('category', cat.id)}
                    aria-label={t('settings.unhide')}
                    class="bg-surface-3 hover:bg-line flex items-center gap-1.5 rounded-full py-1 pr-2 pl-3 text-sm transition-colors"
                  >
                    {categoryName(cat)}
                    <svg
                      class="h-3.5 w-3.5 text-zinc-400"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="2"
                      stroke-linecap="round"
                    >
                      <path d="M6 6l12 12M18 6 6 18" />
                    </svg>
                  </button>
                {/each}
              </div>
            </div>
          {/if}
          {#if hiddenFeed.tags.length > 0}
            <div>
              <p class="mb-1.5 text-xs font-medium text-zinc-400">
                {t('settings.hiddenTagsLabel')}
              </p>
              <div class="flex flex-wrap gap-2">
                {#each hiddenFeed.tags as tag (tag)}
                  <button
                    type="button"
                    onclick={() => unhide('tag', tag)}
                    aria-label={t('settings.unhide')}
                    class="bg-surface-3 hover:bg-line flex items-center gap-1.5 rounded-full py-1 pr-2 pl-3 text-sm transition-colors"
                  >
                    #{tag}
                    <svg
                      class="h-3.5 w-3.5 text-zinc-400"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="2"
                      stroke-linecap="round"
                    >
                      <path d="M6 6l12 12M18 6 6 18" />
                    </svg>
                  </button>
                {/each}
              </div>
            </div>
          {/if}
        {/if}
      </div>

      <div class="border-line bg-surface-2 mt-6 rounded-2xl border p-6">
        <h2 class="mb-1 font-semibold">{t('settings.recommendations')}</h2>
        <p class="mb-4 text-xs text-zinc-500">{t('settings.recommendationsHint')}</p>
        <button
          type="button"
          onclick={() => void resetInterests()}
          class="border-line hover:bg-surface-3 rounded-lg border px-3 py-1.5 text-sm font-medium"
        >
          {t('settings.resetInterests')}
        </button>
      </div>
    {/if}

    {#if tab === 'allgemein'}
      <div class="border-line bg-surface-2 mt-6 rounded-2xl border p-6">
        <h2 class="mb-4 font-semibold">{t('settings.playback')}</h2>

        <div class="flex items-center justify-between gap-4 border-b border-line/70 py-3">
          <span class="min-w-0">
            <span class="block text-sm font-medium">{t('settings.autoplayNext')}</span>
            <span class="block text-xs text-zinc-500">
              {t('settings.autoplayNextHint')}
            </span>
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={playerPrefs.autoplayNext}
            aria-label={t('settings.autoplayNext')}
            onclick={() => setAutoplay(!playerPrefs.autoplayNext)}
            class="inline-flex h-6 w-11 shrink-0 items-center rounded-full px-0.5 transition-colors {playerPrefs.autoplayNext
              ? 'bg-accent'
              : 'bg-zinc-600'}"
          >
            <span
              class="h-5 w-5 rounded-full bg-white transition-transform {playerPrefs.autoplayNext
                ? 'translate-x-5'
                : 'translate-x-0'}"
            ></span>
          </button>
        </div>

        <div class="flex items-center justify-between gap-4 border-b border-line/70 py-3">
          <span class="min-w-0">
            <span class="block text-sm font-medium">{t('settings.pip')}</span>
            <span class="block text-xs text-zinc-500">
              {t('settings.pipHint')}
            </span>
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={playerPrefs.pip}
            aria-label={t('settings.pip')}
            onclick={() => setPip(!playerPrefs.pip)}
            class="inline-flex h-6 w-11 shrink-0 items-center rounded-full px-0.5 transition-colors {playerPrefs.pip
              ? 'bg-accent'
              : 'bg-zinc-600'}"
          >
            <span
              class="h-5 w-5 rounded-full bg-white transition-transform {playerPrefs.pip
                ? 'translate-x-5'
                : 'translate-x-0'}"
            ></span>
          </button>
        </div>

        <div class="flex items-center justify-between gap-4 py-3">
          <span class="min-w-0">
            <span class="block text-sm font-medium">{t('settings.seekInterval')}</span>
            <span class="block text-xs text-zinc-500">
              {t('settings.seekIntervalHint')}
            </span>
          </span>
          <div class="w-36 shrink-0">
            <Select
              value={String(playerPrefs.seekSeconds)}
              options={seekOptions.map((s) => ({
                value: String(s),
                label: t('settings.seconds', { n: s }),
              }))}
              ariaLabel={t('settings.seekInterval')}
              onChange={(v) => setSeekSeconds(Number(v))}
            />
          </div>
        </div>
      </div>

      <div class="border-line bg-surface-2 mt-6 rounded-2xl border p-6">
        <h2 class="mb-4 font-semibold">{t('settings.quality')}</h2>
        <div class="flex items-center justify-between gap-4 py-1">
          <span class="min-w-0">
            <span class="block text-sm font-medium">{t('settings.defaultQuality')}</span>
            <span class="block text-xs text-zinc-500">
              {t('settings.defaultQualityHint')}
            </span>
          </span>
          <div class="w-44 shrink-0">
            <Select
              value={playerPrefs.quality}
              options={[
                { value: 'auto', label: t('settings.qualityAuto') },
                { value: 'high', label: t('settings.qualityHigh') },
                { value: 'saver', label: t('settings.qualitySaver') },
              ]}
              ariaLabel={t('settings.defaultQuality')}
              onChange={(v) => setQuality(v as QualityPref)}
            />
          </div>
        </div>
      </div>
    {/if}

    {#if tab === 'privatsphaere'}
      <div class="border-line bg-surface-2 mt-6 rounded-2xl border p-6">
        <h2 class="mb-4 font-semibold">{t('settings.sensitiveContent')}</h2>

        <p class="text-sm font-medium">{t('settings.sensitivePolicyTitle')}</p>
        <p class="mt-0.5 text-xs text-zinc-500">
          {t('settings.sensitivePolicyHint')}
        </p>
        <Select
          value={globalPolicy}
          options={POLICIES.map((p) => ({ value: p, label: t(SENSITIVE_POLICY_LABELS[p]) }))}
          disabled={sensitiveSaving}
          onChange={(v) => patchSensitive({ default: v as SensitivePolicy })}
          wrapperClass="mt-2 max-w-xs"
          ariaLabel={t('settings.sensitivePolicyTitle')}
        />

        <p class="mt-6 text-sm font-medium">{t('settings.sensitiveOverridesTitle')}</p>
        <p class="mt-0.5 text-xs text-zinc-500">
          {t('settings.sensitiveOverridesHint')}
        </p>
        {#each [{ key: 'violent', labelKey: SENSITIVE_TYPE_LABELS.violent }, { key: 'sexual', labelKey: SENSITIVE_TYPE_LABELS.sexual }] as cat (cat.key)}
          {@const current = cat.key === 'violent' ? sensitivePrefs.violent : sensitivePrefs.sexual}
          <p class="mt-4 text-sm">{t(cat.labelKey)}</p>
          <Select
            value={current ?? ''}
            options={[
              {
                value: '',
                label: t('settings.sensitiveDefaultOption', {
                  policy: t(SENSITIVE_POLICY_LABELS[globalPolicy]),
                }),
              },
              ...POLICIES.map((p) => ({ value: p, label: t(SENSITIVE_POLICY_LABELS[p]) })),
            ]}
            disabled={sensitiveSaving}
            onChange={(v) =>
              patchSensitive({ [cat.key]: v === '' ? null : (v as SensitivePolicy) })}
            wrapperClass="mt-1.5 max-w-xs"
            ariaLabel={t(cat.labelKey)}
          />
        {/each}
      </div>
    {/if}

    {#if tab === 'benachrichtigungen'}
      <div class="border-line bg-surface-2 mt-6 rounded-2xl border p-6">
        <h2 class="mb-4 font-semibold">{t('settings.notifications')}</h2>

        <!-- Push auf diesem Gerät (Web: Browser-Push; App: UnifiedPush via ntfy & Co.) -->
        <div class="border-line/70 flex items-center justify-between gap-4 border-b py-3">
          <span class="min-w-0">
            <span class="block text-sm font-medium">{t('settings.pushOnDevice')}</span>
            <span class="block text-xs text-zinc-500">
              {#if appMode}
                {t('settings.pushHintApp')}
              {:else}
                {t('settings.pushHintWeb')}
              {/if}
            </span>
          </span>
          {#if pushSupported}
            <button
              type="button"
              role="switch"
              aria-checked={pushActive}
              aria-label={t('settings.pushOnDevice')}
              disabled={pushBusy}
              onclick={togglePush}
              class="inline-flex h-6 w-11 shrink-0 items-center rounded-full px-0.5 transition-colors disabled:opacity-50 {pushActive
                ? 'bg-accent'
                : 'bg-zinc-600'}"
            >
              <span
                class="h-5 w-5 rounded-full bg-white transition-transform {pushActive
                  ? 'translate-x-5'
                  : 'translate-x-0'}"
              ></span>
            </button>
          {:else}
            <span class="shrink-0 text-xs text-zinc-500">{t('settings.notSupported')}</span>
          {/if}
        </div>

        <!-- Zustellweg-Auswahl (nur App, nur wenn FCM UND UnifiedPush verfügbar) -->
        {#if pushMethodChoice}
          <div class="border-line/70 border-b py-3">
            <span class="block text-sm font-medium">{t('settings.pushMethod')}</span>
            <span class="mb-2 block text-xs text-zinc-500">{t('settings.pushMethodHint')}</span>
            <div class="flex flex-wrap gap-1.5 text-sm">
              {#each [{ key: 'fcm', label: t('settings.pushMethodFcm') }, { key: 'unifiedpush', label: t('settings.pushMethodUnifiedPush') }] as opt (opt.key)}
                <button
                  type="button"
                  disabled={pushBusy}
                  onclick={() => changePushMethod(opt.key as PushMethod)}
                  class="border-line rounded-lg border px-3.5 py-1.5 font-medium transition-colors disabled:opacity-50 {pushMethod ===
                  opt.key
                    ? 'bg-accent text-white'
                    : 'hover:bg-surface-3'}"
                >
                  {opt.label}
                </button>
              {/each}
            </div>
          </div>
        {/if}

        <!-- Welche Benachrichtigungen (wirken auf Glocke UND Push) -->
        {#if notifPrefs}
          {#each prefRows as row, index (row.key)}
            <div
              class="flex items-center justify-between gap-4 py-3 {index < prefRows.length - 1
                ? 'border-line/70 border-b'
                : ''}"
            >
              <span class="min-w-0">
                <span class="block text-sm font-medium">{t(row.labelKey)}</span>
                <span class="block text-xs text-zinc-500">{t(row.hintKey)}</span>
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={notifPrefs[row.key]}
                aria-label={t(row.labelKey)}
                onclick={() => togglePref(row.key)}
                class="inline-flex h-6 w-11 shrink-0 items-center rounded-full px-0.5 transition-colors {notifPrefs[
                  row.key
                ]
                  ? 'bg-accent'
                  : 'bg-zinc-600'}"
              >
                <span
                  class="h-5 w-5 rounded-full bg-white transition-transform {notifPrefs[row.key]
                    ? 'translate-x-5'
                    : 'translate-x-0'}"
                ></span>
              </button>
            </div>
          {/each}
        {:else}
          <p class="py-3 text-sm text-zinc-500">{t('settings.loadingPrefs')}</p>
        {/if}
      </div>
    {/if}

    {#if tab === 'allgemein' && appMode}
      <div class="border-line bg-surface-2 mt-6 rounded-2xl border p-6">
        <h2 class="mb-4 font-semibold">{t('settings.instance')}</h2>
        <p class="mb-1 text-sm text-zinc-400">{t('settings.connectedTo')}</p>
        <p class="mb-4 text-sm font-medium break-all">{instanceUrl ?? '—'}</p>
        <button
          type="button"
          onclick={switchInstance}
          class="border-line hover:bg-surface-3 rounded-lg border px-4 py-2 text-sm font-medium"
        >
          {t('settings.switchInstance')}
        </button>
        <p class="mt-3 text-xs text-zinc-500">
          {t('settings.switchInstanceHint')}
        </p>
      </div>
    {/if}
  </div>
{/if}
