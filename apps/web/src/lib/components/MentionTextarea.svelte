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
  import { apiFetch, resolveUrl } from '#lib/api.ts';
  import { emojiUrl } from '#lib/emoji.ts';
  import { loadEmojiPalette, matchEmojiShortcodes } from '#lib/emojiPalette.svelte.ts';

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
    emojiSuggest = false,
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
    /** :name-Emoji-Autovervollständigung aktivieren (z. B. in Kommentaren) */
    emojiSuggest?: boolean;
    onEnter?: () => void;
    onfocus?: (event: FocusEvent) => void;
  } = $props();

  let open = $state(false);
  // 'mention' = @-Erwähnung, 'emoji' = :name-Emoji-Shortcode (nur bei emojiSuggest)
  let mode = $state<'mention' | 'emoji'>('mention');
  let query = $state('');
  let start = $state(-1);
  let index = $state(0);
  let serverItems = $state<MentionCandidate[]>([]);
  let popoverEl: HTMLDivElement | undefined = $state();
  let popoverStyle = $state('');

  // Das Dropdown ist position:fixed und wählt seine Richtung nach dem
  // Viewport-Platz — sonst schneiden Scroll-Container es ab (z. B. das
  // Shorts-Kommentar-Panel, wo über dem Eingabefeld kaum Platz ist).
  function positionPopover() {
    const ta = element;
    if (!ta) return;
    const rect = ta.getBoundingClientRect();
    const margin = 8;
    const width = Math.min(256, window.innerWidth - 2 * margin);
    const left = Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin));
    const spaceBelow = window.innerHeight - rect.bottom - 2 * margin;
    const spaceAbove = rect.top - 2 * margin;
    if (spaceBelow >= 240 || spaceBelow >= spaceAbove) {
      const maxHeight = Math.max(120, Math.min(224, spaceBelow));
      popoverStyle = `left:${left}px; top:${rect.bottom + margin}px; width:${width}px; max-height:${maxHeight}px;`;
    } else {
      // nach oben: an der Unterkante verankern, damit das Dropdown auch bei
      // wenigen Einträgen direkt über dem Feld sitzt
      const maxHeight = Math.max(120, Math.min(224, spaceAbove));
      popoverStyle = `left:${left}px; bottom:${window.innerHeight - rect.top + margin}px; width:${width}px; max-height:${maxHeight}px;`;
    }
  }

  // Scrollt die Seite oder ein Panel, stimmt die fixe Position nicht mehr →
  // schließen (Scrollen INNERHALB des Dropdowns bleibt erlaubt).
  function onWindowScroll(event: Event) {
    if (!open) return;
    const target = event.target as Node | null;
    if (target && popoverEl && (target === popoverEl || popoverEl.contains(target))) return;
    open = false;
  }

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
    if (mode !== 'mention' || !remoteSuggest || !open || query.length === 0) {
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
    if (!open || mode !== 'mention') return [];
    const q = query.toLowerCase();
    const merged = candidates.filter((c) => c.name.toLowerCase().includes(q));
    for (const item of serverItems) {
      // Namensgleicher lokaler Kandidat (ohne eigenen Einfügetext) wird durch
      // den Server-Treffer ersetzt — der bringt den @handle mit, und nur
      // Handles lösen die Erwähnungs-Benachrichtigung aus.
      const sameName = merged.findIndex(
        (c) => !c.insert && c.name.toLowerCase() === item.name.toLowerCase(),
      );
      if (sameName >= 0) {
        merged[sameName] = item;
        continue;
      }
      const key = (item.insert ?? item.name).toLowerCase();
      if (merged.some((c) => (c.insert ?? c.name).toLowerCase() === key)) continue;
      merged.push(item);
    }
    return merged.slice(0, 8);
  });

  // :name-Emoji-Treffer (nur im emoji-Modus) + Länge der aktiven Liste (Tastatur)
  const emojiItems = $derived(open && mode === 'emoji' ? matchEmojiShortcodes(query) : []);
  const activeCount = $derived(mode === 'emoji' ? emojiItems.length : matches.length);
  $effect(() => {
    if (index >= activeCount) index = 0;
  });

  function updateMention() {
    const ta = element;
    if (!ta) {
      open = false;
      return;
    }
    const pos = ta.selectionStart ?? value.length;
    const before = value.slice(0, pos);
    // Emoji-Shortcode ':name' direkt am Cursor (opt-in) — Vorrang vor @. Davor
    // Zeilenanfang/Leerzeichen, danach ≥2 Buchstaben/Zahlen (so triggert weder
    // ':' allein noch eine Uhrzeit wie 12:30, deren ':' nach einer Ziffer steht).
    if (emojiSuggest) {
      const em = before.match(/(?:^|\s):([a-z0-9_+-]{2,30})$/i);
      if (em) {
        // Palette beim ersten `:name` nachladen — sie steckt nicht im Bundle.
        void loadEmojiPalette();
        mode = 'emoji';
        start = pos - em[1].length - 1;
        query = em[1];
        index = 0;
        open = true;
        positionPopover();
        return;
      }
    }
    // '@' + Teilwort direkt am Cursor (auch Sonderzeichen erlaubt, außer @ und :),
    // davor Zeilenanfang oder Leerzeichen
    const m = before.match(/(?:^|\s)@([^\s@:]{0,40})$/u);
    if (m) {
      mode = 'mention';
      start = pos - m[1].length - 1;
      query = m[1];
      index = 0;
      open = true;
      positionPopover();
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

  // Emoji-Shortcode einfügen: ':name' durch das Emoji ersetzen (kein Leerzeichen
  // danach — Emojis stehen inline).
  function pickEmoji(emoji: string) {
    const ta = element;
    if (start < 0 || !ta) return;
    const pos = ta.selectionStart ?? value.length;
    const after = value.slice(pos);
    value = `${value.slice(0, start)}${emoji}${after}`;
    open = false;
    const caret = start + emoji.length;
    void tick().then(() => {
      ta.focus();
      ta.setSelectionRange(caret, caret);
    });
  }

  // Aktuell markierten Eintrag wählen (je nach Modus Mention oder Emoji).
  function pickCurrent() {
    if (mode === 'emoji') {
      const it = emojiItems[index];
      if (it) pickEmoji(it.emoji);
    } else {
      const c = matches[index];
      if (c) pick(c);
    }
  }

  function onKeydown(event: KeyboardEvent) {
    if (open && activeCount > 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        index = (index + 1) % activeCount;
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        index = (index - 1 + activeCount) % activeCount;
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        pickCurrent();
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

<svelte:window onscrollcapture={onWindowScroll} onresize={() => (open = false)} />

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
    class={className}></textarea>
  {#if open && activeCount > 0}
    <div
      bind:this={popoverEl}
      style={popoverStyle}
      class="border-line bg-surface-2 fixed z-50 overflow-y-auto rounded-xl border py-1 text-sm shadow-xl"
    >
      {#if mode === 'emoji'}
        {#each emojiItems as it, i (it.emoji)}
          <button
            type="button"
            onmousedown={(event) => {
              event.preventDefault();
              pickEmoji(it.emoji);
            }}
            class="flex w-full items-center gap-2 px-3 py-1.5 text-left {i === index
              ? 'bg-surface-3'
              : 'hover:bg-surface-3'}"
          >
            <img src={emojiUrl(it.emoji)} alt={it.emoji} loading="lazy" class="h-5 w-5 shrink-0" />
            <span class="truncate text-zinc-300">:{it.code}:</span>
          </button>
        {/each}
      {:else}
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
      {/if}
    </div>
  {/if}
</div>
