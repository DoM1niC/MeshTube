<script lang="ts" module>
  export interface MentionCandidate {
    name: string;
    avatarUrl?: string | null;
    color?: string;
    /** Text, der hinter dem @ eingefügt wird (Default: name) — z. B. der Kanal-Handle */
    insert?: string;
    /** Zweitzeile im Dropdown (z. B. @handle bzw. handle@domain) */
    hint?: string;
  }
</script>

<script lang="ts">
  import { tick } from 'svelte';
  import { apiFetch, resolveUrl } from '$lib/api';

  // Textarea mit @-Erwähnungs-Autovervollständigung. `candidates` liefert die
  // lokalen Vorschläge (z. B. bisherige Chatter / Kommentatoren); zusätzlich
  // werden instanzweit Kanäle + bekannte föderierte Kanäle gesucht
  // (GET /api/v1/mentions/suggest — abschaltbar über `remoteSuggest`).
  // Enter wählt bei offenem Dropdown den Vorschlag, sonst löst es `onEnter` aus.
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
    remoteSuggest = true,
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
    /** Instanzweite Kanal-Suche (Server) zusätzlich zu `candidates` */
    remoteSuggest?: boolean;
    onEnter?: () => void;
    onfocus?: (event: FocusEvent) => void;
  } = $props();

  let open = $state(false);
  let query = $state('');
  let start = $state(-1);
  let index = $state(0);
  let serverItems = $state<MentionCandidate[]>([]);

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

  // Instanzweite Vorschläge nachladen (entprellt; Stale-Antworten verwerfen)
  $effect(() => {
    if (!remoteSuggest || !open || query.length === 0) {
      serverItems = [];
      return;
    }
    const q = query;
    let cancelled = false;
    const timer = setTimeout(() => {
      void apiFetch(`/api/v1/mentions/suggest?q=${encodeURIComponent(q)}`)
        .then((res) => (res.ok ? (res.json() as Promise<{ items: MentionSuggestItem[] }>) : null))
        .then((body) => {
          if (cancelled || !body) return;
          serverItems = body.items.map((item) => ({
            name: item.name,
            avatarUrl: item.avatarUrl,
            insert: item.handle,
            hint: item.kind === 'remote' ? item.handle : `@${item.handle}`,
          }));
        })
        .catch(() => {});
    }, 180);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  });

  interface MentionSuggestItem {
    kind: 'channel' | 'remote';
    name: string;
    handle: string;
    avatarUrl: string | null;
  }

  const matches = $derived.by(() => {
    if (!open) return [];
    const q = query.toLowerCase();
    const local = candidates.filter((c) => c.name.toLowerCase().includes(q));
    // Server-Treffer hinter die lokalen; Dubletten (gleicher Einfügetext/Name) raus
    const seen: Record<string, boolean> = {};
    for (const c of local) seen[(c.insert ?? c.name).toLowerCase()] = true;
    const merged = [...local];
    for (const item of serverItems) {
      const key = (item.insert ?? item.name).toLowerCase();
      if (seen[key] || seen[item.name.toLowerCase()]) continue;
      seen[key] = true;
      merged.push(item);
    }
    return merged.slice(0, 8);
  });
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

  function pick(candidate: MentionCandidate) {
    const ta = element;
    if (start < 0 || !ta) return;
    const inserted = candidate.insert ?? candidate.name;
    const pos = ta.selectionStart ?? value.length;
    const after = value.slice(pos);
    value = `${value.slice(0, start)}@${inserted} ${after}`;
    open = false;
    const caret = start + inserted.length + 2;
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
        pick(matches[index]!);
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
      class="border-line bg-surface-2 absolute bottom-full left-0 z-30 mb-1 max-h-56 w-64 overflow-y-auto rounded-xl border py-1 text-sm shadow-xl"
    >
      {#each matches as c, i ((c.insert ?? c.name) + c.name)}
        <button
          type="button"
          onmousedown={(event) => {
            event.preventDefault();
            pick(c);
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
          <span class="flex min-w-0 flex-col">
            <span class="truncate" style={c.color ? `color: ${c.color}` : ''}>{c.name}</span>
            {#if c.hint}
              <span class="truncate text-[11px] text-zinc-500">{c.hint}</span>
            {/if}
          </span>
        </button>
      {/each}
    </div>
  {/if}
</div>
