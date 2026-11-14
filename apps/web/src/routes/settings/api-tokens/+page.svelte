<script lang="ts">
  import { t, type MessageKey } from '#lib/i18n/index.svelte.ts';
  // Persönliche API-Token: Verwaltung + eingebaute Dokumentation.
  //
  // Der Klartext eines Tokens ist NUR direkt nach dem Erzeugen sichtbar — die
  // DB kennt nur seinen SHA-256-Hash. Deshalb steht er hier prominent mit
  // Kopier-Knopf und einem Hinweis, dass er nicht wiederkommt.
  import { onMount } from 'svelte';
  import { apiFetch } from '#lib/api.ts';
  import { formatRelativeTime } from '#lib/format.ts';
  import { pageTitle } from '#lib/instance.svelte.ts';
  import { confirmDialog, toast } from '#lib/ui.svelte.ts';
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

  const SCOPE_LABELS: Record<ApiTokenScope, { title: string; desc: MessageKey }> = {
    'live:read': { title: 'live:read', desc: 'apiTokens.scopeLiveRead' },
    'live:write': { title: 'live:write', desc: 'apiTokens.scopeLiveWrite' },
    'videos:read': { title: 'videos:read', desc: 'apiTokens.scopeVideosRead' },
    'videos:write': { title: 'videos:write', desc: 'apiTokens.scopeVideosWrite' },
    'channels:read': { title: 'channels:read', desc: 'apiTokens.scopeChannelsRead' },
    'channels:write': { title: 'channels:write', desc: 'apiTokens.scopeChannelsWrite' },
    'upload:write': { title: 'upload:write', desc: 'apiTokens.scopeUploadWrite' },
  };

  const EXPIRY_OPTIONS: { label: MessageKey; value: number | null }[] = [
    { label: 'apiTokens.expiryNever', value: null },
    { label: 'apiTokens.expiry30', value: 30 },
    { label: 'apiTokens.expiry90', value: 90 },
    { label: 'apiTokens.expiry365', value: 365 },
  ];

  onMount(async () => {
    await Promise.all([loadTokens(), loadChannels()]);
    loading = false;
  });

  async function loadTokens() {
    const res = await apiFetch('/api/v1/api-tokens').catch(() => null);
    if (res?.ok) tokens = (await res.json()) as ApiTokenInfo[];
  }

  async function loadChannels() {
    const res = await apiFetch('/api/v1/channels/mine').catch(() => null);
    if (res?.ok) channels = (await res.json()) as PublicChannel[];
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
        toast(body?.error?.message ?? t('apiTokens.createFailed'), 'error');
        return;
      }
      const created = (await res.json()) as { token: ApiTokenInfo; secret: string };
      tokens = [created.token, ...tokens];
      freshSecret = created.secret;
      name = '';
      channelIds = [];
    } catch {
      toast(t('apiTokens.createFailed'), 'error');
    } finally {
      creating = false;
    }
  }

  async function remove(token: ApiTokenInfo) {
    const ok = await confirmDialog({
      title: t('apiTokens.deleteTitle'),
      message: t('apiTokens.deleteMessage', { name: token.name }),
      confirmLabel: t('common.delete'),
      danger: true,
    });
    if (!ok) return;
    const res = await apiFetch(`/api/v1/api-tokens/${token.id}`, { method: 'DELETE' }).catch(
      () => null,
    );
    if (res?.ok) tokens = tokens.filter((tk) => tk.id !== token.id);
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
  let baseUrl = $state(t('apiTokens.baseUrlPlaceholder'));
  onMount(() => {
    baseUrl = window.location.origin;
  });
  const sample = $derived(freshSecret ?? t('apiTokens.sampleToken'));
  const firstChannel = $derived(channels[0]?.id ?? t('apiTokens.sampleChannelId'));

  interface DocExample {
    id: string;
    title: string;
    scope: string;
    code: string;
  }
  const examples = $derived<DocExample[]>([
    {
      id: 'live-get',
      title: t('apiTokens.exLiveGet'),
      scope: 'live:read',
      code: `curl -H "Authorization: Bearer ${sample}" \\
  ${baseUrl}/api/v1/live/studio/${firstChannel}`,
    },
    {
      id: 'live-title',
      title: t('apiTokens.exLiveTitle'),
      scope: 'live:write',
      code: `curl -X PATCH -H "Authorization: Bearer ${sample}" \\
  -H "Content-Type: application/json" \\
  -d '{"title":"${t('apiTokens.sampleTitle')}","category":"Gaming","tags":["speedrun"]}' \\
  ${baseUrl}/api/v1/live/studio/${firstChannel}`,
    },
    {
      id: 'live-access',
      title: t('apiTokens.exLiveAccess'),
      scope: 'live:write',
      code: `curl -X PATCH -H "Authorization: Bearer ${sample}" \\
  -H "Content-Type: application/json" \\
  -d '{"access":"password","password":"${t('apiTokens.samplePassword')}"}' \\
  ${baseUrl}/api/v1/live/studio/${firstChannel}`,
    },
    {
      id: 'live-status',
      title: t('apiTokens.exLiveStatus'),
      scope: 'live:read',
      code: `curl -H "Authorization: Bearer ${sample}" \\
  ${baseUrl}/api/v1/live/@handle/status`,
    },
    {
      id: 'videos-list',
      title: t('apiTokens.exVideosList'),
      scope: 'videos:read',
      code: `curl -H "Authorization: Bearer ${sample}" \\
  ${baseUrl}/api/v1/videos/mine`,
    },
    {
      id: 'videos-patch',
      title: t('apiTokens.exVideosPatch'),
      scope: 'videos:write',
      code: `curl -X PATCH -H "Authorization: Bearer ${sample}" \\
  -H "Content-Type: application/json" \\
  -d '{"title":"${t('apiTokens.sampleTitle')}","tags":["tutorial"]}' \\
  ${baseUrl}/api/v1/videos/<VIDEO-ID>`,
    },
    {
      id: 'channels-patch',
      title: t('apiTokens.exChannelsPatch'),
      scope: 'channels:write',
      code: `curl -X PATCH -H "Authorization: Bearer ${sample}" \\
  -H "Content-Type: application/json" \\
  -d '{"description":"${t('apiTokens.sampleDescription')}"}' \\
  ${baseUrl}/api/v1/channels/${firstChannel}`,
    },
    {
      id: 'import',
      title: t('apiTokens.exImport'),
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
  <title>{pageTitle(t('apiTokens.title'))}</title>
</svelte:head>

<div class="mx-auto max-w-4xl space-y-6">
  <div>
    <h1 class="text-2xl font-bold">{t('apiTokens.title')}</h1>
    <p class="mt-1 text-sm text-zinc-400">{t('apiTokens.intro')}</p>
  </div>

  <!-- Frisch erzeugter Klartext -->
  {#if freshSecret}
    <div class="rounded-2xl border border-emerald-500/40 bg-emerald-500/10 p-5">
      <p class="font-semibold text-emerald-300">{t('apiTokens.created')}</p>
      <p class="mt-1 text-sm text-zinc-300">
        {t('apiTokens.createdHint1')} <strong>{t('apiTokens.createdHintStrong')}</strong>{t(
          'apiTokens.createdHint2',
        )}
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
          {t('common.copy')}
        </button>
      </div>
      <button
        onclick={() => (freshSecret = null)}
        class="mt-3 text-xs text-zinc-400 hover:underline"
      >
        {t('apiTokens.hide')}
      </button>
    </div>
  {/if}

  <!-- Neuer Token -->
  <form onsubmit={create} class="{cardClass} space-y-4 p-5">
    <h2 class="font-bold">{t('apiTokens.newHeading')}</h2>

    <label class="block">
      <span class="mb-1 block text-sm text-zinc-400">{t('apiTokens.nameLabel')}</span>
      <input
        bind:value={name}
        maxlength="60"
        placeholder={t('apiTokens.namePlaceholder')}
        class={inputClass}
      />
    </label>

    <div>
      <span class="mb-2 block text-sm text-zinc-400">{t('apiTokens.permissions')}</span>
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
              <code class="text-accent-text font-mono text-sm">{SCOPE_LABELS[scope].title}</code>
              <span class="mt-0.5 block text-xs text-zinc-400">{t(SCOPE_LABELS[scope].desc)}</span>
            </span>
          </label>
        {/each}
      </div>
      <p class="mt-2 text-xs text-zinc-500">
        {t('apiTokens.blockedHint')}
      </p>
    </div>

    {#if channels.length > 0}
      <div>
        <span class="mb-2 block text-sm text-zinc-400">
          {t('apiTokens.restrictChannels')}
          <span class="text-zinc-500">{t('apiTokens.restrictChannelsHint')}</span>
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
      <span class="mb-2 block text-sm text-zinc-400">{t('apiTokens.validity')}</span>
      <div class="flex flex-wrap gap-2">
        {#each EXPIRY_OPTIONS as option (option.label)}
          <button
            type="button"
            onclick={() => (expiresInDays = option.value)}
            class="rounded-full px-3 py-1.5 text-sm {expiresInDays === option.value
              ? 'bg-accent text-white'
              : 'border-line hover:bg-surface-3 border'}"
          >
            {t(option.label)}
          </button>
        {/each}
      </div>
    </div>

    <button
      type="submit"
      disabled={!name.trim() || scopes.length === 0 || creating}
      class="bg-accent hover:bg-accent-hover rounded-lg px-6 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
    >
      {creating ? t('apiTokens.creating') : t('apiTokens.create')}
    </button>
  </form>

  <!-- Bestehende Token -->
  <section class="{cardClass} p-5">
    <h2 class="mb-3 font-bold">{t('apiTokens.yours')}</h2>
    {#if loading}
      <p class="text-sm text-zinc-500">{t('common.loading')}</p>
    {:else if tokens.length === 0}
      <p class="text-sm text-zinc-500">{t('apiTokens.none')}</p>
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
                {t('common.delete')}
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
                {t('studio.allChannels')}
              {:else}
                {t('apiTokens.channelsList', {
                  list: token.channels.map((c) => c.name).join(', ') || '—',
                })}
              {/if}
              ·
              {#if token.lastUsedAt}
                {t('apiTokens.lastUsed', { time: formatRelativeTime(token.lastUsedAt) })}
              {:else}
                {t('apiTokens.neverUsed')}
              {/if}
              {#if token.expiresAt}
                · {t('apiTokens.expires', { time: formatRelativeTime(token.expiresAt) })}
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
      <h2 class="font-bold">{t('apiTokens.usageHeading')}</h2>
      <p class="mt-1 text-sm text-zinc-400">
        {t('apiTokens.usage1')} <code class="text-accent-text font-mono">Authorization</code>{t(
          'apiTokens.usage2',
        )}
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
          {t('common.copy')}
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
            {t('common.copy')}
          </button>
        </div>
        <pre class="overflow-x-auto text-xs leading-relaxed"><code class="font-mono"
            >{example.code}</code
          ></pre>
      </div>
    {/each}

    <div class="border-line rounded-xl border border-dashed p-3 text-xs text-zinc-400">
      <p class="mb-1 font-medium text-zinc-300">{t('apiTokens.errorsHeading')}</p>
      <p>
        <code class="font-mono">TOKEN_NOT_ALLOWED</code>
        {t('apiTokens.errTokenNotAllowed')}
        <br />
        <code class="font-mono">MISSING_SCOPE</code>
        {t('apiTokens.errMissingScope')}
        <br />
        <code class="font-mono">CHANNEL_NOT_IN_TOKEN</code>
        {t('apiTokens.errChannelNotInToken')}
      </p>
    </div>
  </section>
</div>
