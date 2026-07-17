<script lang="ts" module>
  export interface MentionCandidate {
    name: string;
    avatarUrl?: string | null;
    color?: string;
  }
</script>

<script lang="ts">
  import { tick } from 'svelte';
  import { resolveUrl } from '$lib/api';

  // Textarea mit @-Erwähnungs-Autovervollständigung. `candidates` liefert die
  // vorschlagbaren Namen (z. B. bisherige Chatter / Kommentatoren). Enter wählt
  // bei offenem Dropdown den Vorschlag, sonst löst es (falls gesetzt) `onEnter` aus.
  let {
    value = $bindable(''),
    candidates = [],
    element = $bindable(),
    placeholder = '',
    rows = 1,
    maxlength = undefined,
    class: className = '',
    wrapperClass = '',
    autogrow = false,
    autofocus = false,
    onEnter = undefined,
    onfocus = undefined,
  }: {
    value?: string;
    candidates?: MentionCandidate[];
    element?: HTMLTextAreaElement;
    placeholder?: string;
    rows?: number;
    maxlength?: number;
    class?: string;
    wrapperClass?: string;
    autogrow?: boolean;
    autofocus?: boolean;
    onEnter?: () => void;
    onfocus?: (event: FocusEvent) => void;
  } = $props();

  let open = $state(false);
  let query = $state('');
  let start = $state(-1);
  let index = $state(0);

  // Höhe an den Inhalt anpassen (auch bei programmatischem Ändern, z. B. Emoji)
  $effect(() => {
    if (!autogrow) return;
    const ta = element;
    if (!ta) return;
    void value;
    ta.style.height = 'auto';
    ta.style.height = `${ta.scrollHeight}px`;
  });

  $effect(() => {
    const ta = element;
    if (autofocus && ta) {
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
      setTimeout(() => ta.scrollIntoView({ block: 'center', behavior: 'smooth' }), 350);
    }
  });

  const matches = $derived(
    open
      ? candidates.filter((c) => c.name.toLowerCase().includes(query.toLowerCase())).slice(0, 6)
      : [],
  );
  $effect(() => {
    if (index >= matches.length) index = 0;
  });

  function updateMention() {
    const ta = element;
    if (!ta) {
      open = false;
      return;
    }
    const pos = ta.selectionStart ?? value.length;
    const before = value.slice(0, pos);
    // '@' + Teilwort direkt am Cursor (auch Sonderzeichen erlaubt, außer @ und :),
    // davor Zeilenanfang oder Leerzeichen
    const m = before.match(/(?:^|\s)@([^\s@:]{0,40})$/u);
    if (m) {
      start = pos - m[1].length - 1;
      query = m[1];
      index = 0;
      open = true;
    } else {
      open = false;
    }
  }

  function pick(name: string) {
    const ta = element;
    if (start < 0 || !ta) return;
    const pos = ta.selectionStart ?? value.length;
    const after = value.slice(pos);
    value = `${value.slice(0, start)}@${name} ${after}`;
    open = false;
    const caret = start + name.length + 2;
    void tick().then(() => {
      ta.focus();
      ta.setSelectionRange(caret, caret);
    });
  }

  function onKeydown(event: KeyboardEvent) {
    if (open && matches.length > 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        index = (index + 1) % matches.length;
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        index = (index - 1 + matches.length) % matches.length;
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        pick(matches[index]!.name);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        open = false;
        return;
      }
    }
    if (event.key === 'Enter' && !event.shiftKey && onEnter) {
      event.preventDefault();
      onEnter();
    }
  }
</script>

<div class="relative {wrapperClass}">
  <textarea
    bind:this={element}
    bind:value
    oninput={updateMention}
    onkeydown={onKeydown}
    onblur={() => setTimeout(() => (open = false), 120)}
    {onfocus}
    {rows}
    {maxlength}
    {placeholder}
    class={className}
  ></textarea>
  {#if open && matches.length > 0}
    <div
      class="border-line bg-surface-2 absolute bottom-full left-0 z-30 mb-1 max-h-56 w-56 overflow-y-auto rounded-xl border py-1 text-sm shadow-xl"
    >
      {#each matches as c, i (c.name)}
        <button
          type="button"
          onmousedown={(event) => {
            event.preventDefault();
            pick(c.name);
          }}
          class="flex w-full items-center gap-2 px-3 py-1.5 text-left {i === index
            ? 'bg-surface-3'
            : 'hover:bg-surface-3'}"
        >
          {#if c.avatarUrl}
            <img
              src={resolveUrl(c.avatarUrl)}
              alt=""
              class="h-5 w-5 shrink-0 rounded-full object-cover"
            />
          {:else}
            <span
              class="h-2 w-2 shrink-0 rounded-full"
              style="background: {c.color ?? 'var(--color-accent)'}"
            ></span>
          {/if}
          <span class="truncate" style={c.color ? `color: ${c.color}` : ''}>{c.name}</span>
        </button>
      {/each}
    </div>
  {/if}
</div>
