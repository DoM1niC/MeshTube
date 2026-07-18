<script lang="ts">
  // Admin-Modal „Kanal übertragen": neuen Inhaber unter allen Nutzern der
  // Instanz per Suche wählen. Der Kanal wechselt komplett das Konto (der
  // bisherige Inhaber verliert jeden Zugriff).
  import { apiFetch, resolveUrl } from '$lib/api';
  import { fade, scale } from 'svelte/transition';
  import { quintOut } from 'svelte/easing';
  import { confirmDialog, toast } from '$lib/ui.svelte';

  interface AdminUser {
    id: string;
    email: string;
    displayName: string;
    avatarUrl: string | null;
  }

  let {
    channel,
    open = $bindable(false),
    ontransferred,
  }: {
    channel: { id: string; name: string; handle: string; owner: { email: string } } | null;
    open?: boolean;
    ontransferred?: () => void;
  } = $props();

  let query = $state('');
  let users = $state<AdminUser[]>([]);
  let loading = $state(false);
  let transferringId = $state<string | null>(null);
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;

  // Bei jedem Öffnen frisch laden
  $effect(() => {
    if (open) {
      query = '';
      transferringId = null;
      void loadUsers('');
    }
  });

  async function loadUsers(q: string) {
    loading = true;
    const res = await apiFetch(`/api/v1/admin/users${q ? `?q=${encodeURIComponent(q)}` : ''}`);
    // Endpoint liefert paginiert: { items, nextCursor }
    const body = res.ok ? ((await res.json()) as { items: AdminUser[] }) : { items: [] };
    users = body.items ?? [];
    loading = false;
  }

  function onSearchInput() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => void loadUsers(query.trim()), 250);
  }

  async function transfer(user: AdminUser) {
    if (transferringId || !channel) return;
    const ok = await confirmDialog({
      title: 'Kanal übertragen?',
      message: `Inhaberschaft von „${channel.name}“ (@${channel.handle}) an ${user.displayName} (${user.email}) übertragen? Der bisherige Inhaber verliert danach jeden Zugriff auf den Kanal.`,
      confirmLabel: 'Übertragen',
      danger: true,
    });
    if (!ok) return;
    transferringId = user.id;
    try {
      const res = await apiFetch(`/api/v1/admin/channels/${channel.id}/transfer`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: user.id }),
      });
      if (res.ok) {
        toast(`Kanal an ${user.displayName} übertragen.`, 'success');
        open = false;
        ontransferred?.();
      } else {
        const errBody = (await res.json().catch(() => null)) as {
          error?: { message?: string };
        } | null;
        toast(errBody?.error?.message ?? 'Übertragen fehlgeschlagen.', 'error');
      }
    } catch {
      toast('Übertragen fehlgeschlagen.', 'error');
    } finally {
      transferringId = null;
    }
  }

  function onDocumentKeydown(event: KeyboardEvent) {
    if (open && event.key === 'Escape') open = false;
  }
</script>

<svelte:document onkeydown={onDocumentKeydown} />

{#if open && channel}
  <div
    transition:fade={{ duration: 150 }}
    class="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4"
  >
    <button
      type="button"
      onclick={() => (open = false)}
      class="absolute inset-0 cursor-default"
      aria-label="Dialog schließen"
      tabindex="-1"
    ></button>
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Kanal übertragen"
      transition:scale={{ duration: 180, start: 0.95, easing: quintOut }}
      class="border-line bg-surface-2 relative flex max-h-[80vh] w-full max-w-md flex-col rounded-2xl border p-5 shadow-2xl"
    >
      <div class="mb-1 flex items-center justify-between gap-3">
        <h3 class="text-lg font-bold">Kanal übertragen</h3>
        <button
          type="button"
          onclick={() => (open = false)}
          class="hover:bg-surface-3 -m-1 rounded-full p-1.5 text-zinc-400 transition-colors hover:text-zinc-100"
          aria-label="Schließen"
        >
          <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path stroke-linecap="round" d="M6 6l12 12M18 6 6 18" />
          </svg>
        </button>
      </div>
      <p class="mb-3 line-clamp-1 text-sm text-zinc-400">
        „{channel.name}“ (@{channel.handle}) — neuen Inhaber wählen
      </p>

      <input
        type="search"
        bind:value={query}
        oninput={onSearchInput}
        placeholder="Nutzer suchen (Name oder E-Mail) …"
        class="border-line bg-surface focus:border-accent mb-3 w-full rounded-lg border px-3 py-2 text-sm outline-none"
      />

      <div class="-mx-1 flex-1 overflow-y-auto">
        {#if loading}
          <p class="px-2 py-4 text-sm text-zinc-500">Lädt …</p>
        {:else if users.length === 0}
          <p class="px-2 py-4 text-sm text-zinc-500">Keine Nutzer gefunden.</p>
        {:else}
          <div class="space-y-0.5">
            {#each users as user (user.id)}
              {@const isCurrent = user.email === channel.owner.email}
              <button
                type="button"
                disabled={isCurrent || transferringId !== null}
                onclick={() => transfer(user)}
                class="hover:bg-surface-3 flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left transition-colors disabled:opacity-50"
              >
                <div class="bg-surface-3 h-9 w-9 shrink-0 overflow-hidden rounded-full">
                  {#if user.avatarUrl}
                    <img src={resolveUrl(user.avatarUrl)} alt="" class="h-full w-full object-cover" />
                  {:else}
                    <div
                      class="from-accent flex h-full w-full items-center justify-center bg-gradient-to-br to-purple-600 text-sm font-bold text-white"
                    >
                      {user.displayName.slice(0, 1).toUpperCase()}
                    </div>
                  {/if}
                </div>
                <div class="min-w-0 flex-1">
                  <p class="truncate text-sm font-medium">
                    {user.displayName}
                    {#if isCurrent}<span class="text-xs text-zinc-500">(aktueller Inhaber)</span>{/if}
                  </p>
                  <p class="truncate text-xs text-zinc-500">{user.email}</p>
                </div>
                {#if transferringId === user.id}
                  <span class="text-xs text-zinc-400">…</span>
                {/if}
              </button>
            {/each}
          </div>
        {/if}
      </div>
      <p class="mt-3 text-xs text-zinc-500">
        Hinweis: Der Standard-Kanal eines Kontos kann nicht übertragen werden.
      </p>
    </div>
  </div>
{/if}
