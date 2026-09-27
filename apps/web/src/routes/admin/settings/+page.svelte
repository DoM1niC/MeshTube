<script lang="ts">
  import { apiFetch } from '$lib/api';
  import QuotaInput from '$lib/components/QuotaInput.svelte';
  import Select from '$lib/components/Select.svelte';
  import { invalidateAll, replaceState } from '$app/navigation';
  import { page } from '$app/state';
  import { confirmDialog, toast } from '$lib/ui.svelte';
  import {
    DEFAULT_ACCENT_COLOR,
    uploadFormatOptions,
    transcodePresets,
    transcodeLadderHeights,
  } from '@meshtube/shared/constants';
  import { pageTitle } from '$lib/instance.svelte';

  let { data } = $props();
  // Startwerte der Formularfelder — bewusst ein Snapshot der ersten Ladung.
  const s = data.settings!;
  // Gespeicherter Stand für die „(gesetzt)“-Hinweise der Secrets: muss nach
  // invalidateAll() mitziehen, sonst zeigt die Seite noch den alten Zustand.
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
  let registrationMode = $state(s.registrationMode);
  let authLocalEnabled = $state(s.authLocalEnabled);
  let authOidcEnabled = $state(s.authOidcEnabled);
  let oidcIssuerUrl = $state(s.oidcIssuerUrl);
  let oidcClientId = $state(s.oidcClientId);
  let oidcClientSecret = $state('');
  let oidcSyncIntervalMinutes = $state(s.oidcSyncIntervalMinutes);
  let maxUploadMb = $state(s.maxUploadMb);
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
        ytdlpCookiesTxt, // leer = unverändert
        fcmServiceAccountJson, // leer = unverändert
        smtpUrl, // leer = unverändert
        mailFrom,
        requireEmailVerification,
      }),
    });
    saving = false;
    if (res.ok) {
      toast('Einstellungen gespeichert.', 'success');
      oidcClientSecret = '';
      mediamtxAuthSecret = '';
      fcmServiceAccountJson = '';
      smtpUrl = '';
      ytdlpCookiesTxt = '';
      ytdlpCookiesName = '';
      await invalidateAll();
    } else {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      toast(body?.error?.message ?? 'Speichern fehlgeschlagen.', 'error');
    }
  }

  // cookies.txt einlesen — der Inhalt geht erst beim Speichern an den Server.
  async function pickCookiesFile(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    const text = await file.text();
    if (!text.includes('\t') && !text.trim().startsWith('#')) {
      toast('Das sieht nicht nach einer cookies.txt im Netscape-Format aus.', 'error');
      input.value = '';
      return;
    }
    ytdlpCookiesTxt = text;
    ytdlpCookiesName = file.name;
  }

  async function removeCookies() {
    const ok = await confirmDialog({
      title: 'Cookies entfernen?',
      message:
        'Importe laufen danach wieder ohne Anmeldung — Videos mit Altersfreigabe schlagen dann fehl.',
      confirmLabel: 'Entfernen',
      danger: true,
    });
    if (!ok) return;
    const res = await apiFetch('/api/v1/admin/settings/ytdlp-cookies', { method: 'DELETE' });
    if (res.ok) {
      ytdlpCookiesTxt = '';
      ytdlpCookiesName = '';
      toast('Cookies entfernt.', 'success');
      await invalidateAll();
    } else {
      toast('Entfernen fehlgeschlagen.', 'error');
    }
  }

  // SMTP prüfen: Test-Mail an die eigene Admin-Adresse (nutzt den GESPEICHERTEN Stand)
  async function sendTestMail() {
    if (testMailBusy) return;
    testMailBusy = true;
    try {
      const res = await apiFetch('/api/v1/admin/settings/test-mail', { method: 'POST' });
      if (res.ok) {
        toast('Test-Mail verschickt — prüfe dein Postfach.', 'success');
      } else {
        const body = (await res.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        toast(body?.error?.message ?? 'Test-Mail fehlgeschlagen.', 'error');
      }
    } finally {
      testMailBusy = false;
    }
  }

  // Bereiche der Einstellungsseite. Der sichtbare Bereich steht in ?s= —
  // so bleibt er bei Reload/Deep-Link erhalten. Alle Felder liegen im Script,
  // ein Bereichswechsel verwirft also KEINE Eingaben, und „Speichern“ schickt
  // stets den kompletten Stand.
  const sections = [
    { id: 'instanz', label: 'Instanz', hint: 'Name, Registrierung, Kontingente' },
    { id: 'anmeldung', label: 'Anmeldung', hint: 'Lokal & OIDC/SSO' },
    { id: 'medien', label: 'Medien', hint: 'Transkodierung, Upload, Import' },
    { id: 'foederation', label: 'Föderation', hint: 'ActivityPub & Blocklist' },
    { id: 'live', label: 'Livestreaming', hint: 'MediaMTX-Anbindung' },
    { id: 'mitteilungen', label: 'Mitteilungen', hint: 'Push & E-Mail' },
    { id: 'rechtliches', label: 'Rechtliches', hint: 'Impressum, Datenschutz, AGB' },
  ] as const;
  type SectionId = (typeof sections)[number]['id'];

  const initialSection = sections.find((x) => x.id === page.url.searchParams.get('s'))?.id;
  let active = $state<SectionId>(initialSection ?? 'instanz');

  function selectSection(id: SectionId) {
    active = id;
    const url = new URL(page.url);
    url.searchParams.set('s', id);
    replaceState(url, {});
  }

  const inputClass =
    'border-line bg-surface-2 focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none';
</script>

<svelte:head>
  <title>{pageTitle('Admin: Einstellungen')}</title>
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
        <span class="block font-medium">{section.label}</span>
        <span class="hidden text-xs text-zinc-500 lg:block">{section.hint}</span>
      </button>
    {/each}
  </nav>

  <form onsubmit={save} class="min-w-0 space-y-6">
    {#if active === 'instanz'}
      <section class="border-line bg-surface-2/50 space-y-4 rounded-2xl border p-5">
        <h2 class="font-semibold">Instanz</h2>
        <label class="block max-w-md">
          <span class="mb-1 block text-sm text-zinc-400">Name</span>
          <input type="text" bind:value={instanceName} required maxlength="64" class={inputClass} />
        </label>
        <label class="block">
          <span class="mb-1 block text-sm text-zinc-400">Beschreibung</span>
          <textarea bind:value={instanceDescription} rows="2" maxlength="500" class={inputClass}
          ></textarea>
        </label>
        <div class="block max-w-md">
          <span class="mb-1 block text-sm text-zinc-400">Akzentfarbe</span>
          <div class="flex items-center gap-2">
            <!-- Nativer Farbwähler + Hex-Feld: beide schreiben dieselbe Variable,
                 die Vorschau unten zeigt sie sofort. -->
            <input
              type="color"
              value={accentPreview}
              oninput={(event) => (accentColor = event.currentTarget.value)}
              aria-label="Akzentfarbe wählen"
              class="border-line bg-surface h-10 w-14 shrink-0 cursor-pointer rounded-xl border p-1"
            />
            <input
              type="text"
              bind:value={accentColor}
              maxlength="7"
              spellcheck="false"
              placeholder={DEFAULT_ACCENT_COLOR}
              aria-label="Akzentfarbe als Hex-Wert"
              class="{inputClass} font-mono"
            />
            <button
              type="button"
              onclick={() => (accentColor = DEFAULT_ACCENT_COLOR)}
              disabled={accentColor.toLowerCase() === DEFAULT_ACCENT_COLOR}
              class="border-line hover:bg-surface-3 shrink-0 rounded-xl border px-3 py-2 text-sm whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-40"
            >
              Standard
            </button>
          </div>
          {#if accentValid}
            <p class="mt-2 flex items-center gap-2 text-xs text-zinc-500">
              <span
                class="border-line inline-block h-4 w-8 rounded border"
                style="background: {accentPreview}"
              ></span>
              Vorschau — nach dem Speichern gilt sie für Buttons, Links und aktive Zustände.
            </p>
          {:else}
            <p class="mt-2 text-xs text-red-400">
              Bitte einen Hex-Farbwert wie {DEFAULT_ACCENT_COLOR} angeben.
            </p>
          {/if}
        </div>
        <div class="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">Registrierung</span>
            <Select
              bind:value={registrationMode}
              options={[
                { value: 'open', label: 'Offen' },
                { value: 'closed', label: 'Geschlossen' },
              ]}
              class={inputClass}
            />
          </label>
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">Upload-Limit (MB)</span>
            <input type="number" bind:value={maxUploadMb} min="1" class={inputClass} />
          </label>
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">Kanäle pro Nutzer</span>
            <input type="number" bind:value={maxChannelsPerUser} min="1" class={inputClass} />
          </label>
          <div class="sm:col-span-3">
            <span class="mb-1 block text-sm text-zinc-400">
              Standard-Kontingente neuer Konten
              <span class="text-zinc-500">
                — gelten beim Anlegen; bestehende Nutzer behalten ihren Wert (unter „Nutzer"
                änderbar)
              </span>
            </span>
            <div class="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
              <span class="inline-flex items-center gap-2">
                Videokontingent
                <QuotaInput
                  value={defaultVideoQuotaBytes}
                  label="Standard-Videokontingent"
                  onchange={(v) => (defaultVideoQuotaBytes = v)}
                />
              </span>
              <span class="inline-flex items-center gap-2">
                Tägliches Limit
                <QuotaInput
                  value={defaultVideoQuotaDailyBytes}
                  label="Tägliches Standard-Limit"
                  onchange={(v) => (defaultVideoQuotaDailyBytes = v)}
                />
              </span>
            </div>
          </div>
          <label class="flex items-center gap-2 text-sm sm:col-span-2">
            <input type="checkbox" bind:checked={downloadsEnabled} class="accent-accent h-4 w-4" />
            Video-Downloads erlauben (pro Video zusätzlich abschaltbar)
          </label>
        </div>
      </section>
      <section class="border-line bg-surface-2/50 space-y-4 rounded-2xl border p-5">
        <h2 class="font-semibold">Sensible Inhalte</h2>
        <label class="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            bind:checked={sensitiveHideFromDiscovery}
            class="accent-accent mt-0.5 h-4 w-4 shrink-0"
          />
          <span>Sexuelle und gewalttätige Inhalte von Startseite &amp; Empfehlungen fernhalten</span
          >
        </label>
        <p class="-mt-1 max-w-prose text-xs text-zinc-500">
          Gilt für die Start-Feeds (Videos und Shorts-Reihe) und „Weitere Videos" auf der
          Watch-Seite — unabhängig von der Einstellung des Zuschauers. Im Shorts-Feed (Durchwischen)
          und in der Suche erscheinen die Inhalte weiterhin; dort greifen Warnschirm bzw. die
          persönliche Nutzer-Einstellung wie gewohnt.
        </p>
      </section>
    {:else if active === 'anmeldung'}
      <section class="border-line bg-surface-2/50 space-y-4 rounded-2xl border p-5">
        <h2 class="font-semibold">Anmeldung</h2>
        <div class="flex gap-6">
          <label class="flex items-center gap-2 text-sm">
            <input type="checkbox" bind:checked={authLocalEnabled} class="accent-accent h-4 w-4" />
            Lokale Anmeldung
          </label>
          <label class="flex items-center gap-2 text-sm">
            <input type="checkbox" bind:checked={authOidcEnabled} class="accent-accent h-4 w-4" />
            OIDC / SSO
          </label>
        </div>
        <p class="max-w-prose text-xs text-zinc-500">
          Mindestens ein Anmeldeweg muss aktiv bleiben — der Server erzwingt das.
        </p>
        <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <label class="block sm:col-span-2">
            <span class="mb-1 block text-sm text-zinc-400">OIDC Issuer-URL</span>
            <input
              type="url"
              bind:value={oidcIssuerUrl}
              placeholder="https://sso.example.com/realms/…"
              class={inputClass}
            />
          </label>
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">Client-ID</span>
            <input type="text" bind:value={oidcClientId} class={inputClass} />
          </label>
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">
              Client-Secret {saved.oidcClientSecretSet
                ? '(gesetzt — leer lassen zum Behalten)'
                : ''}
            </span>
            <input
              type="password"
              bind:value={oidcClientSecret}
              autocomplete="new-password"
              class={inputClass}
            />
          </label>
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">Profil-Sync-Intervall (Minuten)</span>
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
        <h2 class="font-semibold">Transkodierung &amp; Upload</h2>
        <p class="max-w-prose text-xs text-zinc-500">
          Gilt für neu eingereihte Videos (Upload &amp; Import). Der Runner erhält diese Werte beim
          Abholen des Jobs; laufende Jobs bleiben unverändert.
        </p>

        <div>
          <span class="mb-1 block text-sm text-zinc-400">Erlaubte Upload-Formate</span>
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
            <p class="text-accent mt-1 text-xs">Mindestens ein Format muss aktiv sein.</p>
          {/if}
        </div>

        <div>
          <span class="mb-1 block text-sm text-zinc-400">
            HLS-Qualitätsstufen (nur Stufen ≤ Quellhöhe werden erzeugt)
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
            <p class="text-accent mt-1 text-xs">Mindestens eine Stufe muss aktiv sein.</p>
          {/if}
        </div>

        <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">x264-Preset</span>
            <Select
              bind:value={transcodePreset}
              options={transcodePresets.map((preset) => ({ value: preset, label: preset }))}
              class={inputClass}
            />
          </label>
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400"
              >CRF (0 = verlustfrei … 51 = schlecht)</span
            >
            <input type="number" bind:value={transcodeCrf} min="0" max="51" class={inputClass} />
          </label>
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">HLS-Segmentlänge (Sekunden)</span>
            <input
              type="number"
              bind:value={transcodeSegmentSeconds}
              min="1"
              max="30"
              class={inputClass}
            />
          </label>
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">Audio-Bitrate (kbit/s)</span>
            <input
              type="number"
              bind:value={transcodeAudioBitrateKbps}
              min="32"
              max="512"
              class={inputClass}
            />
          </label>
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400"
              >Shorts-Erkennung: max. Dauer (Sekunden)</span
            >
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
          Kompatible Quellen (H.264 + AAC) nur remuxen statt neu codieren (schneller)
        </label>

        <label class="block max-w-xs">
          <span class="mb-1 block text-sm text-zinc-400">Auto-Untertitel: Sprache</span>
          <input
            type="text"
            bind:value={autoCaptionLang}
            placeholder="z. B. de — leer = aus"
            class={inputClass}
          />
          <span class="mt-1 block max-w-prose text-xs text-zinc-500">
            Ist ein Sprachcode gesetzt, wird nach Transcoding/Import automatisch eine
            Whisper-Untertitelspur in dieser Sprache erzeugt. Setzt einen konfigurierten
            Whisper-Runner voraus (WHISPER_URL bzw. lokale whisper-CLI).
          </span>
        </label>

        {#if autoCaptionLang.trim() !== ''}
          <label class="block max-w-xs">
            <span class="mb-1 block text-sm text-zinc-400">Auto-Untertitel: Geltungsbereich</span>
            <Select
              bind:value={autoCaptionScope}
              options={[
                { value: 'all', label: 'Alle (Videos + Shorts)' },
                { value: 'videos', label: 'Nur Videos (Shorts ausnehmen)' },
                { value: 'shorts', label: 'Nur Shorts' },
                { value: 'none', label: 'Deaktiviert' },
              ]}
              class={inputClass}
            />
            <span class="mt-1 block max-w-prose text-xs text-zinc-500">
              Legt fest, für welche Inhalte automatisch Untertitel erzeugt werden.
            </span>
          </label>
        {/if}
      </section>
      <section class="border-line bg-surface-2/50 space-y-4 rounded-2xl border p-5">
        <h2 class="font-semibold">Import (yt-dlp)</h2>
        <p class="max-w-prose text-xs text-zinc-500">
          Manche Quellen verlangen eine Anmeldung — etwa YouTube-Videos mit Altersfreigabe („Sign in
          to confirm your age"). Eine hier hinterlegte <code>cookies.txt</code>
          (Netscape-Format, z. B. per Browser-Erweiterung exportiert) gibt der Server bei jedem Import
          an den Runner weiter, der sie als <code>--cookies</code> an yt-dlp übergibt. Sie wird verschlüsselt
          gespeichert und nie wieder an den Browser ausgeliefert.
        </p>

        <div class="flex flex-wrap items-center gap-3">
          <label
            class="border-line bg-surface-2 hover:bg-surface-3 cursor-pointer rounded-lg border px-4 py-2 text-sm font-medium"
          >
            cookies.txt auswählen…
            <input type="file" accept=".txt,text/plain" onchange={pickCookiesFile} class="hidden" />
          </label>

          {#if ytdlpCookiesName}
            <span class="text-sm text-emerald-400">
              {ytdlpCookiesName} — wird beim Speichern übernommen
            </span>
          {:else if saved.ytdlpCookiesTxtSet}
            <span class="text-sm text-zinc-400">Cookies hinterlegt</span>
            <button
              type="button"
              onclick={removeCookies}
              class="border-line hover:bg-surface-3 rounded-lg border px-3 py-1.5 text-sm text-red-400"
            >
              Entfernen
            </button>
          {:else}
            <span class="text-sm text-zinc-500">Keine Cookies hinterlegt</span>
          {/if}
        </div>

        <p class="max-w-prose text-xs text-zinc-500">
          Achtung: Die Datei enthält Sitzungs-Cookies deines Kontos. Nutze am besten ein separates
          Konto — und exportiere die Cookies aus einem privaten Fenster, damit sie nicht ungültig
          werden, wenn du dich dort später abmeldest.
        </p>
      </section>
    {:else if active === 'foederation'}
      <section class="border-line bg-surface-2/50 space-y-4 rounded-2xl border p-5">
        <h2 class="font-semibold">Föderation</h2>
        <label class="flex items-center gap-2 text-sm">
          <input type="checkbox" bind:checked={federationEnabled} class="accent-accent h-4 w-4" />
          Föderation aktiviert (ActivityPub)
        </label>
        <p class="max-w-prose text-xs text-zinc-500">
          Andere Instanzen (z. B. PeerTube) können Kanälen dieser Instanz folgen; Videos
          öffentlicher Kanäle werden an Follower verteilt.
        </p>
        <label class="flex items-center gap-2 text-sm">
          <input type="checkbox" bind:checked={remoteVideosOnHome} class="accent-accent h-4 w-4" />
          Föderierte Abo-Videos auf der Startseite anzeigen
        </label>
        <p class="max-w-prose text-xs text-zinc-500">
          Zeigt Videos abonnierter Kanäle anderer Instanzen in einer eigenen „Aus dem
          Fediverse“-Reihe auf der Startseite.
        </p>
        <label class="flex items-center gap-2 text-sm">
          <input type="checkbox" bind:checked={remoteShortsInFeed} class="accent-accent h-4 w-4" />
          Föderierte Shorts in den Shorts-Feed einmischen
        </label>
        <p class="max-w-prose text-xs text-zinc-500">
          Streut Shorts abonnierter Kanäle anderer Instanzen beim Durchwischen in den Shorts-Feed
          ein (Wiedergabe direkt von der Origin-Instanz; Like wird föderiert).
        </p>
        <label class="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            bind:checked={remoteMediaProxyEnabled}
            class="accent-accent h-4 w-4"
          />
          Medien fremder Instanzen notfalls über diese Instanz ausliefern
        </label>
        <p class="max-w-prose text-xs text-zinc-500">
          Normalerweise lädt der Browser die Videodateien direkt von der Quell-Instanz. Manche
          Instanzen liefern dabei kaputte CORS-Header (z. B. doppeltes
          <code>Access-Control-Allow-Origin</code>) — dann bleibt das Video schwarz. Mit dieser
          Option springt diese Instanz für genau solche Hosts als Vermittler ein; das kostet
          Bandbreite und ist deshalb pro Host unter Föderation → Medien-Auslieferung steuerbar.
        </p>
        <label class="block">
          <span class="mb-1 block text-sm text-zinc-400">
            Blockierte Instanzen (eine Domain pro Zeile)
          </span>
          <textarea
            bind:value={federationBlockedDomainsText}
            rows="4"
            placeholder="spam-instanz.tld&#10;andere-instanz.tld"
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
          Livestreaming aktiviert
        </label>
        <p class="max-w-prose text-xs text-zinc-500">
          Braucht einen laufenden MediaMTX-Server. Live-Wiedergabe läuft direkt über MediaMTX
          (WebRTC/HLS) — kein Runner-Transcoding. Nur Aufnahmen werden nach dem Streamende über den
          Runner zu einem VOD verarbeitet.
        </p>
        <label class="block">
          <span class="mb-1 block text-sm text-zinc-400">Wer darf streamen?</span>
          <Select
            bind:value={livestreamPermission}
            options={[
              { value: 'all', label: 'Alle Nutzer' },
              { value: 'selected', label: 'Nur freigeschaltete Nutzer' },
            ]}
            wrapperClass="max-w-xs"
            class={inputClass}
          />
        </label>
        <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">Control-API-URL (intern)</span>
            <input
              type="text"
              bind:value={mediamtxApiUrl}
              placeholder="http://127.0.0.1:9997"
              class={inputClass}
            />
          </label>
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">
              Auth-Secret {saved.mediamtxAuthSecretSet
                ? '(gesetzt — leer lassen zum Behalten)'
                : ''}
            </span>
            <input
              type="password"
              bind:value={mediamtxAuthSecret}
              autocomplete="new-password"
              placeholder="im mediamtx.yml-Auth-Hook-Pfad hinterlegen"
              class={inputClass}
            />
          </label>
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">RTMP-Ingest-URL</span>
            <input
              type="text"
              bind:value={mediamtxRtmpUrl}
              placeholder="rtmp://host:1935"
              class={inputClass}
            />
          </label>
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">WebRTC-Basis (WHIP/WHEP)</span>
            <input
              type="text"
              bind:value={mediamtxWhipUrl}
              placeholder="http://host:8889"
              class={inputClass}
            />
          </label>
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">HLS-Basis</span>
            <input
              type="text"
              bind:value={mediamtxHlsUrl}
              placeholder="http://host:8888"
              class={inputClass}
            />
          </label>
          <label class="block">
            <span class="mb-1 block text-sm text-zinc-400">MoQ-Basis (optional)</span>
            <input
              type="text"
              bind:value={mediamtxMoqUrl}
              placeholder="https://host:8892"
              class={inputClass}
            />
            <span class="mt-1 block text-xs text-zinc-500">
              Schaltet den Tab „MoQ" im Live-Dashboard frei (Veröffentlichen und Zusehen direkt im
              Browser, ohne Stream-Key). Leer = kein MoQ. Voraussetzungen: HTTPS ist Pflicht, Port
              8892 muss über TCP <em>und</em> UDP erreichbar sein, und in der
              <code>mediamtx.yml</code> muss der auskommentierte MoQ-Block aktiv sein. Basis-URL ohne
              Pfad angeben.
            </span>
          </label>
          <label class="block sm:col-span-2">
            <span class="mb-1 block text-sm text-zinc-400">
              Aufnahme-Verzeichnis (für VOD, vom Server lesbar; leer = keine VODs)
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
        <h2 class="font-semibold">Push-Benachrichtigungen</h2>
        <p class="max-w-prose text-xs text-zinc-500">
          Web-Push (Browser) und UnifiedPush (App) funktionieren ohne Konfiguration — die
          VAPID-Schlüssel erzeugt der Server selbst. FCM (Google-Push für die App) ist optional:
          Service-Account-JSON aus der Firebase-Konsole einfügen, leer = FCM aus.
        </p>
        <label class="block">
          <span class="mb-1 block text-sm text-zinc-400">
            FCM-Service-Account-JSON {saved.fcmServiceAccountJsonSet
              ? '(gesetzt — leer lassen zum Behalten)'
              : ''}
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
        <h2 class="font-semibold">E-Mail (SMTP)</h2>
        <p class="max-w-prose text-xs text-zinc-500">
          Für Passwort-Reset und E-Mail-Bestätigung. Ohne SMTP-Konfiguration stehen beide Funktionen
          nicht zur Verfügung (die Instanz läuft sonst normal weiter).
        </p>
        <label class="block">
          <span class="mb-1 block text-sm text-zinc-400">
            SMTP-URL {saved.smtpUrlSet ? '(gesetzt — leer lassen zum Behalten)' : ''}
          </span>
          <input
            type="password"
            bind:value={smtpUrl}
            autocomplete="off"
            placeholder="smtp://benutzer:passwort@mail.example.org:587"
            class={inputClass}
          />
          <span class="mt-1 block max-w-prose text-xs text-zinc-500">
            smtps:// für implizites TLS (Port 465), smtp:// nutzt STARTTLS wenn verfügbar.
          </span>
        </label>
        <label class="block max-w-md">
          <span class="mb-1 block text-sm text-zinc-400">Absender</span>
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
          Neue Registrierungen müssen ihre E-Mail-Adresse bestätigen
        </label>
        <p class="-mt-1 max-w-prose text-xs text-zinc-500">
          Gilt nur für neue lokale Konten ab Aktivierung; Bestandskonten und SSO-Anmeldungen sind
          ausgenommen. Wirkt nur bei konfiguriertem SMTP.
        </p>
        <button
          type="button"
          onclick={() => void sendTestMail()}
          disabled={testMailBusy}
          class="border-line bg-surface hover:bg-surface-3 rounded-lg border px-4 py-2 text-sm font-medium disabled:opacity-50"
        >
          {testMailBusy ? 'Sendet …' : 'Test-Mail an mich senden'}
        </button>
      </section>
    {:else if active === 'rechtliches'}
      <section class="border-line bg-surface-2/50 space-y-4 rounded-2xl border p-5">
        <h2 class="font-semibold">Rechtliches</h2>
        <p class="-mt-2 max-w-prose text-sm text-zinc-400">
          Wird ein Punkt befüllt und gespeichert, erscheint er im Hamburger-Menü; leere Punkte
          werden ausgeblendet. Pro Punkt entweder eine <strong>Weiterleitungs-URL</strong>
          (Menüpunkt öffnet die externe Seite) <strong>oder</strong> einen Text (interne Seite, Absätze/Zeilenumbrüche
          bleiben). Ist eine URL gesetzt, hat sie Vorrang vor dem Text.
        </p>
        {#each [{ label: 'Impressum', rows: 6 }, { label: 'Datenschutz', rows: 6 }, { label: 'AGB', rows: 6 }, { label: 'Kontakt', rows: 4 }] as f (f.label)}
          <div class="border-line space-y-2 rounded-xl border p-3">
            <span class="block text-sm font-medium">{f.label}</span>
            {#if f.label === 'Impressum'}
              <input
                type="url"
                bind:value={imprintUrl}
                placeholder="https://… (Weiterleitung, optional)"
                class={inputClass}
              />
              <textarea
                bind:value={imprint}
                rows={f.rows}
                maxlength="20000"
                placeholder="… oder Text hier eingeben"
                class={inputClass}></textarea>
            {:else if f.label === 'Datenschutz'}
              <input
                type="url"
                bind:value={privacyPolicyUrl}
                placeholder="https://… (Weiterleitung, optional)"
                class={inputClass}
              />
              <textarea
                bind:value={privacyPolicy}
                rows={f.rows}
                maxlength="20000"
                placeholder="… oder Text hier eingeben"
                class={inputClass}></textarea>
            {:else if f.label === 'AGB'}
              <input
                type="url"
                bind:value={termsUrl}
                placeholder="https://… (Weiterleitung, optional)"
                class={inputClass}
              />
              <textarea
                bind:value={terms}
                rows={f.rows}
                maxlength="20000"
                placeholder="… oder Text hier eingeben"
                class={inputClass}></textarea>
            {:else}
              <input
                type="url"
                bind:value={contactUrl}
                placeholder="https://… (Weiterleitung, optional)"
                class={inputClass}
              />
              <textarea
                bind:value={contact}
                rows={f.rows}
                maxlength="20000"
                placeholder="… oder Text hier eingeben"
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
        {saving ? 'Speichert …' : 'Speichern'}
      </button>
      <span class="text-xs text-zinc-500">
        Speichert alle Bereiche — auch Änderungen, die gerade nicht sichtbar sind.
      </span>
    </div>
  </form>
</div>
