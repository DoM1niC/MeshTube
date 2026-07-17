<script lang="ts">
  import ImageCropUpload from '$lib/components/ImageCropUpload.svelte';

  let { data } = $props();

  let name = $state(data.channel.name);
  let handle = $state(data.channel.handle);
  let description = $state(data.channel.description);
  let saving = $state(false);
  let message = $state<{ ok: boolean; text: string } | null>(null);

  async function save(event: SubmitEvent) {
    event.preventDefault();
    saving = true;
    message = null;
    const res = await fetch(`/api/v1/channels/${data.channel.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, handle: handle.toLowerCase(), description }),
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
      <div class="flex items-center">
        <span
          class="border-line bg-surface-3 rounded-l-lg border border-r-0 px-3 py-2 text-sm text-zinc-400"
        >
          @
        </span>
        <input
          type="text"
          bind:value={handle}
          required
          pattern="[a-z0-9][a-z0-9._\-]&lbrace;1,28&rbrace;[a-z0-9]"
          title="3–30 Zeichen: Kleinbuchstaben, Ziffern, . _ -"
          class="border-line bg-surface-2 focus:border-accent w-full rounded-r-lg border px-3 py-2 text-sm outline-none"
        />
      </div>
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
