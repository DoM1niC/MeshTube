<script lang="ts">
  import { untrack } from 'svelte';
  import { t, type MessageKey } from '#lib/i18n/index.svelte.ts';
  import { apiFetch } from '#lib/api.ts';
  import QuotaInput from '#lib/components/QuotaInput.svelte';
  import Select from '#lib/components/Select.svelte';
  import { refreshAll, replaceState } from '$app/navigation';
  import { page } from '$app/state';
  import { confirmDialog, toast } from '#lib/ui.svelte.ts';
  import {
    DEFAULT_ACCENT_COLOR,
    uploadFormatOptions,
    transcodePresets,
    transcodeLadderHeights,
  } from '@meshtube/shared/constants';
  import { pageTitle } from '#lib/instance.svelte.ts';
  import { accentContrast, WCAG_AA_TEXT } from '#lib/contrast.ts';
  import { intlLocale } from '#lib/format.ts';

  let { data } = $props();
  // Startwerte der Formularfelder — bewusst ein Snapshot der ersten Ladung.
  const s = untrack(() => data.settings!);
  // Gespeicherter Stand für die „(gesetzt)“-Hinweise der Secrets: muss nach
  // refreshAll() mitziehen, sonst zeigt die Seite noch den alten Zustand.
  const saved = $derived(data.settings!);

  let instanceName = $state(s.instanceName);
  let instanceDescription = $state(s.instanceDescription);
  let accentColor = $state(s.accentColor);
  // Kurzform (#abc) ist erlaubt — der Server normalisiert sie beim Speichern.
  const accentValid = $derived(/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(accentColor.trim()));
  // <input type=color> versteht nur die Langform
  const accentPreview = $derived.by(() => {
    const hex = accentColor.trim().slice(1);
    if (!accentValid) return DEFAULT_ACCENT_COLOR;
    return '#' + (hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex).toLowerCase();
  });
  // Die Farbe trägt weiße Schrift (Schaltflächen) und ist — aufgehellt bzw.
  // abgedunkelt — Schrift in beiden Themes; unter 4,5:1 schwer lesbar (WCAG AA)
  const contrast = $derived(accentContrast(accentPreview));
  const formatRatio = (ratio: number) =>
    new Intl.NumberFormat(intlLocale(), { maximumFractionDigits: 1 }).format(ratio);
  let registrationMode = $state(s.registrationMode);
  let authLocalEnabled = $state(s.authLocalEnabled);
  let authOidcEnabled = $state(s.authOidcEnabled);
  let oidcIssuerUrl = $state(s.oidcIssuerUrl);
  let oidcClientId = $state(s.oidcClientId);
  let oidcClientSecret = $state('');
  let oidcSyncIntervalMinutes = $state(s.oidcSyncIntervalMinutes);
  let maxUploadMb = $state(s.maxUploadMb);
  let failedVideoRetentionDays = $state(s.failedVideoRetentionDays);
  let maxChannelsPerUser = $state(s.maxChannelsPerUser);
  // Standard-Kontingente NEUER Konten (Bytes; -1 = unbegrenzt)
  let defaultVideoQuotaBytes = $state(s.defaultVideoQuotaBytes);
  let defaultVideoQuotaDailyBytes = $state(s.defaultVideoQuotaDailyBytes);
  // Rechtliche Seiten (Footer/Hamburger-Menü) — je Punkt Text ODER Weiterleitungs-URL
  let imprint = $state(s.imprint);
  let imprintUrl = $state(s.imprintUrl);
  let privacyPolicy = $state(s.privacyPolicy);
  let privacyPolicyUrl = $state(s.privacyPolicyUrl);
  let terms = $state(s.terms);
  let termsUrl = $state(s.termsUrl);
  let contact = $state(s.contact);
  let contactUrl = $state(s.contactUrl);
  let downloadsEnabled = $state(s.downloadsEnabled);
  // Sensible Inhalte: instanzweite Discovery-Regel (Start + Empfehlungen)
  let sensitiveHideFromDiscovery = $state(s.sensitiveHideFromDiscovery);
  let federationEnabled = $state(s.federationEnabled);
  let remoteVideosOnHome = $state(s.remoteVideosOnHome);
  let remoteShortsInFeed = $state(s.remoteShortsInFeed);
  let remoteMediaProxyEnabled = $state(s.remoteMediaProxyEnabled);
  // eine Domain pro Zeile ↔ string[]
  let federationBlockedDomainsText = $state(s.federationBlockedDomains.join('\n'));
  // Livestreaming (MediaMTX)
  let livestreamingEnabled = $state(s.livestreamingEnabled);
  let livestreamPermission = $state(s.livestreamPermission);
  let liveRestreamEnabled = $state(s.liveRestreamEnabled);
  let liveRestreamAudioBridge = $state(s.liveRestreamAudioBridge);
  let mediamtxApiUrl = $state(s.mediamtxApiUrl);
  let mediamtxAuthSecret = $state('');
  let mediamtxRtmpUrl = $state(s.mediamtxRtmpUrl);
  let mediamtxWhipUrl = $state(s.mediamtxWhipUrl);
  let mediamtxHlsUrl = $state(s.mediamtxHlsUrl);
  let mediamtxMoqUrl = $state(s.mediamtxMoqUrl);
  let mediamtxRecordDir = $state(s.mediamtxRecordDir);
  // Transcoding (Runner)
  let uploadFormats = $state<string[]>([...s.uploadFormats]);
  let transcodeLadder = $state<number[]>([...s.transcodeLadder]);
  let transcodeCrf = $state(s.transcodeCrf);
  let transcodePreset = $state(s.transcodePreset);
  let transcodeSegmentSeconds = $state(s.transcodeSegmentSeconds);
  let transcodeAudioBitrateKbps = $state(s.transcodeAudioBitrateKbps);
  let transcodeAllowStreamCopy = $state(s.transcodeAllowStreamCopy);
  let shortMaxSeconds = $state(s.shortMaxSeconds);
  let autoCaptionLang = $state(s.autoCaptionLang);
  let autoCaptionScope = $state(s.autoCaptionScope);
  // KI-Server (OpenAI-kompatibel) — aiApiKey '' = unverändert (Secret-Muster)
  let aiEnabled = $state(s.aiEnabled);
  let aiApiUrl = $state(s.aiApiUrl);
  let aiApiKey = $state('');
  let aiChatModel = $state(s.aiChatModel);
  let aiTranscribeModel = $state(s.aiTranscribeModel);
  let aiSpeakerSplit = $state(s.aiSpeakerSplit);
  let aiTestBusy = $state(false);
  let aiTestResult = $state<{ models: string[]; chatMs: number | null } | null>(null);
  // Push (FCM optional)
  let fcmServiceAccountJson = $state('');
  // yt-dlp-Cookies: Inhalt der hochgeladenen cookies.txt (leer = unverändert)
  let ytdlpCookiesTxt = $state('');
  let ytdlpCookiesName = $state('');
  // E-Mail (SMTP) — smtpUrl '' = unverändert (Secret-Muster)
  let smtpUrl = $state('');
  let mailFrom = $state(s.mailFrom);
  let requireEmailVerification = $state(s.requireEmailVerification);
  let testMailBusy = $state(false);
  let saving = $state(false);

  function toggleFormat(format: string, on: boolean) {
    uploadFormats = on ? [...uploadFormats, format] : uploadFormats.filter((f) => f !== format);
  }
  function toggleRung(height: number, on: boolean) {
    transcodeLadder = (
      on ? [...transcodeLadder, height] : transcodeLadder.filter((h) => h !== height)
    ).sort((a, b) => b - a);
  }

  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (saving) return;
    saving = true;
    const res = await apiFetch('/api/v1/admin/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        instanceName,
        instanceDescription,
        accentColor: accentColor.trim(),
        registrationMode,
        authLocalEnabled,
        authOidcEnabled,
        oidcIssuerUrl,
        oidcClientId,
        oidcClientSecret, // leer = unverändert
        oidcSyncIntervalMinutes: Number(oidcSyncIntervalMinutes),
        maxUploadMb: Number(maxUploadMb),
        failedVideoRetentionDays: Number(failedVideoRetentionDays),
        maxChannelsPerUser: Number(maxChannelsPerUser),
        defaultVideoQuotaBytes,
        defaultVideoQuotaDailyBytes,
        imprint,
        imprintUrl,
        privacyPolicy,
        privacyPolicyUrl,
        terms,
        termsUrl,
        contact,
        contactUrl,
        downloadsEnabled,
        sensitiveHideFromDiscovery,
        federationEnabled,
        remoteVideosOnHome,
        remoteShortsInFeed,
        remoteMediaProxyEnabled,
        federationBlockedDomains: federationBlockedDomainsText
          .split('\n')
          .map((domain) => domain.trim())
          .filter((domain) => domain.length > 0),
        livestreamingEnabled,
        livestreamPermission,
        liveRestreamEnabled,
        liveRestreamAudioBridge,
        mediamtxApiUrl,
        mediamtxAuthSecret, // leer = unverändert
        mediamtxRtmpUrl,
        mediamtxWhipUrl,
        mediamtxHlsUrl,
        mediamtxMoqUrl,
        mediamtxRecordDir,
        uploadFormats,
        transcodeLadder,
        transcodeCrf: Number(transcodeCrf),
        transcodePreset,
        transcodeSegmentSeconds: Number(transcodeSegmentSeconds),
        transcodeAudioBitrateKbps: Number(transcodeAudioBitrateKbps),
        transcodeAllowStreamCopy,
        shortMaxSeconds: Number(shortMaxSeconds),
        autoCaptionLang: autoCaptionLang.trim().toLowerCase(),
        autoCaptionScope,
        aiEnabled,
        aiApiUrl: aiApiUrl.trim(),
        aiApiKey, // leer = unverändert
        aiChatModel: aiChatModel.trim(),
        aiTranscribeModel: aiTranscribeModel.trim(),
        aiSpeakerSplit,
        ytdlpCookiesTxt, // leer = unverändert
        fcmServiceAccountJson, // leer = unverändert
        smtpUrl, // leer = unverändert
        mailFrom,
        requireEmailVerification,
      }),
    }).catch(() => null);
    saving = false;
    if (res?.ok) {
      toast(t('admin.settingsSaved'), 'success');
      oidcClientSecret = '';
      mediamtxAuthSecret = '';
      fcmServiceAccountJson = '';
      smtpUrl = '';
      aiApiKey = '';
      ytdlpCookiesTxt = '';
      ytdlpCookiesName = '';
      await refreshAll();
    } else {
      const body = (await res?.json().catch(() => null)) as { error?: { message?: string } } | null;
      toast(body?.error?.message ?? t('admin.saveFailed'), 'error');
    }
  }

  // cookies.txt einlesen — der Inhalt geht erst beim Speichern an den Server.
  async function pickCookiesFile(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    const text = await file.text();
    if (!text.includes('\t') && !text.trim().startsWith('#')) {
      toast(t('admin.cookiesInvalid'), 'error');
      input.value = '';
      return;
    }
    ytdlpCookiesTxt = text;
    ytdlpCookiesName = file.name;
  }

  async function removeCookies() {
    const ok = await confirmDialog({
      title: t('admin.setCookiesRemoveTitle'),
      message: t('admin.setCookiesRemoveMessage'),
      confirmLabel: t('common.remove'),
      danger: true,
    });
    if (!ok) return;
    const res = await apiFetch('/api/v1/admin/settings/ytdlp-cookies', { method: 'DELETE' }).catch(
      () => null,
    );
    if (res?.ok) {
      ytdlpCookiesTxt = '';
      ytdlpCookiesName = '';
      toast(t('admin.cookiesRemoved'), 'success');
      await refreshAll();
    } else {
      toast(t('common.removeFailed'), 'error');
    }
  }

  // SMTP prüfen: Test-Mail an die eigene Admin-Adresse (nutzt den GESPEICHERTEN Stand)
  async function sendTestMail() {
    if (testMailBusy) return;
    testMailBusy = true;
    try {
      const res = await apiFetch('/api/v1/admin/settings/test-mail', { method: 'POST' });
      if (res.ok) {
        toast(t('admin.testMailSent'), 'success');
      } else {
        const body = (await res.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        toast(body?.error?.message ?? t('admin.setTestMailFailed'), 'error');
      }
    } catch {
      toast(t('admin.setTestMailFailed'), 'error');
    } finally {
      testMailBusy = false;
    }
  }

  // KI-Server prüfen: Modelle abfragen + kurze Antwort (nutzt den GESPEICHERTEN Stand)
  let cleanupBusy = $state(false);
  async function runCleanup() {
    if (cleanupBusy) return;
    cleanupBusy = true;
    try {
      const res = await apiFetch('/api/v1/admin/maintenance/cleanup', { method: 'POST' });
      if (res.ok) {
        const result = (await res.json()) as { failedVideos: number };
        toast(t('admin.setCleanupDone', { count: result.failedVideos }), 'success');
      } else {
        const body = (await res.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        toast(body?.error?.message ?? t('admin.setCleanupFailed'), 'error');
      }
    } catch {
      toast(t('admin.setCleanupFailed'), 'error');
    } finally {
      cleanupBusy = false;
    }
  }

  async function testAi() {
    if (aiTestBusy) return;
    aiTestBusy = true;
    aiTestResult = null;
    try {
      const res = await apiFetch('/api/v1/admin/settings/test-ai', { method: 'POST' });
      if (res.ok) {
        aiTestResult = (await res.json()) as { models: string[]; chatMs: number | null };
      } else {
        const body = (await res.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        toast(body?.error?.message ?? t('admin.setAiTestFailed'), 'error');
      }
    } catch {
      toast(t('admin.setAiTestFailed'), 'error');
    } finally {
      aiTestBusy = false;
    }
  }

  // Bereiche der Einstellungsseite. Der sichtbare Bereich steht in ?s= —
  // so bleibt er bei Reload/Deep-Link erhalten. Alle Felder liegen im Script,
  // ein Bereichswechsel verwirft also KEINE Eingaben, und „Speichern“ schickt
  // stets den kompletten Stand.
  const sections = [
    { id: 'instanz', label: 'admin.setSecInstance', hint: 'admin.setSecInstanceHint' },
    { id: 'anmeldung', label: 'admin.setSecAuth', hint: 'admin.setSecAuthHint' },
    { id: 'medien', label: 'admin.setSecMedia', hint: 'admin.setSecMediaHint' },
    { id: 'foederation', label: 'admin.federation', hint: 'admin.setSecFederationHint' },
    { id: 'live', label: 'admin.setSecLive', hint: 'admin.setSecLiveHint' },
    { id: 'mitteilungen', label: 'admin.setSecNotify', hint: 'admin.setSecNotifyHint' },
    { id: 'rechtliches', label: 'admin.setSecLegal', hint: 'admin.setSecLegalHint' },
  ] as const satisfies readonly { id: string; label: MessageKey; hint: MessageKey }[];
  type SectionId = (typeof sections)[number]['id'];

  const initialSection = sections.find((x) => x.id === page.url.searchParams.get('s'))?.id;
  let active = $state<SectionId>(initialSection ?? 'instanz');

  function selectSection(id: SectionId) {
    active = id;
    const url = new URL(page.url.href);
    url.searchParams.set('s', id);
    replaceState(url, {});
  }

  const inputClass =
    'border-line bg-surface-2 focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none';
</script>

<svelte:head>
  <title>{pageTitle(t('admin.setPageTitle'))}</title>
</svelte:head>

<div class="grid gap-6 lg:grid-cols-[15rem_minmax(0,1fr)] lg:items-start">
  <!-- Bereichswahl: mobil umbrechende Chips, ab lg eine mitlaufende Spalte -->
  <nav
    class="flex flex-wrap gap-2 lg:sticky lg:top-[calc(4.5rem+var(--mt-safe-top))] lg:flex-col lg:flex-nowrap"
  >
    {#each sections as section (section.id)}
      <button
        type="button"
        onclick={() => selectSection(section.id)}
        class="rounded-xl border px-3 py-2 text-left text-sm transition-colors {active ===
        section.id
          ? 'border-accent bg-accent/10 text-zinc-100'
          : 'border-line hover:bg-surface-2 text-zinc-400'}"
      >
        <span class="block font-medium">{t(section.label)}</span>
        <span class="hidden text-xs text-zinc-500 lg:block">{t(section.hint)}</span>
      </button>
    {/each}
  </nav>

  <form onsubmit={save} class="min-w-0 space-y-6">
    {#if active === 'instanz'}
      <section class="border-line bg-surface-2/50 space-y-4 rounded-2xl border p-5">
        <h2 class="font-semibold">{t('admin.setSecInstance')}</h2>
        <label class="block max-w-md">
          <span class="mb-1 block text-sm text-zinc-400">{t('common.name')}</span>
          <input type="text" bind:value={instanceName} required maxlength="64" class={inputClass} />
        </label>
        <label class="block">
          <span class="mb-1 block text-sm text-zinc-400">{t('common.description')}</span>
          <textarea bind:value={instanceDescription} rows="2" maxlength="500" class={inputClass}
          ></textarea>
        </label>
        <div class="block max-w-md">
          <span class="mb-1 block text-sm text-zinc-400">{t('admin.setAccent')}</span>
          <div class="flex items-center gap-2">
            <!-- Nativer Farbwähler + Hex-Feld: beide schreiben dieselbe Variable,
                 die Vorschau unten zeigt sie sofort. -->
            <input
              type="color"
              value={accentPreview}
              oninput={(event) => (accentColor = event.currentTarget.value)}
              aria-label={t('admin.setAccentPick')}
              class="border-line bg-surface h-10 w-14 shrink-0 cursor-pointer rounded-xl border p-1"
            />
            <input
              type="text"
              bind:value={accentColor}
              maxlength="7"
              spellcheck="false"
              placeholder={DEFAULT_ACCENT_COLOR}
              aria-label={t('admin.setAccentHex')}
              class="{inputClass} font-mono"
            />
            <button
              type="button"
              onclick={() => (accentColor = DEFAULT_ACCENT_COLOR)}
              disabled={accentColor.toLowerCase() === DEFAULT_ACCENT_COLOR}
              class="border-line hover:bg-surface-3 shrink-0 rounded-xl border px-3 py-2 text-sm whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-40"
            >
              {t('admin.setAccentReset')}
            </button>
          </div>
          {#if accentValid}
            <p class="mt-2 flex items-center gap-2 text-xs text-zinc-500">
              <span
                class="border-line inline-block h-4 w-8 rounded border"
                style="background: {accentPreview}"
              ></span>
              {t('admin.setAccentPreview')}
            </p>
            {#if contrast.whiteOnAccent < WCAG_AA_TEXT}
              <p class="mt-1 text-xs text-amber-400">
                {t('admin.setAccentContrastWhite', { ratio: formatRatio(contrast.whiteOnAccent) })}
              </p>
            {/if}
            {#if contrast.textOnDark < WCAG_AA_TEXT}
              <p class="mt-1 text-xs text-amber-400">
                {t('admin.setAccentContrastDark', { ratio: formatRatio(contrast.textOnDark) })}
              </p>
            {/if}
            {#if contrast.textOnLight < WCAG_AA_TEXT}
              <p class="mt-1 text-xs text-amber-400">
                {t('admin.setAccentContrastLight', { ratio: formatRatio(contrast.textOnLight) })}
              </p>
            {/if}
          {:else}
            <p class="mt-2 text-xs text-red-400">
              {t('admin.setAccentInvalid', { color: DEFAULT_ACCENT_COLOR })}
            </p>
          {/if}
        </div>
        <div class="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">{t('admin.setRegistration')}</span>
            <Select
              bind:value={registrationMode}
              options={[
                { value: 'open', label: t('admin.setRegOpen') },
                { value: 'closed', label: t('admin.setRegClosed') },
              ]}
              class={inputClass}
            />
          </label>
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">{t('admin.setUploadLimit')}</span>
            <input type="number" bind:value={maxUploadMb} min="1" class={inputClass} />
          </label>
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">{t('admin.setChannelsPerUser')}</span>
            <input type="number" bind:value={maxChannelsPerUser} min="1" class={inputClass} />
          </label>
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">{t('admin.setFailedRetention')}</span>
            <input
              type="number"
              bind:value={failedVideoRetentionDays}
              min="0"
              max="365"
              class={inputClass}
            />
            <span class="mt-1 block text-xs text-zinc-500">
              {t('admin.setFailedRetentionHint')}
            </span>
          </label>
          <div class="flex flex-wrap items-center gap-3 sm:col-span-3">
            <button
              type="button"
              onclick={() => void runCleanup()}
              disabled={cleanupBusy}
              class="border-line bg-surface hover:bg-surface-3 rounded-lg border px-4 py-2 text-sm font-medium disabled:opacity-50"
            >
              {cleanupBusy ? t('admin.setCleanupRunning') : t('admin.setCleanupRun')}
            </button>
            <span class="text-xs text-zinc-500">{t('admin.setCleanupHint')}</span>
          </div>
          <div class="sm:col-span-3">
            <span class="mb-1 block text-sm text-zinc-400">
              {t('admin.setDefaultQuotas')}
              <span class="text-zinc-500">{t('admin.setDefaultQuotasHint')}</span>
            </span>
            <div class="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
              <span class="inline-flex items-center gap-2">
                {t('admin.setVideoQuota')}
                <QuotaInput
                  value={defaultVideoQuotaBytes}
                  label={t('admin.setDefaultVideoQuota')}
                  onchange={(v) => (defaultVideoQuotaBytes = v)}
                />
              </span>
              <span class="inline-flex items-center gap-2">
                {t('admin.setDailyLimit')}
                <QuotaInput
                  value={defaultVideoQuotaDailyBytes}
                  label={t('admin.setDefaultDailyLimit')}
                  onchange={(v) => (defaultVideoQuotaDailyBytes = v)}
                />
              </span>
            </div>
          </div>
          <label class="flex items-center gap-2 text-sm sm:col-span-2">
            <input type="checkbox" bind:checked={downloadsEnabled} class="accent-accent h-4 w-4" />
            {t('admin.setDownloads')}
          </label>
        </div>
      </section>
      <section class="border-line bg-surface-2/50 space-y-4 rounded-2xl border p-5">
        <h2 class="font-semibold">{t('admin.setSensitive')}</h2>
        <label class="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            bind:checked={sensitiveHideFromDiscovery}
            class="accent-accent mt-0.5 h-4 w-4 shrink-0"
          />
          <span>{t('admin.setSensitiveHide')}</span>
        </label>
        <p class="-mt-1 max-w-prose text-xs text-zinc-500">
          {t('admin.setSensitiveHint')}
        </p>
      </section>
    {:else if active === 'anmeldung'}
      <section class="border-line bg-surface-2/50 space-y-4 rounded-2xl border p-5">
        <h2 class="font-semibold">{t('admin.setSecAuth')}</h2>
        <div class="flex gap-6">
          <label class="flex items-center gap-2 text-sm">
            <input type="checkbox" bind:checked={authLocalEnabled} class="accent-accent h-4 w-4" />
            {t('admin.setAuthLocal')}
          </label>
          <label class="flex items-center gap-2 text-sm">
            <input type="checkbox" bind:checked={authOidcEnabled} class="accent-accent h-4 w-4" />
            OIDC / SSO
          </label>
        </div>
        <p class="max-w-prose text-xs text-zinc-500">
          {t('admin.setAuthOneRequired')}
        </p>
        <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <label class="block sm:col-span-2">
            <span class="mb-1 block text-sm text-zinc-400">{t('admin.setOidcIssuer')}</span>
            <input
              type="url"
              bind:value={oidcIssuerUrl}
              placeholder="https://sso.example.com/realms/…"
              class={inputClass}
            />
          </label>
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">{t('admin.setOidcClientId')}</span>
            <input type="text" bind:value={oidcClientId} class={inputClass} />
          </label>
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">
              {t('admin.setOidcClientSecret')}
              {saved.oidcClientSecretSet ? t('admin.setSecretKept') : ''}
            </span>
            <input
              type="password"
              bind:value={oidcClientSecret}
              autocomplete="new-password"
              class={inputClass}
            />
          </label>
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">{t('admin.setOidcSync')}</span>
            <input
              type="number"
              bind:value={oidcSyncIntervalMinutes}
              min="5"
              max="1440"
              class={inputClass}
            />
          </label>
        </div>
      </section>
    {:else if active === 'medien'}
      <section class="border-line bg-surface-2/50 space-y-4 rounded-2xl border p-5">
        <h2 class="font-semibold">{t('admin.setTranscodeHeading')}</h2>
        <p class="max-w-prose text-xs text-zinc-500">
          {t('admin.setTranscodeHint')}
        </p>

        <div>
          <span class="mb-1 block text-sm text-zinc-400">{t('admin.setUploadFormats')}</span>
          <div class="flex flex-wrap gap-x-5 gap-y-2">
            {#each uploadFormatOptions as format (format)}
              <label class="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  class="accent-accent h-4 w-4"
                  checked={uploadFormats.includes(format)}
                  onchange={(e) => toggleFormat(format, e.currentTarget.checked)}
                />
                {format}
              </label>
            {/each}
          </div>
          {#if uploadFormats.length === 0}
            <p class="text-accent-text mt-1 text-xs">{t('admin.setUploadFormatsRequired')}</p>
          {/if}
        </div>

        <div>
          <span class="mb-1 block text-sm text-zinc-400">
            {t('admin.setLadder')}
          </span>
          <div class="flex flex-wrap gap-x-5 gap-y-2">
            {#each transcodeLadderHeights as height (height)}
              <label class="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  class="accent-accent h-4 w-4"
                  checked={transcodeLadder.includes(height)}
                  onchange={(e) => toggleRung(height, e.currentTarget.checked)}
                />
                {height}p
              </label>
            {/each}
          </div>
          {#if transcodeLadder.length === 0}
            <p class="text-accent-text mt-1 text-xs">{t('admin.setLadderRequired')}</p>
          {/if}
        </div>

        <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">{t('admin.setPreset')}</span>
            <Select
              bind:value={transcodePreset}
              options={transcodePresets.map((preset) => ({ value: preset, label: preset }))}
              class={inputClass}
            />
          </label>
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">{t('admin.setCrf')}</span>
            <input type="number" bind:value={transcodeCrf} min="0" max="51" class={inputClass} />
          </label>
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">{t('admin.setSegment')}</span>
            <input
              type="number"
              bind:value={transcodeSegmentSeconds}
              min="1"
              max="30"
              class={inputClass}
            />
          </label>
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">{t('admin.setAudioBitrate')}</span>
            <input
              type="number"
              bind:value={transcodeAudioBitrateKbps}
              min="32"
              max="512"
              class={inputClass}
            />
          </label>
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">{t('admin.setShortMax')}</span>
            <input
              type="number"
              bind:value={shortMaxSeconds}
              min="1"
              max="600"
              class={inputClass}
            />
          </label>
        </div>

        <label class="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            bind:checked={transcodeAllowStreamCopy}
            class="accent-accent h-4 w-4"
          />
          {t('admin.setStreamCopy')}
        </label>

        <label class="block max-w-xs">
          <span class="mb-1 block text-sm text-zinc-400">{t('admin.setAutoCaptionLang')}</span>
          <input
            type="text"
            bind:value={autoCaptionLang}
            placeholder={t('admin.setAutoCaptionLangPlaceholder')}
            class={inputClass}
          />
          <span class="mt-1 block max-w-prose text-xs text-zinc-500">
            {t('admin.setAutoCaptionHint')}
          </span>
        </label>

        {#if autoCaptionLang.trim() !== ''}
          <label class="block max-w-xs">
            <span class="mb-1 block text-sm text-zinc-400">{t('admin.setAutoCaptionScope')}</span>
            <Select
              bind:value={autoCaptionScope}
              options={[
                { value: 'all', label: t('admin.setScopeAll') },
                { value: 'videos', label: t('admin.setScopeVideos') },
                { value: 'shorts', label: t('admin.setScopeShorts') },
                { value: 'none', label: t('admin.setScopeNone') },
              ]}
              class={inputClass}
            />
            <span class="mt-1 block max-w-prose text-xs text-zinc-500">
              {t('admin.setAutoCaptionScopeHint')}
            </span>
          </label>
        {/if}
      </section>
      <section class="border-line bg-surface-2/50 space-y-4 rounded-2xl border p-5">
        <h2 class="font-semibold">{t('admin.setAiHeading')}</h2>
        <p class="max-w-prose text-xs text-zinc-500">{t('admin.setAiHint')}</p>
        <label class="flex items-center gap-2 text-sm">
          <input type="checkbox" bind:checked={aiEnabled} class="accent-accent h-4 w-4" />
          {t('admin.setAiEnabled')}
        </label>
        <div class="grid gap-4 sm:grid-cols-2">
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">{t('admin.setAiUrl')}</span>
            <input
              type="url"
              bind:value={aiApiUrl}
              placeholder="https://llm.example.org/v1"
              class={inputClass}
            />
          </label>
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">
              {t('admin.setAiKey')}
              {saved.aiApiKeySet ? t('admin.setSecretKept') : ''}
            </span>
            <input
              type="password"
              bind:value={aiApiKey}
              autocomplete="new-password"
              class={inputClass}
            />
          </label>
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">{t('admin.setAiTranscribeModel')}</span>
            <input
              type="text"
              bind:value={aiTranscribeModel}
              placeholder="qwen3-asr"
              class={inputClass}
            />
            <span class="mt-1 block text-xs text-zinc-500">
              {t('admin.setAiTranscribeModelHint')}
            </span>
          </label>
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">{t('admin.setAiChatModel')}</span>
            <input
              type="text"
              bind:value={aiChatModel}
              placeholder="qwen4-35b-a3b"
              class={inputClass}
            />
            <span class="mt-1 block text-xs text-zinc-500">{t('admin.setAiChatModelHint')}</span>
          </label>
        </div>
        <label class="flex items-start gap-3">
          <input
            type="checkbox"
            bind:checked={aiSpeakerSplit}
            class="accent-accent mt-0.5 h-4 w-4"
          />
          <span>
            <span class="block text-sm">{t('admin.setAiSpeakerSplit')}</span>
            <span class="mt-1 block text-xs text-zinc-500">{t('admin.setAiSpeakerSplitHint')}</span>
          </span>
        </label>
        <div class="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onclick={() => void testAi()}
            disabled={aiTestBusy}
            class="border-line bg-surface hover:bg-surface-3 rounded-lg border px-4 py-2 text-sm font-medium disabled:opacity-50"
          >
            {aiTestBusy ? t('admin.setAiTesting') : t('admin.setAiTest')}
          </button>
          <span class="text-xs text-zinc-500">{t('admin.setAiTestHint')}</span>
        </div>
        {#if aiTestResult}
          <p class="text-sm text-emerald-400" role="status">
            {t('admin.setAiTestOk', { models: aiTestResult.models.join(', ') || '–' })}
            {#if aiTestResult.chatMs !== null}
              {t('admin.setAiTestChat', { ms: aiTestResult.chatMs })}
            {/if}
          </p>
        {/if}
      </section>
      <section class="border-line bg-surface-2/50 space-y-4 rounded-2xl border p-5">
        <h2 class="font-semibold">Import (yt-dlp)</h2>
        <p class="max-w-prose text-xs text-zinc-500">
          {t('admin.setCookiesIntro1')} <code>cookies.txt</code>{t('admin.setCookiesIntro2')}
          <code>--cookies</code>{t('admin.setCookiesIntro3')}
        </p>

        <div class="flex flex-wrap items-center gap-3">
          <label
            class="border-line bg-surface-2 hover:bg-surface-3 cursor-pointer rounded-lg border px-4 py-2 text-sm font-medium"
          >
            {t('admin.setCookiesPick')}
            <input type="file" accept=".txt,text/plain" onchange={pickCookiesFile} class="hidden" />
          </label>

          {#if ytdlpCookiesName}
            <span class="text-sm text-emerald-400">
              {t('admin.setCookiesPending', { name: ytdlpCookiesName })}
            </span>
          {:else if saved.ytdlpCookiesTxtSet}
            <span class="text-sm text-zinc-400">{t('admin.setCookiesStored')}</span>
            <button
              type="button"
              onclick={removeCookies}
              class="border-line hover:bg-surface-3 rounded-lg border px-3 py-1.5 text-sm text-red-400"
            >
              {t('common.remove')}
            </button>
          {:else}
            <span class="text-sm text-zinc-500">{t('admin.setCookiesNone')}</span>
          {/if}
        </div>

        <p class="max-w-prose text-xs text-zinc-500">
          {t('admin.setCookiesWarning')}
        </p>
      </section>
    {:else if active === 'foederation'}
      <section class="border-line bg-surface-2/50 space-y-4 rounded-2xl border p-5">
        <h2 class="font-semibold">{t('admin.federation')}</h2>
        <label class="flex items-center gap-2 text-sm">
          <input type="checkbox" bind:checked={federationEnabled} class="accent-accent h-4 w-4" />
          {t('admin.setFedEnabled')}
        </label>
        <p class="max-w-prose text-xs text-zinc-500">
          {t('admin.setFedHint')}
        </p>
        <label class="flex items-center gap-2 text-sm">
          <input type="checkbox" bind:checked={remoteVideosOnHome} class="accent-accent h-4 w-4" />
          {t('admin.setFedHome')}
        </label>
        <p class="max-w-prose text-xs text-zinc-500">
          {t('admin.setFedHomeHint')}
        </p>
        <label class="flex items-center gap-2 text-sm">
          <input type="checkbox" bind:checked={remoteShortsInFeed} class="accent-accent h-4 w-4" />
          {t('admin.setFedShorts')}
        </label>
        <p class="max-w-prose text-xs text-zinc-500">
          {t('admin.setFedShortsHint')}
        </p>
        <label class="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            bind:checked={remoteMediaProxyEnabled}
            class="accent-accent h-4 w-4"
          />
          {t('admin.setFedProxy')}
        </label>
        <p class="max-w-prose text-xs text-zinc-500">
          {t('admin.setFedProxyHint1')}
          <code>Access-Control-Allow-Origin</code>{t('admin.setFedProxyHint2')}
        </p>
        <label class="block">
          <span class="mb-1 block text-sm text-zinc-400">
            {t('admin.setFedBlocked')}
          </span>
          <textarea
            bind:value={federationBlockedDomainsText}
            rows="4"
            placeholder={t('admin.setFedBlockedPlaceholder')}
            class={inputClass}></textarea>
        </label>
      </section>
    {:else if active === 'live'}
      <section class="border-line bg-surface-2/50 space-y-4 rounded-2xl border p-5">
        <h2 class="font-semibold">Livestreaming (MediaMTX)</h2>
        <label class="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            bind:checked={livestreamingEnabled}
            class="accent-accent h-4 w-4"
          />
          {t('admin.setLiveEnabled')}
        </label>
        <p class="max-w-prose text-xs text-zinc-500">
          {t('admin.setLiveHint')}
        </p>
        <label class="block">
          <span class="mb-1 block text-sm text-zinc-400">{t('admin.setLivePermission')}</span>
          <Select
            bind:value={livestreamPermission}
            options={[
              { value: 'all', label: t('admin.setLiveAll') },
              { value: 'selected', label: t('admin.setLiveSelected') },
            ]}
            wrapperClass="max-w-xs"
            class={inputClass}
          />
        </label>
        <label class="flex items-center gap-2 text-sm">
          <input type="checkbox" bind:checked={liveRestreamEnabled} class="accent-accent h-4 w-4" />
          {t('admin.setLiveRestream')}
        </label>
        <p class="max-w-prose text-xs text-zinc-500">
          {t('admin.setLiveRestreamHint')}
        </p>
        <label class="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            bind:checked={liveRestreamAudioBridge}
            disabled={!liveRestreamEnabled}
            class="accent-accent h-4 w-4"
          />
          {t('admin.setLiveAudioBridge')}
        </label>
        <p class="max-w-prose text-xs text-zinc-500">
          {t('admin.setLiveAudioBridgeHint')}
        </p>
        <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">{t('admin.setMtxApi')}</span>
            <input
              type="text"
              bind:value={mediamtxApiUrl}
              placeholder="http://127.0.0.1:9997"
              class={inputClass}
            />
          </label>
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">
              {t('admin.setMtxSecret')}
              {saved.mediamtxAuthSecretSet ? t('admin.setSecretKept') : ''}
            </span>
            <input
              type="password"
              bind:value={mediamtxAuthSecret}
              autocomplete="new-password"
              placeholder={t('admin.setMtxSecretPlaceholder')}
              class={inputClass}
            />
          </label>
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">{t('admin.setMtxRtmp')}</span>
            <input
              type="text"
              bind:value={mediamtxRtmpUrl}
              placeholder="rtmp://host:1935"
              class={inputClass}
            />
          </label>
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">{t('admin.setMtxWebrtc')}</span>
            <input
              type="text"
              bind:value={mediamtxWhipUrl}
              placeholder="http://host:8889"
              class={inputClass}
            />
          </label>
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">{t('admin.setMtxHls')}</span>
            <input
              type="text"
              bind:value={mediamtxHlsUrl}
              placeholder="http://host:8888"
              class={inputClass}
            />
          </label>
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">{t('admin.setMtxMoq')}</span>
            <input
              type="text"
              bind:value={mediamtxMoqUrl}
              placeholder="https://host:8892"
              class={inputClass}
            />
            <span class="mt-1 block text-xs text-zinc-500">
              {t('admin.setMtxMoqHint1')} <em>{t('admin.setMtxMoqAnd')}</em>
              {t('admin.setMtxMoqHint2')} <code>mediamtx.yml</code>{t('admin.setMtxMoqHint3')}
            </span>
          </label>
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">
              {t('admin.setMtxRecordDir')}
            </span>
            <input
              type="text"
              bind:value={mediamtxRecordDir}
              placeholder="/data/recordings"
              class={inputClass}
            />
          </label>
        </div>
      </section>
    {:else if active === 'mitteilungen'}
      <section class="border-line bg-surface-2/50 space-y-4 rounded-2xl border p-5">
        <h2 class="font-semibold">{t('admin.setPushHeading')}</h2>
        <p class="max-w-prose text-xs text-zinc-500">
          {t('admin.setPushHint')}
        </p>
        <label class="block">
          <span class="mb-1 block text-sm text-zinc-400">
            {t('admin.setFcmJson')}
            {saved.fcmServiceAccountJsonSet ? t('admin.setSecretKept') : ''}
          </span>
          <textarea
            bind:value={fcmServiceAccountJson}
            rows="4"
            autocomplete="off"
            placeholder={'{"type":"service_account","project_id":"…"}'}
            class="{inputClass} font-mono text-xs"></textarea>
        </label>
      </section>
      <section class="border-line bg-surface-2/50 space-y-4 rounded-2xl border p-5">
        <h2 class="font-semibold">{t('admin.setMailHeading')}</h2>
        <p class="max-w-prose text-xs text-zinc-500">
          {t('admin.setMailHint')}
        </p>
        <label class="block">
          <span class="mb-1 block text-sm text-zinc-400">
            {t('admin.setSmtpUrl')}
            {saved.smtpUrlSet ? t('admin.setSecretKept') : ''}
          </span>
          <input
            type="password"
            bind:value={smtpUrl}
            autocomplete="off"
            placeholder={t('admin.setSmtpPlaceholder')}
            class={inputClass}
          />
          <span class="mt-1 block max-w-prose text-xs text-zinc-500">
            {t('admin.setSmtpHint')}
          </span>
        </label>
        <label class="block max-w-md">
          <span class="mb-1 block text-sm text-zinc-400">{t('admin.setMailFrom')}</span>
          <input
            type="text"
            bind:value={mailFrom}
            placeholder="MeshTube <no-reply@meshtube.eu>"
            class={inputClass}
          />
        </label>
        <label class="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            bind:checked={requireEmailVerification}
            class="accent-accent h-4 w-4"
          />
          {t('admin.setRequireVerification')}
        </label>
        <p class="-mt-1 max-w-prose text-xs text-zinc-500">
          {t('admin.setRequireVerificationHint')}
        </p>
        <button
          type="button"
          onclick={() => void sendTestMail()}
          disabled={testMailBusy}
          class="border-line bg-surface hover:bg-surface-3 rounded-lg border px-4 py-2 text-sm font-medium disabled:opacity-50"
        >
          {testMailBusy ? t('admin.setTestMailSending') : t('admin.setTestMail')}
        </button>
      </section>
    {:else if active === 'rechtliches'}
      <section class="border-line bg-surface-2/50 space-y-4 rounded-2xl border p-5">
        <h2 class="font-semibold">{t('admin.setSecLegal')}</h2>
        <p class="-mt-2 max-w-prose text-sm text-zinc-400">
          {t('admin.setLegalIntro1')} <strong>{t('admin.setLegalIntroUrl')}</strong>
          {t('admin.setLegalIntro2')} <strong>{t('admin.setLegalIntroOr')}</strong>
          {t('admin.setLegalIntro3')}
        </p>
        {#each [{ id: 'imprint', label: t('legal.imprint'), rows: 6 }, { id: 'privacy', label: t('legal.privacy'), rows: 6 }, { id: 'terms', label: t('legal.terms'), rows: 6 }, { id: 'contact', label: t('legal.contact'), rows: 4 }] as f (f.id)}
          <div class="border-line space-y-2 rounded-xl border p-3">
            <span class="block text-sm font-medium">{f.label}</span>
            {#if f.id === 'imprint'}
              <input
                type="url"
                bind:value={imprintUrl}
                placeholder={t('admin.setLegalUrlPlaceholder')}
                class={inputClass}
              />
              <textarea
                bind:value={imprint}
                rows={f.rows}
                maxlength="20000"
                placeholder={t('admin.setLegalTextPlaceholder')}
                class={inputClass}></textarea>
            {:else if f.id === 'privacy'}
              <input
                type="url"
                bind:value={privacyPolicyUrl}
                placeholder={t('admin.setLegalUrlPlaceholder')}
                class={inputClass}
              />
              <textarea
                bind:value={privacyPolicy}
                rows={f.rows}
                maxlength="20000"
                placeholder={t('admin.setLegalTextPlaceholder')}
                class={inputClass}></textarea>
            {:else if f.id === 'terms'}
              <input
                type="url"
                bind:value={termsUrl}
                placeholder={t('admin.setLegalUrlPlaceholder')}
                class={inputClass}
              />
              <textarea
                bind:value={terms}
                rows={f.rows}
                maxlength="20000"
                placeholder={t('admin.setLegalTextPlaceholder')}
                class={inputClass}></textarea>
            {:else}
              <input
                type="url"
                bind:value={contactUrl}
                placeholder={t('admin.setLegalUrlPlaceholder')}
                class={inputClass}
              />
              <textarea
                bind:value={contact}
                rows={f.rows}
                maxlength="20000"
                placeholder={t('admin.setLegalTextPlaceholder')}
                class={inputClass}></textarea>
            {/if}
          </div>
        {/each}
      </section>
    {/if}

    <div
      class="border-line bg-surface/95 flex flex-wrap items-center gap-x-4 gap-y-2 border-t pt-4 backdrop-blur sm:sticky sm:bottom-0 sm:pb-4"
    >
      <button
        type="submit"
        disabled={saving}
        class="bg-accent hover:bg-accent-hover rounded-lg px-6 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
      >
        {saving ? t('admin.saving') : t('common.save')}
      </button>
      <span class="text-xs text-zinc-500">
        {t('admin.setSaveAllHint')}
      </span>
    </div>
  </form>
</div>
