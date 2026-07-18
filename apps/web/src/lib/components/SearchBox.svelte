<script lang="ts">
  // Suchfeld mit Vorschlags-Dropdown (YT-Stil): eigene letzte Suchen (localStorage,
  // Uhr-Icon), meistgesuchte Begriffe + passende Kanäle vom Server
  // (GET /api/v1/search/suggest). Bedienung: ↑/↓ + Enter, Escape, Außenklick.
  import { apiFetch, resolveUrl } from '$lib/api';
  import { goto } from '$app/navigation';

  interface SuggestChannel {
    id: string;
    name: string;
    handle: string;
    avatarUrl: string | null;
  }
  type Item =
    | { kind: 'recent'; text: string }
    | { kind: 'query'; text: string }
    | { kind: 'tag'; text: string }
    | { kind: 'channel'; channel: SuggestChannel };

  let { initialQuery = '' }: { initialQuery?: string } = $props();

  // Schreibbares $derived: Navigation auf /search?q=… aktualisiert das Feld,
  // Tippen überschreibt lokal (Topbar: initialQuery bleibt '')
  let query = $derived(initialQuery);
  let open = $state(false);
  let highlighted = $state(-1);
  let container: HTMLDivElement | undefined = $state();
  let inputEl: HTMLInputElement | undefined = $state();

  let recent = $state<string[]>([]);
  let serverQueries = $state<string[]>([]);
  let tags = $state<string[]>([]);
  let channels = $state<SuggestChannel[]>([]);
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;

  const RECENT_KEY = 'mt_recent_searches';

  function loadRecent() {
    try {
      const parsed = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as unknown;
      recent = Array.isArray(parsed)
        ? parsed.filter((entry): entry is string => typeof entry === 'string')
        : [];
    } catch {
      recent = [];
    }
  }
  function persistRecent() {
    localStorage.setItem(RECENT_KEY, JSON.stringify(recent.slice(0, 10)));
  }
  function rememberSearch(value: string) {
    const norm = value.trim();
    if (!norm) return;
    recent = [norm, ...recent.filter((r) => r.toLowerCase() !== norm.toLowerCase())].slice(0, 10);
    persistRecent();
  }
  function removeRecent(value: string) {
    recent = recent.filter((r) => r !== value);
    persistRecent();
  }

  // Server-Vorschläge debounced laden (auch bei leerem Feld: „meistgesucht")
  $effect(() => {
    if (!open) return;
    const q = query.trim();
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      void apiFetch(`/api/v1/search/suggest?q=${encodeURIComponent(q)}`)
        .then((res) =>
          res.ok
            ? (res.json() as Promise<{
                queries: string[];
                channels: SuggestChannel[];
                tags: string[];
              }>)
            : null,
        )
        .then((body) => {
          if (body) {
            serverQueries = body.queries;
            channels = body.channels;
            tags = body.tags ?? [];
          }
        })
        .catch(() => {});
    }, 150);
    return () => {
      if (debounceTimer) clearTimeout(debounceTimer);
    };
  });

  const shownRecent = $derived.by(() => {
    const q = query.trim().toLowerCase();
    const matching = q ? recent.filter((r) => r.toLowerCase().startsWith(q)) : recent;
    return matching.slice(0, q ? 4 : 6);
  });
  const shownQueries = $derived.by(() => {
    const seen = shownRecent.map((r) => r.toLowerCase());
    return serverQueries.filter((s) => !seen.includes(s.toLowerCase())).slice(0, 6);
  });
  // Tag-Treffer, die nicht schon als Verlauf/Suchbegriff auftauchen
  const shownTags = $derived.by(() => {
    const seen = new Set([
      ...shownRecent.map((r) => r.toLowerCase()),
      ...shownQueries.map((q) => q.toLowerCase()),
    ]);
    return tags.filter((t) => !seen.has(t.toLowerCase())).slice(0, 5);
  });
  const itemList = $derived<Item[]>([
    ...shownRecent.map((text): Item => ({ kind: 'recent', text })),
    ...shownQueries.map((text): Item => ({ kind: 'query', text })),
    ...shownTags.map((text): Item => ({ kind: 'tag', text })),
    ...channels.map((channel): Item => ({ kind: 'channel', channel })),
  ]);

  function openDropdown() {
    loadRecent();
    open = true;
    highlighted = -1;
  }
  function close() {
    open = false;
    highlighted = -1;
  }

  function runSearch(value: string) {
    rememberSearch(value);
    close();
    inputEl?.blur();
    void goto(`/search?q=${encodeURIComponent(value)}`);
  }
  function pick(item: Item) {
    if (item.kind === 'channel') {
      close();
      inputEl?.blur();
      void goto(`/channel/@${item.channel.handle}`);
    } else if (item.kind === 'tag') {
      close();
      inputEl?.blur();
      void goto(`/tag/${encodeURIComponent(item.text)}`);
    } else {
      query = item.text;
      runSearch(item.text);
    }
  }

  function onSubmit(event: SubmitEvent) {
    event.preventDefault();
    const item = highlighted >= 0 ? itemList[highlighted] : undefined;
    if (item) {
      pick(item);
      return;
    }
    const q = query.trim();
    if (q) runSearch(q);
  }

  function onKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      close();
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    if (!open) {
      openDropdown();
      return;
    }
    const count = itemList.length;
    if (count === 0) return;
    if (event.key === 'ArrowDown') highlighted = (highlighted + 1) % count;
    else highlighted = highlighted <= 0 ? count - 1 : highlighted - 1;
  }

  function onDocumentClick(event: MouseEvent) {
    if (open && container && !container.contains(event.target as Node)) close();
  }
</script>

<svelte:document onclick={onDocumentClick} />

<div bind:this={container} class="relative w-full">
  <form onsubmit={onSubmit} class="flex w-full">
    <input
      bind:this={inputEl}
      type="search"
      bind:value={query}
      onfocus={openDropdown}
      oninput={() => {
        open = true;
        highlighted = -1;
      }}
      onkeydown={onKeydown}
      placeholder="Suchen"
      autocomplete="off"
      aria-label="Suchen"
      class="border-line bg-surface-2 focus:border-accent w-full rounded-l-full border px-4 py-1.5 text-sm outline-none"
    />
    <button
      type="submit"
      class="border-line bg-surface-3 hover:bg-line rounded-r-full border border-l-0 px-4"
      aria-label="Suchen"
    >
      <svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <circle cx="11" cy="11" r="7" />
        <path stroke-linecap="round" d="m20 20-3.5-3.5" />
      </svg>
    </button>
  </form>

  {#if open && itemList.length > 0}
    <div
      class="border-line bg-surface-2 absolute top-full right-0 left-0 z-50 mt-2 overflow-hidden rounded-xl border py-2 shadow-xl"
    >
      {#each itemList as item, index (item.kind === 'channel' ? `c:${item.channel.id}` : `${item.kind}:${item.text}`)}
        <div
          class="flex items-center {index === highlighted ? 'bg-surface-3' : 'hover:bg-surface-3'}"
        >
          <button
            type="button"
            onclick={() => pick(item)}
            class="flex min-w-0 flex-1 items-center gap-3 px-4 py-2 text-left text-sm"
          >
            {#if item.kind === 'recent'}
              <!-- Uhr: eigener Suchverlauf -->
              <svg
                class="h-4.5 w-4.5 shrink-0 text-zinc-400"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.8"
              >
                <path stroke-linecap="round" d="M12 8v4l3 3" />
                <circle cx="12" cy="12" r="9" />
              </svg>
              <span class="truncate">{item.text}</span>
            {:else if item.kind === 'query'}
              <!-- Lupe: beliebte Suche -->
              <svg
                class="h-4.5 w-4.5 shrink-0 text-zinc-400"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.8"
              >
                <circle cx="11" cy="11" r="7" />
                <path stroke-linecap="round" d="m20 20-3.5-3.5" />
              </svg>
              <span class="truncate">{item.text}</span>
            {:else if item.kind === 'tag'}
              <!-- Raute: bereits verwendeter Tag -->
              <svg
                class="h-4.5 w-4.5 shrink-0 text-zinc-400"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.8"
              >
                <path stroke-linecap="round" d="M10 3 8 21M16 3l-2 18M4 8h16M3 16h16" />
              </svg>
              <span class="truncate">#{item.text}</span>
            {:else if item.kind === 'channel'}
              <span class="h-7 w-7 shrink-0 overflow-hidden rounded-full">
                {#if item.channel.avatarUrl}
                  <img
                    src={resolveUrl(item.channel.avatarUrl)}
                    alt={item.channel.name}
                    class="h-full w-full object-cover"
                  />
                {:else}
                  <span
                    class="from-accent flex h-full w-full items-center justify-center bg-gradient-to-br to-purple-600 text-xs font-bold text-white"
                  >
                    {item.channel.name.slice(0, 1).toUpperCase()}
                  </span>
                {/if}
              </span>
              <span class="min-w-0">
                <span class="block truncate font-medium">{item.channel.name}</span>
                <span class="block truncate text-xs text-zinc-500">
                  @{item.channel.handle} · Kanal
                </span>
              </span>
            {/if}
          </button>
          {#if item.kind === 'recent'}
            <button
              type="button"
              onclick={() => removeRecent(item.text)}
              class="hover:bg-line mr-2 shrink-0 rounded-full p-1.5 text-zinc-400 hover:text-zinc-100"
              aria-label="„{item.text}“ aus dem Suchverlauf entfernen"
              title="Aus Suchverlauf entfernen"
            >
              <svg
                class="h-3.5 w-3.5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <path stroke-linecap="round" d="M6 6l12 12M18 6 6 18" />
              </svg>
            </button>
          {/if}
        </div>
      {/each}
    </div>
  {/if}
</div>
