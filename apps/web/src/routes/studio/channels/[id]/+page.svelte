<script lang="ts">
  import { untrack } from 'svelte';
  import { apiFetch } from '#lib/api.ts';
  import { goto } from '$app/navigation';
  import ChannelAudienceSection from '#lib/components/ChannelAudienceSection.svelte';
  import ChannelEditors from '#lib/components/ChannelEditors.svelte';
  import ChannelSyncSection from '#lib/components/ChannelSyncSection.svelte';
  import HandleInput from '#lib/components/HandleInput.svelte';
  import ImageCropUpload from '#lib/components/ImageCropUpload.svelte';
  import Select from '#lib/components/Select.svelte';
  import type { ChannelLink, ChannelLinkPlatform } from '@meshtube/shared';
  import { channelLinkPlatforms } from '@meshtube/shared/constants';
  import { platformLabel, platformMeta } from '#lib/channelLinks.ts';
  import { confirmDialog, toast } from '#lib/ui.svelte.ts';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { pageTitle } from '#lib/instance.svelte.ts';

  let { data } = $props();

  // Admins dürfen fremde Kanäle bearbeiten (Sichtbarkeit etc.), auch ohne Inhaber zu sein
  const isAdmin = $derived(data.user?.role === 'admin');

  // Kanal übertragen (nur Inhaber)
  let transferHandle = $state('');
  let transferring = $state(false);
  async function transfer(event: SubmitEvent) {
    event.preventDefault();
    const h = transferHandle.trim().replace(/^@/, '');
    if (!h || transferring) return;
    const ok = await confirmDialog({
      title: t('studio.transferChannelTitle'),
      message: t('studio.transferChannelMessage', { name: data.channel.name, handle: h }),
      confirmLabel: t('studio.transfer'),
      danger: true,
    });
    if (!ok) return;
    transferring = true;
    const res = await apiFetch(`/api/v1/channels/${data.channel.id}/transfer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ handle: h }),
    }).catch(() => null);
    transferring = false;
    if (res?.ok) {
      toast(t('studio.channelTransferred'), 'success');
      void goto('/studio/channels');
    } else {
      const body = (await res?.json().catch(() => null)) as { error?: { message?: string } } | null;
      toast(body?.error?.message ?? t('studio.transferFailed'), 'error');
    }
  }

  // Kanaldaten sofort an alle Follower-Instanzen pushen
  let refederating = $state(false);
  async function refederate() {
    if (refederating) return;
    refederating = true;
    const res = await apiFetch(`/api/v1/channels/${data.channel.id}/federate`, {
      method: 'POST',
    }).catch(() => null);
    refederating = false;
    if (res?.ok) {
      const body = (await res.json()) as {
        delivered: number;
        videos?: number;
        totalVideos?: number;
      };
      toast(
        body.delivered > 0
          ? t('studio.refederateSent', {
              count: body.delivered,
              videos: body.videos ?? 0,
              total: body.totalVideos ?? body.videos ?? 0,
            })
          : t('studio.refederateNoFollowers'),
        body.delivered > 0 ? 'success' : 'info',
      );
    } else {
      const body = (await res?.json().catch(() => null)) as { error?: { message?: string } } | null;
      toast(body?.error?.message ?? t('studio.refederateFailed'), 'error');
    }
  }

  type EditLink = { platform: ChannelLinkPlatform; url: string; label: string };

  // Formularwerte: Stand beim Öffnen — ein Neuladen der Daten überschreibt
  // nichts; ein anderer Kanal ist ein anderer Pfad, den baut das Root-Layout neu auf
  const initial = untrack(() => data.channel);
  let name = $state(initial.name);
  let handle = $state(initial.handle);
  let description = $state(initial.description);
  let links = $state<EditLink[]>(
    initial.links.map((l) => ({ platform: l.platform, url: l.url, label: l.label ?? '' })),
  );
  let saving = $state(false);
  let message = $state<{ ok: boolean; text: string } | null>(null);

  const MAX_LINKS = 15;

  function addLink() {
    if (links.length >= MAX_LINKS) return;
    links.push({ platform: 'website', url: '', label: '' });
  }

  function removeLink(index: number) {
    links.splice(index, 1);
  }

  // Leere Links verwerfen, Label nur bei 'other' übernehmen.
  function cleanedLinks(): ChannelLink[] {
    return links
      .filter((l) => l.url.trim().length > 0)
      .map((l) => {
        const link: ChannelLink = { platform: l.platform, url: l.url.trim() };
        if (l.platform === 'other' && l.label.trim()) link.label = l.label.trim();
        return link;
      });
  }

  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (saving) return;
    saving = true;
    message = null;
    const res = await apiFetch(`/api/v1/channels/${data.channel.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name,
        handle: handle.toLowerCase(),
        description,
        links: cleanedLinks(),
      }),
    }).catch(() => null);
    saving = false;
    // Netzfehler: melden statt den Knopf gesperrt zu lassen (Eingaben wären verloren)
    if (!res) {
      message = { ok: false, text: t('studio.saveFailed') };
      return;
    }
    if (res.ok) {
      message = { ok: true, text: t('studio.saved') };
    } else {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      message = { ok: false, text: body?.error?.message ?? t('studio.saveFailed') };
    }
  }
</script>

<svelte:head>
  <title>{pageTitle(t('studio.editChannelPageTitle'))}</title>
</svelte:head>

<div class="mx-auto max-w-3xl">
  <a href="/studio/channels" class="mb-4 inline-block text-sm text-zinc-400 hover:underline">
    ← {t('studio.myChannels')}
  </a>
  <h1 class="mb-6 text-2xl font-bold">
    {t('studio.editChannelHeading', { handle: data.channel.handle })}
  </h1>

  <div class="mb-6 space-y-5">
    <div>
      <span class="mb-1 block text-sm text-zinc-400">{t('studio.channelAvatarLabel')}</span>
      <ImageCropUpload
        endpoint="/api/v1/channels/{data.channel.id}/avatar"
        aspect={1}
        shape="round"
        label={t('settings.changeAvatar')}
        currentUrl={data.channel.avatarUrl}
        fallbackText={data.channel.name}
      />
    </div>
    <div>
      <span class="mb-1 block text-sm text-zinc-400">{t('studio.channelBannerLabel')}</span>
      <ImageCropUpload
        endpoint="/api/v1/channels/{data.channel.id}/banner"
        aspect={16 / 5}
        shape="banner"
        label={t('studio.changeBanner')}
        currentUrl={data.channel.bannerUrl}
      />
    </div>
  </div>

  <form onsubmit={save} class="space-y-4">
    <label class="block">
      <span class="mb-1 block text-sm text-zinc-400">{t('studio.nameLabel')}</span>
      <input
        type="text"
        bind:value={name}
        required
        maxlength="64"
        class="border-line bg-surface-2 focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none"
      />
    </label>
    <label class="block">
      <span class="mb-1 block text-sm text-zinc-400">{t('studio.handleLabel')}</span>
      <HandleInput
        bind:value={handle}
        excludeChannelId={data.channel.id}
        originalHandle={data.channel.handle}
      />
      <span class="mt-1 block text-xs text-zinc-500">
        {t('studio.handleChangeWarning')}
      </span>
    </label>
    <label class="block">
      <span class="mb-1 block text-sm text-zinc-400">{t('studio.descriptionLabel')}</span>
      <textarea
        bind:value={description}
        rows="4"
        maxlength="1000"
        class="border-line bg-surface-2 focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none"
      ></textarea>
    </label>

    <div class="block">
      <span class="mb-1 block text-sm text-zinc-400">{t('studio.linksHeading')}</span>
      <p class="mb-2 text-xs text-zinc-500">
        {t('studio.linksHint')}
      </p>
      <div class="space-y-2">
        {#each links as link, i (i)}
          <div
            class="border-line bg-surface-2 flex flex-wrap items-start gap-2 rounded-lg border p-2"
          >
            <Select
              value={link.platform}
              onChange={(v) => (link.platform = v as ChannelLinkPlatform)}
              options={channelLinkPlatforms.map((platform) => ({
                value: platform,
                label: platformLabel(platform),
              }))}
              ariaLabel={t('studio.platform')}
              class="bg-surface-3 px-2"
            />
            <input
              type="text"
              bind:value={link.url}
              maxlength="300"
              placeholder={platformMeta[link.platform].placeholder}
              class="border-line bg-surface-3 focus:border-accent min-w-40 flex-1 rounded-lg border px-3 py-2 text-sm outline-none"
              aria-label={t('studio.address')}
            />
            {#if link.platform === 'other'}
              <input
                type="text"
                bind:value={link.label}
                maxlength="40"
                placeholder={t('auth.displayName')}
                class="border-line bg-surface-3 focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none sm:w-40"
                aria-label={t('auth.displayName')}
              />
            {/if}
            <button
              type="button"
              onclick={() => removeLink(i)}
              class="hover:bg-line text-zinc-400 hover:text-red-400 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg transition-colors"
              aria-label={t('studio.removeLink')}
              title={t('studio.removeLink')}
            >
              <svg
                viewBox="0 0 24 24"
                class="h-5 w-5"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
              >
                <path d="M18 6 6 18M6 6l12 12" />
              </svg>
            </button>
          </div>
        {/each}
      </div>
      {#if links.length < MAX_LINKS}
        <button
          type="button"
          onclick={addLink}
          class="border-line hover:bg-surface-2 mt-2 rounded-lg border border-dashed px-4 py-2 text-sm text-zinc-300 transition-colors"
        >
          {t('studio.addLink')}
        </button>
      {/if}
    </div>

    {#if message}
      <p
        class="rounded-lg px-4 py-3 text-sm {message.ok
          ? 'bg-emerald-500/15 text-emerald-400'
          : 'bg-red-500/15 text-red-400'}"
      >
        {message.text}
      </p>
    {/if}

    <button
      type="submit"
      disabled={saving}
      class="bg-accent hover:bg-accent-hover rounded-lg px-6 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
    >
      {saving ? t('studio.saving') : t('common.save')}
    </button>
  </form>

  {#if data.channel.isOwner || isAdmin}
    <!-- Sichtbarkeit des Kanals + Inhalte (Inhaber/Admin) -->
    <section class="mt-10">
      <ChannelAudienceSection channelId={data.channel.id} initial={data.channel.audience} />
    </section>
  {/if}

  {#if data.channel.isOwner}
    <!-- Bearbeiter verwalten (nur Inhaber) -->
    <section class="border-line mt-10 border-t pt-6">
      <h2 class="text-lg font-bold">{t('studio.editorsHeading')}</h2>
      <p class="mt-1 mb-3 text-sm text-zinc-400">
        {t('studio.editorsHint')}
      </p>
      <ChannelEditors channelId={data.channel.id} />
    </section>

    <ChannelSyncSection channelId={data.channel.id} />

    <section class="border-line mt-8 border-t pt-6">
      <h2 class="text-lg font-bold">{t('studio.federationHeading')}</h2>
      <p class="mt-1 mb-3 max-w-2xl text-sm text-zinc-400">
        {t('studio.federationHint')}
      </p>
      <button
        type="button"
        onclick={refederate}
        disabled={refederating}
        class="border-line hover:bg-surface-3 rounded-lg border px-4 py-2 text-sm font-medium disabled:opacity-50"
      >
        {refederating ? t('studio.refederating') : t('studio.refederate')}
      </button>
    </section>

    {#if !data.channel.isDefault}
      <!-- Kanal übertragen (nur Inhaber, nicht der Standard-Kanal) -->
      <section class="mt-8 rounded-xl border border-red-500/30 bg-red-500/5 p-4">
        <h2 class="text-lg font-bold text-red-400">{t('studio.transferChannelHeading')}</h2>
        <p class="mt-1 mb-3 text-sm text-zinc-400">
          {t('studio.transferChannelHint')}
        </p>
        <form onsubmit={transfer} class="flex max-w-md flex-wrap gap-2">
          <input
            type="text"
            bind:value={transferHandle}
            placeholder={t('studio.transferHandlePlaceholder')}
            aria-label={t('studio.transferHandleAria')}
            class="border-line bg-surface-2 focus:border-accent w-full min-w-48 flex-1 rounded-lg border px-3 py-2 text-sm outline-none"
          />
          <button
            type="submit"
            disabled={transferring || transferHandle.trim() === ''}
            class="shrink-0 rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white hover:bg-red-500 disabled:opacity-50"
          >
            {transferring ? t('studio.transferring') : t('studio.transfer')}
          </button>
        </form>
      </section>
    {/if}
  {/if}
</div>
