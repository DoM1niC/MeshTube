<script lang="ts">
  // „Mit Smartphone verbinden" — die Fernseher-Seite der Kopplung (wie YouTubes
  // „Mit TV-Code verknüpfen"). Zeigt einen Zahlencode + QR-Code; ein Handy gibt
  // ihn unter /tv ein und darf den Fernseher danach steuern. Geht auch ohne
  // Anmeldung am Fernseher. Dazu: wer gerade verbunden ist, welche Konten
  // gekoppelt sind (entfernbar) und der Name des Fernsehers.
  // Ablauf/Sicherheit: apps/server/src/services/cast.ts, docs/cast.md.
  import { onDestroy, onMount } from 'svelte';
  import type { CastLinkedUser, CastUserInfo } from '@meshtube/shared';
  import { apiFetch } from '#lib/api.ts';
  import { castReceiver, castScreenAuth, onCastLinked } from '#lib/cast/receiver.svelte.ts';
  import LiveAvatar from '#lib/components/LiveAvatar.svelte';
  import QrCode from '#lib/components/QrCode.svelte';
  import { formatRelativeTime } from '#lib/format.ts';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { instanceName } from '#lib/instance.svelte.ts';
  import { tv } from '#lib/tv.svelte.ts';
  import { confirmDialog, toast } from '#lib/ui.svelte.ts';

  let { data } = $props();

  interface LinkCode {
    code: string;
    verificationUrl: string;
    verificationUrlComplete: string;
    expiresIn: number;
  }

  let linkCode = $state<LinkCode | null>(null);
  let codeState = $state<'loading' | 'ready' | 'error'>('loading');
  let links = $state<CastLinkedUser[]>([]);
  let account = $state<CastUserInfo | null>(null);
  let screenName = $state('');
  let renaming = $state(false);
  let nameInput = $state('');
  let busy = $state(false);
  let expiryTimer: ReturnType<typeof setTimeout> | null = null;
  let destroyed = false;

  const shortUrl = $derived(linkCode?.verificationUrl.replace(/^https?:\/\//, '') ?? '');

  /** POST an die Fernseher-Endpunkte (ausgewiesen über ID + Geheimnis) */
  async function screenRequest(path: string, extra: Record<string, unknown> = {}) {
    const auth = await castScreenAuth();
    if (!auth) return null;
    return apiFetch(`/api/v1/cast/screen/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...auth, ...extra }),
    });
  }

  async function loadCode() {
    if (expiryTimer) clearTimeout(expiryTimer);
    codeState = 'loading';
    try {
      const res = await screenRequest('link-code');
      if (!res?.ok) throw new Error(String(res?.status));
      linkCode = (await res.json()) as LinkCode;
      codeState = 'ready';
      // Kurz vor Ablauf von selbst erneuern — vor dem Fernseher sitzt niemand,
      // der dafür extra einen Knopf drücken möchte
      expiryTimer = setTimeout(
        () => {
          if (!destroyed) void loadCode();
        },
        Math.max(30, linkCode.expiresIn - 15) * 1000,
      );
    } catch {
      codeState = 'error';
    }
  }

  async function loadInfo() {
    try {
      const res = await screenRequest('info');
      if (!res?.ok) return;
      const body = (await res.json()) as {
        screen: { id: string; name: string };
        account: CastUserInfo | null;
        links: CastLinkedUser[];
      };
      screenName = body.screen.name;
      account = body.account;
      links = body.links;
    } catch {
      /* Instanz kurz weg — die Liste bleibt, wie sie war */
    }
  }

  async function removeLink(user: CastLinkedUser | null) {
    const ok = await confirmDialog({
      title: user ? t('cast.linkedRemove') : t('cast.linkedRemoveAll'),
      message: user
        ? t('cast.linkedRemoveConfirm', { name: user.name })
        : t('cast.linkedRemoveAllConfirm'),
      confirmLabel: t('cast.linkedRemove'),
      danger: true,
    });
    if (!ok) return;
    busy = true;
    try {
      const res = await screenRequest('unlink', user ? { userId: user.id } : {});
      if (res?.ok) await loadInfo();
      else toast(t('cast.errorGeneric'), 'error');
    } catch {
      toast(t('cast.errorGeneric'), 'error');
    } finally {
      busy = false;
    }
  }

  async function saveName(event: SubmitEvent) {
    event.preventDefault();
    const name = nameInput.trim();
    if (!name) return;
    busy = true;
    try {
      const res = await screenRequest('rename', { name });
      if (!res?.ok) {
        toast(t('cast.errorGeneric'), 'error');
        return;
      }
      screenName = name;
      castReceiver.name = name;
      renaming = false;
      toast(t('cast.screenNameSaved'), 'success');
    } catch {
      toast(t('cast.errorGeneric'), 'error');
    } finally {
      busy = false;
    }
  }

  let stopLinked: (() => void) | null = null;
  onMount(() => {
    if (!tv.active) return;
    void loadCode();
    void loadInfo();
    // Ein Handy hat den Code eingelöst: neuen Code zeigen, Liste auffrischen
    stopLinked = onCastLinked(() => {
      void loadCode();
      void loadInfo();
    });
  });

  onDestroy(() => {
    destroyed = true;
    if (expiryTimer) clearTimeout(expiryTimer);
    stopLinked?.();
  });
</script>

<svelte:head>
  <title>{t('cast.linkTitle')} — {instanceName()}</title>
</svelte:head>

<div class="mx-auto mt-4 w-full max-w-3xl sm:mt-8">
  <h1 class="mb-2 text-2xl font-bold">{t('cast.linkTitle')}</h1>

  {#if !tv.active}
    <!-- Auf Handy/Computer: Diese Seite ist die Fernseher-Seite der Kopplung -->
    <div class="border-line bg-surface-2 rounded-2xl border p-6">
      <p class="text-sm text-zinc-300">{t('cast.linkNotTv')}</p>
      <a
        href="/tv"
        class="bg-accent hover:bg-accent-hover mt-4 inline-block rounded-lg px-4 py-2 text-sm font-semibold text-white"
      >
        {t('topbar.connectDevice')}
      </a>
    </div>
  {:else}
    <p class="mb-5 text-sm text-zinc-400">{t('cast.linkIntro')}</p>

    <section class="border-line bg-surface-2 rounded-2xl border p-5">
      {#if codeState === 'ready' && linkCode}
        <div class="flex flex-col items-center gap-6 sm:flex-row sm:items-start">
          <QrCode
            value={linkCode.verificationUrlComplete}
            label={t('tv.signInScan')}
            class="h-44 w-44 shrink-0 rounded-lg"
          />
          <div class="min-w-0 text-center sm:text-left">
            <p class="text-sm text-zinc-400">{t('tv.signInOpen')}</p>
            <p class="text-accent-text text-xl font-bold break-all">{shortUrl}</p>
            <p class="mt-2 text-sm text-zinc-400">{t('tv.signInEnterCode')}</p>
            <p class="font-mono text-4xl font-bold tracking-[0.2em]">{linkCode.code}</p>
            <p class="mt-3 text-xs text-zinc-500">{t('tv.signInScan')}</p>
            <p class="mt-1 text-xs text-zinc-500">{t('tv.signInAppHint')}</p>
          </div>
        </div>
      {:else if codeState === 'loading'}
        <p class="py-10 text-center text-sm text-zinc-400">{t('common.loading')}</p>
      {:else}
        <p class="py-6 text-center text-sm text-zinc-300">{t('cast.linkUnavailable')}</p>
      {/if}
      <div class="mt-4 flex justify-center sm:justify-start">
        <button
          type="button"
          data-tv-autofocus
          onclick={() => void loadCode()}
          class="border-line hover:bg-surface-3 rounded-lg border px-4 py-2 text-sm font-medium"
        >
          {t('cast.linkRefresh')}
        </button>
      </div>
    </section>

    <p class="mt-4 text-sm text-zinc-400">
      {data.user || account
        ? t('cast.linkAccountHint', { name: data.user?.displayName ?? account?.name ?? '' })
        : t('cast.linkGuestHint')}
    </p>

    <!-- Wer steuert gerade? -->
    {#if castReceiver.controllers.length > 0}
      <section class="mt-6">
        <h2 class="mb-2 text-sm font-semibold">{t('cast.connectedPhones')}</h2>
        <ul class="flex flex-wrap gap-3">
          {#each castReceiver.controllers as controller (controller.id)}
            <li
              class="bg-surface-2 border-line flex items-center gap-2 rounded-full border py-1 pr-4 pl-1"
            >
              <LiveAvatar
                avatarUrl={controller.avatarUrl}
                name={controller.name}
                pill={false}
                size="h-8 w-8"
                initialClass="text-xs"
              />
              <span class="text-sm">{controller.name}</span>
            </li>
          {/each}
        </ul>
      </section>
    {/if}

    <!-- Gekoppelte Konten -->
    <section class="mt-6">
      <div class="mb-2 flex items-center justify-between gap-3">
        <h2 class="text-sm font-semibold">{t('cast.linkedAccounts')}</h2>
        {#if links.length > 1}
          <button
            type="button"
            disabled={busy}
            onclick={() => void removeLink(null)}
            class="rounded-lg px-3 py-1.5 text-xs font-medium text-red-400 hover:bg-red-500/10"
          >
            {t('cast.linkedRemoveAll')}
          </button>
        {/if}
      </div>
      {#if links.length === 0}
        <p class="text-sm text-zinc-500">{t('cast.linkedNone')}</p>
      {:else}
        <ul class="flex flex-col gap-2">
          {#each links as link (link.id)}
            <li class="border-line bg-surface-2 flex items-center gap-3 rounded-xl border p-3">
              <LiveAvatar
                avatarUrl={link.avatarUrl}
                name={link.name}
                pill={false}
                size="h-10 w-10"
                initialClass="text-sm"
              />
              <span class="min-w-0 flex-1">
                <span class="block truncate text-sm font-semibold">{link.name}</span>
                <span class="block text-xs text-zinc-500">
                  {t('cast.linkedSince', { when: formatRelativeTime(link.linkedAt) })}
                </span>
              </span>
              <button
                type="button"
                disabled={busy}
                onclick={() => void removeLink(link)}
                class="border-line hover:bg-surface-3 shrink-0 rounded-lg border px-3 py-1.5 text-sm"
              >
                {t('cast.linkedRemove')}
              </button>
            </li>
          {/each}
        </ul>
      {/if}
    </section>

    <!-- Name dieses Fernsehers (so steht er in der Auswahl am Handy) -->
    <section class="border-line bg-surface-2 mt-6 rounded-2xl border p-5">
      <h2 class="mb-1 text-sm font-semibold">{t('cast.screenName')}</h2>
      <p class="mb-3 text-xs text-zinc-500">{t('cast.screenNameHint')}</p>
      {#if renaming}
        <form onsubmit={saveName} class="flex flex-col gap-2 sm:flex-row">
          <input
            type="text"
            bind:value={nameInput}
            maxlength="60"
            required
            class="border-line bg-surface focus:border-accent min-w-0 flex-1 rounded-lg border px-3 py-2 text-sm outline-none"
          />
          <button
            type="submit"
            disabled={busy || !nameInput.trim()}
            class="bg-accent hover:bg-accent-hover rounded-lg px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
          >
            {t('common.save')}
          </button>
          <button
            type="button"
            onclick={() => (renaming = false)}
            class="border-line hover:bg-surface-3 rounded-lg border px-4 py-2 text-sm"
          >
            {t('common.cancel')}
          </button>
        </form>
      {:else}
        <div class="flex items-center justify-between gap-3">
          <p class="truncate text-base font-semibold">{screenName || castReceiver.name}</p>
          <button
            type="button"
            onclick={() => {
              nameInput = screenName || castReceiver.name;
              renaming = true;
            }}
            class="border-line hover:bg-surface-3 shrink-0 rounded-lg border px-3 py-1.5 text-sm"
          >
            {t('cast.screenRename')}
          </button>
        </div>
      {/if}
    </section>
  {/if}
</div>
