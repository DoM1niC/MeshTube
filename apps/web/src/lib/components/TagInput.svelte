<script lang="ts">
  import { apiFetch } from '#lib/api.ts';
  import { fly, scale } from 'svelte/transition';
  import { quintOut } from 'svelte/easing';

  import { t } from '#lib/i18n/index.svelte.ts';
  let { tags = $bindable([] as string[]), max = 10 }: { tags?: string[]; max?: number } = $props();

  let input = $state('');
  let suggestions = $state<string[]>([]);
  let highlighted = $state(-1);
  let debounceTimer: ReturnType<typeof setTimeout> | undefined;

  function addTag(value?: string) {
    const tag = (value ?? input).trim().toLowerCase().replace(/^#+/, '');
    // Ausstehende Vorschlagssuche verwerfen — sie klappte sonst unter dem
    // gerade geleerten Feld wieder auf
    clearTimeout(debounceTimer);
    input = '';
    suggestions = [];
    highlighted = -1;
    if (!tag || tags.includes(tag) || tags.length >= max) return;
    tags = [...tags, tag];
  }

  // Globale Vorschläge aus bereits verwendeten Tags
  function onInput() {
    clearTimeout(debounceTimer);
    const query = input.trim().toLowerCase().replace(/^#+/, '');
    if (!query) {
      suggestions = [];
      highlighted = -1;
      return;
    }
    debounceTimer = setTimeout(async () => {
      try {
        const res = await apiFetch(`/api/v1/tags/suggest?q=${encodeURIComponent(query)}`);
        if (res.ok) {
          const found = (await res.json()) as string[];
          // Antwort auf eine überholte Eingabe (weitergetippt, Tag schon gesetzt)
          if (query !== input.trim().toLowerCase().replace(/^#+/, '')) return;
          suggestions = found.filter((t) => !tags.includes(t));
          highlighted = -1;
        }
      } catch {
        suggestions = [];
      }
    }, 200);
  }

  function onKeydown(event: KeyboardEvent) {
    if (event.key === 'ArrowDown' && suggestions.length > 0) {
      event.preventDefault();
      highlighted = (highlighted + 1) % suggestions.length;
    } else if (event.key === 'ArrowUp' && suggestions.length > 0) {
      event.preventDefault();
      highlighted = highlighted <= 0 ? suggestions.length - 1 : highlighted - 1;
    } else if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault();
      addTag(highlighted >= 0 ? suggestions[highlighted] : undefined);
    } else if (event.key === 'Escape') {
      suggestions = [];
      highlighted = -1;
    } else if (event.key === 'Backspace' && input === '' && tags.length > 0) {
      tags = tags.slice(0, -1);
    }
  }
</script>

<div class="relative">
  <div
    class="border-line bg-surface focus-within:border-accent flex flex-wrap items-center gap-1.5 rounded-lg border px-2 py-1.5"
  >
    {#each tags as tag (tag)}
      <span
        transition:scale={{ duration: 150, start: 0.8, easing: quintOut }}
        class="bg-surface-3 flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs"
      >
        #{tag}
        <button
          type="button"
          onclick={() => (tags = tags.filter((other) => other !== tag))}
          class="hover:text-accent-text text-zinc-400"
          aria-label={t('studio.tagRemove', { tag })}
        >
          ×
        </button>
      </span>
    {/each}
    <input
      type="text"
      bind:value={input}
      oninput={onInput}
      onkeydown={onKeydown}
      placeholder={tags.length >= max
        ? t('studio.tagsMaxReached', { max })
        : t('studio.tagPlaceholder')}
      disabled={tags.length >= max}
      class="min-w-32 flex-1 bg-transparent px-1 py-0.5 text-sm outline-none disabled:opacity-50"
    />
  </div>
  {#if suggestions.length > 0}
    <ul
      transition:fly={{ y: -4, duration: 150, easing: quintOut }}
      class="border-line bg-surface-2 absolute top-full right-0 left-0 z-30 mt-1 overflow-hidden rounded-lg border shadow-xl"
    >
      {#each suggestions as suggestion, index (suggestion)}
        <li>
          <button
            type="button"
            onclick={() => addTag(suggestion)}
            class="w-full px-3 py-2 text-left text-sm {index === highlighted
              ? 'bg-surface-3'
              : 'hover:bg-surface-3'}"
          >
            #{suggestion}
          </button>
        </li>
      {/each}
    </ul>
  {/if}
</div>
