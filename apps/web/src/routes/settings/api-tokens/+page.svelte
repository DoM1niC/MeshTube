<script lang="ts">
  import { t } from '$lib/i18n/index.svelte';
  // Persönliche API-Token: Verwaltung + eingebaute Dokumentation.
  //
  // Der Klartext eines Tokens ist NUR direkt nach dem Erzeugen sichtbar — die
  // DB kennt nur seinen SHA-256-Hash. Deshalb steht er hier prominent mit
  // Kopier-Knopf und einem Hinweis, dass er nicht wiederkommt.
  import { onMount } from 'svelte';
  import { apiFetch } from '$lib/api';
  import { formatRelativeTime } from '$lib/format';
  import { instanceName } from '$lib/instance.svelte';
  import { confirmDialog, toast } from '$lib/ui.svelte';
  import type { ApiTokenInfo, ApiTokenScope, PublicChannel } from '@meshtube/shared';
  import { apiTokenScopes } from '@meshtube/shared/constants';

  let tokens = $state<ApiTokenInfo[]>([]);
  let channels = $state<PublicChannel[]>([]);
  let loading = $state(true);

  // Neuer Token
  let name = $state('');
  let scopes = $state<ApiTokenScope[]>(['live:read', 'live:write']);
  let channelIds = $state<string[]>([]);
  let expiresInDays = $state<number | null>(null);
  let creating = $state(false);
  let freshSecret = $state<string | null>(null);

  const SCOPE_LABELS: Record<ApiTokenScope, { title: string; desc: string }> = {
    'live:read': {
      title: 'live:read',
      desc: 'Stream-Infos, Live-Status, Zuschauerzahl und Statistik lesen.',
    },
    'live:write': {
      title: 'live:write',
      desc: 'Titel, Kategorie, Tags, Aufnahme und Zugriffsschutz ändern; Stream-Key rotieren.',
    },
    'videos:read': { title: 'videos:read', desc: 'Eigene und öffentliche Videos auflisten/lesen.' },
    'videos:write': {
      title: 'videos:write',
      desc: 'Video-Metadaten ändern (Titel, Beschreibung, Tags, Sichtbarkeit, Kategorie).',
    },
    'channels:read': { title: 'channels:read', desc: 'Kanäle und ihre Metadaten lesen.' },
    'channels:write': {
      title: 'channels:write',
      desc: 'Kanal-Name, Beschreibung und Links ändern.',
    },
    'upload:write': {
      title: 'upload:write',
      desc: 'Video-Entwürfe anlegen sowie Videos und Kanäle per URL importieren (yt-dlp).',
    },
  };

  const EXPIRY_OPTIONS: { label: string; value: number | null }[] = [
    { label: 'Läuft nie ab', value: null },
    { label: '30 Tage', value: 30 },
    { label: '90 Tage', value: 90 },
    { label: '1 Jahr', value: 365 },
  ];

  onMount(async () => {
    await Promise.all([loadTokens(), loadChannels()]);
    loading = false;
  });

  async function loadTokens() {
    const res = await apiFetch('/api/v1/api-tokens');
    if (res.ok) tokens = (await res.json()) as ApiTokenInfo[];
  }

  async function loadChannels() {
    const res = await apiFetch('/api/v1/channels/mine');
    if (res.ok) channels = (await res.json()) as PublicChannel[];
  }

  function toggleScope(scope: ApiTokenScope) {
    scopes = scopes.includes(scope) ? scopes.filter((s) => s !== scope) : [...scopes, scope];
  }

  function toggleChannel(id: string) {
    channelIds = channelIds.includes(id) ? channelIds.filter((c) => c !== id) : [...channelIds, id];
  }

  async function create(event: SubmitEvent) {
    event.preventDefault();
    if (!name.trim() || scopes.length === 0 || creating) return;
    creating = true;
    try {
      const res = await apiFetch('/api/v1/api-tokens', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          scopes,
          channelIds: channelIds.length > 0 ? channelIds : undefined,
          expiresInDays,
        }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        toast(body?.error?.message ?? 'Token konnte nicht erstellt werden.', 'error');
        return;
      }
      const created = (await res.json()) as { token: ApiTokenInfo; secret: string };
      tokens = [created.token, ...tokens];
      freshSecret = created.secret;
      name = '';
      channelIds = [];
    } finally {
      creating = false;
    }
  }

  async function remove(token: ApiTokenInfo) {
    const ok = await confirmDialog({
      title: 'Token löschen?',
      message: `„${token.name}" wird sofort ungültig. Programme, die ihn benutzen, verlieren den Zugriff.`,
      confirmLabel: 'Löschen',
      danger: true,
    });
    if (!ok) return;
    const res = await apiFetch(`/api/v1/api-tokens/${token.id}`, { method: 'DELETE' });
    if (res.ok) tokens = tokens.filter((tk) => tk.id !== token.id);
    else toast(t('common.deleteFailed'), 'error');
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast(t('common.copied'), 'success');
    } catch {
      toast(t('common.copyFailed'), 'error');
    }
  }

  // ── Dokumentation ────────────────────────────────────────────────────
  // Beispiele mit der ECHTEN Basis-URL dieser Instanz: kopieren und einsetzen,
  // ohne vorher Platzhalter zu ersetzen.
  let baseUrl = $state('https://deine-instanz.example');
  onMount(() => {
    baseUrl = window.location.origin;
  });
  const sample = $derived(freshSecret ?? 'mta_DEIN_TOKEN');
  const firstChannel = $derived(channels[0]?.id ?? '<KANAL-ID>');

  interface DocExample {
    id: string;
    title: string;
    scope: string;
    code: string;
  }
  const examples = $derived<DocExample[]>([
    {
      id: 'live-get',
      title: 'Stream-Infos lesen',
      scope: 'live:read',
      code: `curl -H "Authorization: Bearer ${sample}" \\
  ${baseUrl}/api/v1/live/studio/${firstChannel}`,
    },
    {
      id: 'live-title',
      title: 'Titel und Kategorie im laufenden Stream ändern',
      scope: 'live:write',
      code: `curl -X PATCH -H "Authorization: Bearer ${sample}" \\
  -H "Content-Type: application/json" \\
  -d '{"title":"Neuer Titel","category":"Gaming","tags":["speedrun"]}' \\
  ${baseUrl}/api/v1/live/studio/${firstChannel}`,
    },
    {
      id: 'live-access',
      title: 'Stream mit Passwort schützen',
      scope: 'live:write',
      code: `curl -X PATCH -H "Authorization: Bearer ${sample}" \\
  -H "Content-Type: application/json" \\
  -d '{"access":"password","password":"geheim123"}' \\
  ${baseUrl}/api/v1/live/studio/${firstChannel}`,
    },
    {
      id: 'live-status',
      title: 'Live-Status und Zuschauerzahl abfragen',
      scope: 'live:read',
      code: `curl -H "Authorization: Bearer ${sample}" \\
  ${baseUrl}/api/v1/live/@handle/status`,
    },
    {
      id: 'videos-list',
      title: 'Eigene Videos auflisten',
      scope: 'videos:read',
      code: `curl -H "Authorization: Bearer ${sample}" \\
  ${baseUrl}/api/v1/videos/mine`,
    },
    {
      id: 'videos-patch',
      title: 'Video-Metadaten ändern',
      scope: 'videos:write',
      code: `curl -X PATCH -H "Authorization: Bearer ${sample}" \\
  -H "Content-Type: application/json" \\
  -d '{"title":"Neuer Titel","tags":["tutorial"]}' \\
  ${baseUrl}/api/v1/videos/<VIDEO-ID>`,
    },
    {
      id: 'channels-patch',
      title: 'Kanal-Beschreibung ändern',
      scope: 'channels:write',
      code: `curl -X PATCH -H "Authorization: Bearer ${sample}" \\
  -H "Content-Type: application/json" \\
  -d '{"description":"**Markdown** wird unterstützt."}' \\
  ${baseUrl}/api/v1/channels/${firstChannel}`,
    },
    {
      id: 'import',
      title: 'Video per URL importieren',
      scope: 'upload:write',
      code: `curl -X POST -H "Authorization: Bearer ${sample}" \\
  -H "Content-Type: application/json" \\
  -d '{"channelId":"${firstChannel}","url":"https://example.com/video"}' \\
  ${baseUrl}/api/v1/videos/import`,
    },
  ]);

  const cardClass = 'border-line bg-surface-2/40 rounded-2xl border';
  const inputClass =
    'border-line bg-surface focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none';
</script>

<svelte:head>
  <title>API-Token — {instanceName()}</title>
</svelte:head>

<div class="mx-auto max-w-4xl space-y-6">
  <div>
    <h1 class="text-2xl font-bold">API-Token</h1>
    <p class="mt-1 text-sm text-zinc-400">
      Mit einem Token kann ein Programm (Bot, Skript, Stream-Deck) in deinem Namen arbeiten — zum
      Beispiel den Stream-Titel beim Spielwechsel ändern. Ein Token kann nie mehr als du selbst, und
      nur das, was du ihm unten erlaubst.
    </p>
  </div>

  <!-- Frisch erzeugter Klartext -->
  {#if freshSecret}
    <div class="rounded-2xl border border-emerald-500/40 bg-emerald-500/10 p-5">
      <p class="font-semibold text-emerald-300">Token erstellt</p>
      <p class="mt-1 text-sm text-zinc-300">
        Kopiere ihn jetzt — er wird <strong>nie wieder angezeigt</strong>. Gespeichert ist nur sein
        Hash.
      </p>
      <div class="mt-3 flex gap-2">
        <code
          class="bg-surface border-line min-w-0 flex-1 overflow-x-auto rounded-lg border px-3 py-2 font-mono text-sm"
        >
          {freshSecret}
        </code>
        <button
          onclick={() => copy(freshSecret!)}
          class="bg-accent hover:bg-accent-hover shrink-0 rounded-lg px-4 py-2 text-sm font-semibold text-white"
        >
          Kopieren
        </button>
      </div>
      <button
        onclick={() => (freshSecret = null)}
        class="mt-3 text-xs text-zinc-400 hover:underline"
      >
        Ausblenden
      </button>
    </div>
  {/if}

  <!-- Neuer Token -->
  <form onsubmit={create} class="{cardClass} space-y-4 p-5">
    <h2 class="font-bold">Neuen Token erstellen</h2>

    <label class="block">
      <span class="mb-1 block text-sm text-zinc-400">Name (nur für dich)</span>
      <input bind:value={name} maxlength="60" placeholder="z. B. Stream-Deck" class={inputClass} />
    </label>

    <div>
      <span class="mb-2 block text-sm text-zinc-400">Rechte</span>
      <div class="space-y-1.5">
        {#each apiTokenScopes as scope (scope)}
          <label class="border-line bg-surface flex items-start gap-3 rounded-lg border p-3">
            <input
              type="checkbox"
              checked={scopes.includes(scope)}
              onchange={() => toggleScope(scope)}
              class="accent-accent mt-0.5 h-4 w-4 shrink-0"
            />
            <span class="min-w-0">
              <code class="text-accent font-mono text-sm">{SCOPE_LABELS[scope].title}</code>
              <span class="mt-0.5 block text-xs text-zinc-400">{SCOPE_LABELS[scope].desc}</span>
            </span>
          </label>
        {/each}
      </div>
      <p class="mt-2 text-xs text-zinc-500">
        Löschen, Übertragen, Moderation und alles im Admin-Bereich sind für Token grundsätzlich
        gesperrt — dafür braucht es immer eine echte Anmeldung.
      </p>
    </div>

    {#if channels.length > 0}
      <div>
        <span class="mb-2 block text-sm text-zinc-400">
          Auf Kanäle einschränken <span class="text-zinc-500">(keiner gewählt = alle)</span>
        </span>
        <div class="flex flex-wrap gap-2">
          {#each channels as channel (channel.id)}
            <button
              type="button"
              onclick={() => toggleChannel(channel.id)}
              class="rounded-full px-3 py-1.5 text-sm {channelIds.includes(channel.id)
                ? 'bg-accent text-white'
                : 'border-line hover:bg-surface-3 border'}"
            >
              {channel.name}
            </button>
          {/each}
        </div>
      </div>
    {/if}

    <div>
      <span class="mb-2 block text-sm text-zinc-400">Gültigkeit</span>
      <div class="flex flex-wrap gap-2">
        {#each EXPIRY_OPTIONS as option (option.label)}
          <button
            type="button"
            onclick={() => (expiresInDays = option.value)}
            class="rounded-full px-3 py-1.5 text-sm {expiresInDays === option.value
              ? 'bg-accent text-white'
              : 'border-line hover:bg-surface-3 border'}"
          >
            {option.label}
          </button>
        {/each}
      </div>
    </div>

    <button
      type="submit"
      disabled={!name.trim() || scopes.length === 0 || creating}
      class="bg-accent hover:bg-accent-hover rounded-lg px-6 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
    >
      {creating ? 'Erstellt …' : 'Token erstellen'}
    </button>
  </form>

  <!-- Bestehende Token -->
  <section class="{cardClass} p-5">
    <h2 class="mb-3 font-bold">Deine Token</h2>
    {#if loading}
      <p class="text-sm text-zinc-500">Lädt …</p>
    {:else if tokens.length === 0}
      <p class="text-sm text-zinc-500">Noch keine Token.</p>
    {:else}
      <ul class="space-y-2">
        {#each tokens as token (token.id)}
          <li class="border-line bg-surface rounded-xl border p-3">
            <div class="flex flex-wrap items-center gap-2">
              <span class="font-medium">{token.name}</span>
              <code class="text-xs text-zinc-500">{token.hint}</code>
              <button
                onclick={() => remove(token)}
                class="ml-auto text-xs text-red-400 hover:underline"
              >
                Löschen
              </button>
            </div>
            <div class="mt-2 flex flex-wrap gap-1">
              {#each token.scopes as scope (scope)}
                <code
                  class="bg-surface-3 rounded px-1.5 py-0.5 font-mono text-[11px] text-zinc-300"
                >
                  {scope}
                </code>
              {/each}
            </div>
            <p class="mt-2 text-xs text-zinc-500">
              {#if token.channels === null}
                Alle Kanäle
              {:else}
                Kanäle: {token.channels.map((c) => c.name).join(', ') || '—'}
              {/if}
              ·
              {#if token.lastUsedAt}
                zuletzt benutzt {formatRelativeTime(token.lastUsedAt)}
              {:else}
                noch nie benutzt
              {/if}
              {#if token.expiresAt}
                · läuft ab {formatRelativeTime(token.expiresAt)}
              {/if}
            </p>
          </li>
        {/each}
      </ul>
    {/if}
  </section>

  <!-- Dokumentation -->
  <section class="{cardClass} space-y-4 p-5">
    <div>
      <h2 class="font-bold">So benutzt du den Token</h2>
      <p class="mt-1 text-sm text-zinc-400">
        Der Token gehört in den <code class="text-accent font-mono">Authorization</code>-Header. Die
        Beispiele unten sind bereits auf diese Instanz zugeschnitten — kopieren, Token einsetzen,
        fertig.
      </p>
    </div>

    <div class="border-line bg-surface rounded-xl border p-3">
      <p class="mb-2 text-xs text-zinc-400">Header</p>
      <div class="flex gap-2">
        <code class="min-w-0 flex-1 overflow-x-auto font-mono text-sm">
          Authorization: Bearer {sample}
        </code>
        <button
          onclick={() => copy(`Authorization: Bearer ${sample}`)}
          class="border-line hover:bg-surface-3 shrink-0 rounded-lg border px-3 py-1 text-xs"
        >
          Kopieren
        </button>
      </div>
    </div>

    {#each examples as example (example.id)}
      <div class="border-line bg-surface rounded-xl border p-3">
        <div class="mb-2 flex flex-wrap items-center gap-2">
          <p class="text-sm font-medium">{example.title}</p>
          <code class="bg-surface-3 rounded px-1.5 py-0.5 font-mono text-[11px] text-zinc-300">
            {example.scope}
          </code>
          <button
            onclick={() => copy(example.code)}
            class="border-line hover:bg-surface-3 ml-auto shrink-0 rounded-lg border px-3 py-1 text-xs"
          >
            Kopieren
          </button>
        </div>
        <pre class="overflow-x-auto text-xs leading-relaxed"><code class="font-mono"
            >{example.code}</code
          ></pre>
      </div>
    {/each}

    <div class="border-line rounded-xl border border-dashed p-3 text-xs text-zinc-400">
      <p class="mb-1 font-medium text-zinc-300">Fehlermeldungen</p>
      <p>
        <code class="font-mono">TOKEN_NOT_ALLOWED</code> — dieser Endpunkt ist für Token gesperrt
        (nur mit Anmeldung erreichbar).
        <br />
        <code class="font-mono">MISSING_SCOPE</code> — dem Token fehlt das nötige Recht.
        <br />
        <code class="font-mono">CHANNEL_NOT_IN_TOKEN</code> — der Token ist auf andere Kanäle eingeschränkt.
      </p>
    </div>
  </section>
</div>
