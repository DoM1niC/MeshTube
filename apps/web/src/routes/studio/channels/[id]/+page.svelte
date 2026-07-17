<script lang="ts">
  import { apiFetch } from '$lib/api';
  import HandleInput from '$lib/components/HandleInput.svelte';
  import ImageCropUpload from '$lib/components/ImageCropUpload.svelte';
  import { channelLinkPlatforms, type ChannelLink, type ChannelLinkPlatform } from '@meshtube/shared';
  import { platformMeta } from '$lib/channelLinks';

  let { data } = $props();

  type EditLink = { platform: ChannelLinkPlatform; url: string; label: string };

  let name = $state(data.channel.name);
  let handle = $state(data.channel.handle);
  let description = $state(data.channel.description);
  let links = $state<EditLink[]>(
    data.channel.links.map((l) => ({ platform: l.platform, url: l.url, label: l.label ?? '' })),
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
    });
    saving = false;
    if (res.ok) {
      message = { ok: true, text: 'Gespeichert.' };
    } else {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      message = { ok: false, text: body?.error?.message ?? 'Speichern fehlgeschlagen.' };
    }
  }
</script>

<svelte:head>
  <title>Kanal bearbeiten — MeshTube</title>
</svelte:head>

<div class="mx-auto max-w-3xl">
  <a href="/studio/channels" class="mb-4 inline-block text-sm text-zinc-400 hover:underline">
    ← Meine Kanäle
  </a>
  <h1 class="mb-6 text-2xl font-bold">Kanal bearbeiten — @{data.channel.handle}</h1>

  <div class="mb-6 space-y-5">
    <div>
      <span class="mb-1 block text-sm text-zinc-400">Kanal-Avatar (1:1)</span>
      <ImageCropUpload
        endpoint="/api/v1/channels/{data.channel.id}/avatar"
        aspect={1}
        shape="round"
        label="Avatar ändern"
        currentUrl={data.channel.avatarUrl}
        fallbackText={data.channel.name}
      />
    </div>
    <div>
      <span class="mb-1 block text-sm text-zinc-400">Banner (16:5)</span>
      <ImageCropUpload
        endpoint="/api/v1/channels/{data.channel.id}/banner"
        aspect={16 / 5}
        shape="banner"
        label="Banner ändern"
        currentUrl={data.channel.bannerUrl}
      />
    </div>
  </div>

  <form onsubmit={save} class="space-y-4">
    <label class="block">
      <span class="mb-1 block text-sm text-zinc-400">Name</span>
      <input
        type="text"
        bind:value={name}
        required
        maxlength="64"
        class="border-line bg-surface-2 focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none"
      />
    </label>
    <label class="block">
      <span class="mb-1 block text-sm text-zinc-400">Handle</span>
      <HandleInput
        bind:value={handle}
        excludeChannelId={data.channel.id}
        originalHandle={data.channel.handle}
      />
      <span class="mt-1 block text-xs text-zinc-500">
        Achtung: Ändert die öffentliche Kanal-URL (/channel/@handle).
      </span>
    </label>
    <label class="block">
      <span class="mb-1 block text-sm text-zinc-400">Beschreibung</span>
      <textarea
        bind:value={description}
        rows="4"
        maxlength="1000"
        class="border-line bg-surface-2 focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none"
      ></textarea>
    </label>

    <div class="block">
      <span class="mb-1 block text-sm text-zinc-400">Links &amp; soziale Netzwerke</span>
      <p class="mb-2 text-xs text-zinc-500">
        Verlinke deine Profile auf Mastodon, Matrix, PeerTube und anderen Netzwerken. Sie erscheinen
        im „Über“-Tab deines Kanals.
      </p>
      <div class="space-y-2">
        {#each links as link, i (i)}
          <div class="border-line bg-surface-2 flex flex-wrap items-start gap-2 rounded-lg border p-2">
            <select
              bind:value={link.platform}
              class="border-line bg-surface-3 focus:border-accent rounded-lg border px-2 py-2 text-sm outline-none"
              aria-label="Plattform"
            >
              {#each channelLinkPlatforms as platform (platform)}
                <option value={platform}>{platformMeta[platform].label}</option>
              {/each}
            </select>
            <input
              type="text"
              bind:value={link.url}
              maxlength="300"
              placeholder={platformMeta[link.platform].placeholder}
              class="border-line bg-surface-3 focus:border-accent min-w-40 flex-1 rounded-lg border px-3 py-2 text-sm outline-none"
              aria-label="Adresse"
            />
            {#if link.platform === 'other'}
              <input
                type="text"
                bind:value={link.label}
                maxlength="40"
                placeholder="Anzeigename"
                class="border-line bg-surface-3 focus:border-accent w-full rounded-lg border px-3 py-2 text-sm outline-none sm:w-40"
                aria-label="Anzeigename"
              />
            {/if}
            <button
              type="button"
              onclick={() => removeLink(i)}
              class="hover:bg-line text-zinc-400 hover:text-red-400 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg transition-colors"
              aria-label="Link entfernen"
              title="Link entfernen"
            >
              <svg viewBox="0 0 24 24" class="h-5 w-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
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
          + Link hinzufügen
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
      {saving ? 'Speichert …' : 'Speichern'}
    </button>
  </form>
</div>
