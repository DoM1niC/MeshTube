<script lang="ts">
  let { tags = $bindable([] as string[]), max = 10 }: { tags?: string[]; max?: number } = $props();

  let input = $state('');

  function addTag() {
    const tag = input.trim().toLowerCase().replace(/^#+/, '');
    input = '';
    if (!tag || tags.includes(tag) || tags.length >= max) return;
    tags = [...tags, tag];
  }

  function onKeydown(event: KeyboardEvent) {
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault();
      addTag();
    } else if (event.key === 'Backspace' && input === '' && tags.length > 0) {
      tags = tags.slice(0, -1);
    }
  }
</script>

<div
  class="border-line bg-surface focus-within:border-accent flex flex-wrap items-center gap-1.5 rounded-lg border px-2 py-1.5"
>
  {#each tags as tag (tag)}
    <span class="bg-surface-3 flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs">
      #{tag}
      <button
        type="button"
        onclick={() => (tags = tags.filter((t) => t !== tag))}
        class="hover:text-accent text-zinc-400"
        aria-label="Tag {tag} entfernen"
      >
        ×
      </button>
    </span>
  {/each}
  <input
    type="text"
    bind:value={input}
    onkeydown={onKeydown}
    onblur={addTag}
    placeholder={tags.length >= max ? `Maximal ${max} Tags` : 'Tag eingeben, Enter drücken'}
    disabled={tags.length >= max}
    class="min-w-32 flex-1 bg-transparent px-1 py-0.5 text-sm outline-none disabled:opacity-50"
  />
</div>
