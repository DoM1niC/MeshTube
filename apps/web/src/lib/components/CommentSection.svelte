<script lang="ts" module>
  // Spiegelt das PublicComment-Format der API (apps/server/src/services/engagement.ts)
  export type CommentReaction = 'like' | 'dislike';

  export interface PublicComment {
    id: string;
    text: string;
    createdAt: number;
    editedAt: number | null;
    parentId: string | null;
    likes: number;
    /** Dislikes sind bei uns — anders als bei YouTube — öffentlich sichtbar */
    dislikes: number;
    myReaction: CommentReaction | null;
    author: {
      id: string;
      displayName: string;
      avatarUrl: string | null;
      /** Instanz eines föderierten Autors (null/undefined = von hier) */
      domain?: string | null;
    };
    /** Antwort-Anzahl (nur bei Top-Level-Kommentaren gesetzt) */
    replyCount?: number;
    replies?: PublicComment[];
  }
</script>

<script lang="ts">
  import { loginHref } from '#lib/loginLink.ts';
  import { apiFetch } from '#lib/api.ts';
  import { tick, untrack } from 'svelte';
  import { slide } from 'svelte/transition';
  import { goto } from '$app/navigation';
  import type { PublicUser } from '@meshtube/shared';
  import { isModeratorRole } from '@meshtube/shared/constants';
  import CommentActionMenu from '#lib/components/CommentActionMenu.svelte';
  import type { CommentMenuItem } from '#lib/menu.ts';
  import EmojiPicker from '#lib/components/EmojiPicker.svelte';
  import LiveAvatar from '#lib/components/LiveAvatar.svelte';
  import MentionTextarea, { type MentionCandidate } from '#lib/components/MentionTextarea.svelte';
  import { mentionText } from '#lib/emoji.ts';
  import { formatExactDateTime, formatRelativeTime, formatViews } from '#lib/format.ts';
  import { t } from '#lib/i18n/index.svelte.ts';
  import { pressMenu, type PressMenuEvent } from '#lib/pressMenu.ts';
  import { tooltip } from '#lib/tooltip.ts';
  import { confirmDialog, toast } from '#lib/ui.svelte.ts';

  let {
    videoId,
    user,
    initialTotal,
    highlightCommentId = null,
  }: {
    videoId: string;
    user: PublicUser | null;
    /** commentsCount aus dem Video — Platzhalter, bis die erste Seite geladen ist */
    initialTotal: number;
    /** Aus einer Benachrichtigung: diesen Kommentar aufklappen, hinscrollen, kurz hervorheben */
    highlightCommentId?: string | null;
  } = $props();

  let comments = $state<PublicComment[]>([]);
  let total = $state(0);
  let nextCursor = $state<number | null>(null);
  let loading = $state(true);
  let loadFailed = $state(false);
  let loadingMore = $state(false);
  let reloadToken = $state(0);

  // Composer oben
  let composerActive = $state(false);
  let newText = $state('');
  let submitting = $state(false);
  let composerEl: HTMLTextAreaElement | undefined = $state();

  // Inline-Antwort (immer am Top-Level-Kommentar verankert)
  let replyingTo = $state<string | null>(null);
  let replyText = $state('');
  let replySubmitting = $state(false);
  let replyEl: HTMLTextAreaElement | undefined = $state();

  // Inline-Bearbeitung
  let editingId = $state<string | null>(null);
  let editText = $state('');
  let editSubmitting = $state(false);
  let editEl: HTMLTextAreaElement | undefined = $state();

  // Emoji an der Cursor-Position einfügen, Fokus + Auswahl wiederherstellen
  function insertEmoji(
    el: HTMLTextAreaElement | undefined,
    current: string,
    emoji: string,
  ): string {
    if (!el) return current + emoji;
    const start = el.selectionStart ?? current.length;
    const end = el.selectionEnd ?? start;
    const next = current.slice(0, start) + emoji + current.slice(end);
    void tick().then(() => {
      el.focus();
      const pos = start + emoji.length;
      el.setSelectionRange(pos, pos);
    });
    return next;
  }

  // @-Erwähnungs-Vorschläge: Autoren der geladenen Kommentare (Name + Avatar)
  const mentionCandidates = $derived.by<MentionCandidate[]>(() => {
    const seen: Record<string, boolean> = {};
    const out: MentionCandidate[] = [];
    const add = (author: PublicComment['author']) => {
      if (!seen[author.displayName]) {
        seen[author.displayName] = true;
        out.push({ name: author.displayName, avatarUrl: author.avatarUrl });
      }
    };
    for (const c of comments) {
      add(c.author);
      for (const r of c.replies ?? []) add(r.author);
    }
    return out;
  });

  // aufgeklappte Antwort-Stränge (Top-Level-Kommentar-ID → sichtbar)
  let expandedReplies = $state<Record<string, boolean>>({});

  // Aus einer Benachrichtigung angesteuerter Kommentar: sobald die Liste geladen
  // ist, den Strang aufklappen (falls Antwort), hinscrollen und kurz hervorheben.
  let highlightedId = $state<string | null>(null);
  let handledHighlight: string | null = null; // absichtlich nicht-reaktiv: nur einmal je Ziel
  $effect(() => {
    const target = highlightCommentId;
    if (!target || loading || handledHighlight === target) return;
    let parentId: string | null = null;
    let found = comments.some((c) => c.id === target);
    if (!found) {
      for (const c of comments) {
        if ((c.replies ?? []).some((r) => r.id === target)) {
          found = true;
          parentId = c.id;
          break;
        }
      }
    }
    if (!found) return; // noch nicht auf der geladenen Seite → Panel bleibt offen, ohne Highlight
    handledHighlight = target;
    if (parentId) expandedReplies[parentId] = true;
    highlightedId = target;
    // Erst NACH der Aufklapp-Slide-Transition (150 ms) scrollen — sonst rechnet der
    // Scroll auf der halb ausgeklappten Höhe. Gezielt nur den Kommentar-Scroll-
    // container bewegen: scrollIntoView würde auf der Shorts-Seite den Snap-Feed
    // mitscrollen. Kein Container gefunden (Watch-Seite) → Fenster-Fallback.
    setTimeout(() => {
      const node = document.getElementById(`comment-${target}`);
      if (!node) return;
      let scroller: HTMLElement | null = node.parentElement;
      while (scroller) {
        const oy = getComputedStyle(scroller).overflowY;
        if ((oy === 'auto' || oy === 'scroll') && scroller.scrollHeight > scroller.clientHeight)
          break;
        scroller = scroller.parentElement;
      }
      if (scroller) {
        const nr = node.getBoundingClientRect();
        const sr = scroller.getBoundingClientRect();
        const top =
          scroller.scrollTop + (nr.top - sr.top) - scroller.clientHeight / 2 + nr.height / 2;
        scroller.scrollTo({ top, behavior: 'smooth' });
      } else {
        node.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    }, 300);
    setTimeout(() => {
      if (highlightedId === target) highlightedId = null;
    }, 4000);
  });

  const textareaClass =
    'border-line w-full resize-none overflow-hidden border-b bg-transparent pb-1.5 text-sm transition-colors outline-none placeholder:text-zinc-500 focus:border-zinc-100';
  const cancelBtnClass =
    'hover:bg-surface-3 rounded-full px-4 py-1.5 text-sm font-medium text-zinc-400 transition-colors hover:text-zinc-100';
  const primaryBtnClass =
    'bg-accent hover:bg-accent-hover rounded-full px-4 py-1.5 text-sm font-semibold text-white transition-colors disabled:cursor-not-allowed disabled:opacity-50';
  const actionLinkClass =
    'text-xs font-semibold text-zinc-400 transition-colors hover:text-zinc-100';

  async function fetchPage(cursor: number | null) {
    const url =
      cursor === null
        ? `/api/v1/videos/${videoId}/comments`
        : `/api/v1/videos/${videoId}/comments?cursor=${cursor}`;
    const res = await apiFetch(url);
    if (!res.ok) throw new Error('load failed');
    return (await res.json()) as {
      items: PublicComment[];
      nextCursor: number | null;
      total: number;
    };
  }

  // Erste Seite laden — bei Videowechsel (Navigation auf derselben Route) alles neu aufsetzen
  $effect(() => {
    void videoId;
    void reloadToken;
    comments = [];
    nextCursor = null;
    // untrack: Ein neu geladener Zähler der Seite (anderer Kommentar kam dazu)
    // darf nicht die Liste neu aufsetzen und den getippten Entwurf verwerfen
    total = untrack(() => initialTotal);
    loading = true;
    loadFailed = false;
    composerActive = false;
    newText = '';
    replyingTo = null;
    editingId = null;
    expandedReplies = {};
    let cancelled = false;
    void fetchPage(null)
      .then((page) => {
        if (cancelled) return;
        comments = page.items;
        nextCursor = page.nextCursor;
        total = page.total;
        loading = false;
      })
      .catch(() => {
        if (cancelled) return;
        loadFailed = true;
        loading = false;
      });
    return () => {
      cancelled = true;
    };
  });

  async function loadMore() {
    if (loadingMore || nextCursor === null) return;
    const id = videoId;
    const token = reloadToken;
    loadingMore = true;
    try {
      const page = await fetchPage(nextCursor);
      // Anderes Video oder Liste inzwischen neu aufgesetzt → Seite gehört nicht mehr dazu
      if (id !== videoId || token !== reloadToken) return;
      comments = [...comments, ...page.items];
      nextCursor = page.nextCursor;
      total = page.total;
    } catch {
      toast(t('comments.loadMoreFailed'), 'error');
    } finally {
      loadingMore = false;
    }
  }

  async function apiMessage(res: Response, fallback: string): Promise<string> {
    const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
    return body?.error?.message ?? fallback;
  }

  async function submitComment() {
    const text = newText.trim();
    if (text === '' || submitting) return;
    submitting = true;
    try {
      const res = await apiFetch(`/api/v1/videos/${videoId}/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      if (res.ok) {
        const created = (await res.json()) as PublicComment;
        created.replies = [];
        created.replyCount = 0;
        comments = [created, ...comments];
        total += 1;
        newText = '';
        composerActive = false;
      } else {
        toast(await apiMessage(res, t('comments.saveFailed')), 'error');
      }
    } catch {
      toast(t('comments.saveFailed'), 'error');
    } finally {
      submitting = false;
    }
  }

  // Optimistischer Reaktions-Toggle (gleiche Reaktion = weg, andere = Wechsel);
  // bei Fehler wird der Serverstand einfach nicht übernommen → zurückrollen
  async function react(comment: PublicComment, type: CommentReaction) {
    if (!user) {
      void goto(loginHref());
      return;
    }
    const prev = { likes: comment.likes, dislikes: comment.dislikes, my: comment.myReaction };
    if (comment.myReaction === type) {
      comment.myReaction = null;
      comment[type === 'like' ? 'likes' : 'dislikes'] -= 1;
    } else {
      if (comment.myReaction === 'like') comment.likes -= 1;
      if (comment.myReaction === 'dislike') comment.dislikes -= 1;
      comment.myReaction = type;
      comment[type === 'like' ? 'likes' : 'dislikes'] += 1;
    }
    const res = await apiFetch(`/api/v1/comments/${comment.id}/reaction`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type }),
    }).catch(() => null);
    if (res?.ok) {
      const body = (await res.json()) as {
        likes: number;
        dislikes: number;
        myReaction: CommentReaction | null;
      };
      comment.likes = body.likes;
      comment.dislikes = body.dislikes;
      comment.myReaction = body.myReaction;
    } else {
      comment.likes = prev.likes;
      comment.dislikes = prev.dislikes;
      comment.myReaction = prev.my;
      toast(t('watch.actionFailed'), 'error');
    }
  }

  function openReply(target: PublicComment) {
    if (!user) {
      void goto(loginHref());
      return;
    }
    editingId = null;
    replyText = '';
    replyingTo = target.id;
  }

  async function submitReply(parent: PublicComment) {
    const text = replyText.trim();
    if (text === '' || replySubmitting) return;
    replySubmitting = true;
    try {
      const res = await apiFetch(`/api/v1/videos/${videoId}/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, parentId: parent.id }),
      });
      if (res.ok) {
        const created = (await res.json()) as PublicComment;
        parent.replies = [...(parent.replies ?? []), created];
        parent.replyCount = parent.replies.length;
        total += 1;
        replyingTo = null;
        replyText = '';
        // damit die frische Antwort auch in eingeklappten Strängen sichtbar wird
        expandedReplies[parent.id] = true;
      } else {
        toast(await apiMessage(res, t('comments.replyFailed')), 'error');
      }
    } catch {
      toast(t('comments.replyFailed'), 'error');
    } finally {
      replySubmitting = false;
    }
  }

  function startEdit(comment: PublicComment) {
    replyingTo = null;
    editText = comment.text;
    editingId = comment.id;
  }

  async function submitEdit(comment: PublicComment) {
    const text = editText.trim();
    if (text === '' || editSubmitting) return;
    editSubmitting = true;
    try {
      const res = await apiFetch(`/api/v1/comments/${comment.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      if (res.ok) {
        const updated = (await res.json()) as PublicComment;
        comment.text = updated.text;
        comment.editedAt = updated.editedAt;
        editingId = null;
      } else {
        toast(await apiMessage(res, t('comments.updateFailed')), 'error');
      }
    } catch {
      toast(t('comments.updateFailed'), 'error');
    } finally {
      editSubmitting = false;
    }
  }

  async function removeComment(comment: PublicComment, parent: PublicComment | null) {
    const replyCount = parent ? 0 : (comment.replies?.length ?? 0);
    const ok = await confirmDialog({
      title: t('comments.deleteTitle'),
      message:
        replyCount === 0
          ? t('comments.deleteMessage')
          : replyCount === 1
            ? t('comments.deleteMessageOneReply')
            : t('comments.deleteMessageManyReplies', { count: replyCount }),
      confirmLabel: t('common.delete'),
      danger: true,
    });
    if (!ok) return;
    try {
      const res = await apiFetch(`/api/v1/comments/${comment.id}`, { method: 'DELETE' });
      if (res.ok) {
        if (parent) {
          parent.replies = (parent.replies ?? []).filter((r) => r.id !== comment.id);
          parent.replyCount = parent.replies.length;
          total = Math.max(0, total - 1);
        } else {
          comments = comments.filter((c) => c.id !== comment.id);
          total = Math.max(0, total - 1 - replyCount);
        }
        toast(t('comments.deleted'), 'success');
      } else {
        toast(await apiMessage(res, t('comments.deleteFailed')), 'error');
      }
    } catch {
      toast(t('comments.deleteFailed'), 'error');
    }
  }

  // Nach dem Fokus (und dem Erscheinen der Tastatur) das Feld ins Sichtfeld
  // rücken — sonst verdeckt die mobile Tastatur den Composer.
  function scrollFieldIntoView(node: HTMLElement) {
    setTimeout(() => node.scrollIntoView({ block: 'center', behavior: 'smooth' }), 350);
  }

  // ── Kontextmenü (Rechtsklick / Langdruck) je Kommentar ──
  let menuOpen = $state(false);
  let menuVariant = $state<PressMenuEvent['variant']>('popover');
  let menuX = $state(0);
  let menuY = $state(0);
  let menuTitle = $state('');
  let menuItems = $state<CommentMenuItem[]>([]);

  async function copyCommentText(comment: PublicComment) {
    try {
      await navigator.clipboard.writeText(comment.text);
      toast(t('comments.copied'), 'success');
    } catch {
      toast(t('player.copyFailed'), 'error');
    }
  }

  function openMenu(event: PressMenuEvent, comment: PublicComment, parent: PublicComment | null) {
    // Während der Inline-Bearbeitung kein Menü — der Textbereich soll editierbar bleiben
    if (editingId === comment.id) return;
    const items: CommentMenuItem[] = [
      {
        key: 'copy',
        icon: 'copy',
        label: t('comments.copyText'),
        onSelect: () => void copyCommentText(comment),
      },
      {
        key: 'like',
        icon: 'like',
        active: comment.myReaction === 'like',
        label: comment.myReaction === 'like' ? t('comments.unlike') : t('watch.like'),
        onSelect: () => void react(comment, 'like'),
      },
      {
        key: 'dislike',
        icon: 'dislike',
        active: comment.myReaction === 'dislike',
        label: comment.myReaction === 'dislike' ? t('comments.undislike') : t('watch.dislike'),
        onSelect: () => void react(comment, 'dislike'),
      },
      {
        key: 'reply',
        icon: 'reply',
        label: t('comments.reply'),
        onSelect: () => openReply(parent ?? comment),
      },
    ];
    if (user && comment.author.id === user.id) {
      items.push({
        key: 'edit',
        icon: 'edit',
        label: t('comments.edit'),
        onSelect: () => startEdit(comment),
      });
    }
    if (user && (comment.author.id === user.id || isModeratorRole(user.role))) {
      items.push({
        key: 'delete',
        icon: 'delete',
        danger: true,
        label: t('common.delete'),
        onSelect: () => void removeComment(comment, parent),
      });
    }
    menuItems = items;
    menuVariant = event.variant;
    menuX = event.x;
    menuY = event.y;
    menuTitle = comment.author.displayName;
    menuOpen = true;
  }
</script>

<section class="mt-6">
  <h2 class="text-lg font-bold">
    {total === 1 ? t('comments.countOne') : t('comments.countMany', { count: formatViews(total) })}
  </h2>

  <!-- Eingabe (oben) -->
  {#if user}
    <div class="mt-4 flex gap-3">
      {@render avatar(user.avatarUrl, user.displayName, 'h-10 w-10')}
      <div class="min-w-0 flex-1">
        <MentionTextarea
          bind:element={composerEl}
          bind:value={newText}
          candidates={mentionCandidates}
          emojiSuggest
          autogrow
          onfocus={(e) => {
            composerActive = true;
            scrollFieldIntoView(e.currentTarget as HTMLElement);
          }}
          maxlength={2000}
          placeholder={t('comments.addPlaceholder')}
          class="{textareaClass} pt-2"
        />
        {#if composerActive || newText.length > 0}
          <div
            class="mt-2 flex items-center justify-between gap-2"
            transition:slide={{ duration: 150 }}
          >
            <EmojiPicker onPick={(emoji) => (newText = insertEmoji(composerEl, newText, emoji))} />
            <div class="flex items-center gap-2">
              <button
                type="button"
                onclick={() => {
                  newText = '';
                  composerActive = false;
                }}
                class={cancelBtnClass}
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                onclick={submitComment}
                disabled={newText.trim() === '' || submitting}
                class={primaryBtnClass}
              >
                {t('comments.submit')}
              </button>
            </div>
          </div>
        {/if}
      </div>
    </div>
  {:else}
    <p class="border-line mt-4 border-b pb-3 text-sm text-zinc-400">
      <a href={loginHref()} class="text-accent-text font-semibold hover:underline"
        >{t('comments.signInLink')}</a
      >{t('comments.signInToComment')}
    </p>
  {/if}

  <!-- Liste -->
  {#if loading}
    <div class="mt-6 space-y-5">
      {#each Array(3) as _, i (i)}
        <div class="flex gap-3">
          <div class="bg-surface-3 shimmer h-10 w-10 shrink-0 rounded-full"></div>
          <div class="w-full space-y-2 pt-1">
            <div class="bg-surface-3 shimmer h-3 w-40 rounded"></div>
            <div class="bg-surface-3 shimmer h-3 w-4/5 rounded"></div>
          </div>
        </div>
      {/each}
    </div>
  {:else if loadFailed}
    <p class="mt-6 text-sm text-zinc-500">
      {t('comments.loadFailed')}
      <button
        type="button"
        onclick={() => (reloadToken += 1)}
        class="ml-1 font-semibold text-zinc-300 transition-colors hover:text-zinc-100"
      >
        {t('comments.retry')}
      </button>
    </p>
  {:else if comments.length === 0}
    <p class="mt-6 text-sm text-zinc-500">{t('comments.empty')}</p>
  {:else}
    <div class="mt-6 space-y-5">
      {#each comments as comment (comment.id)}
        {@render commentItem(comment, null)}
      {/each}
    </div>
    {#if nextCursor !== null}
      <button
        type="button"
        onclick={loadMore}
        disabled={loadingMore}
        class="border-line hover:bg-surface-3 mt-5 rounded-full border px-4 py-1.5 text-sm font-medium text-zinc-300 transition-colors disabled:opacity-60 hover:text-zinc-100"
      >
        {loadingMore ? t('common.loading') : t('comments.loadMore')}
      </button>
    {/if}
  {/if}

  {#snippet avatar(url: string | null, name: string, sizeClass: string)}
    <!-- LiveAvatar: Cache-Bust-Retry + Initiale-Fallback bei Ladefehlern -->
    <LiveAvatar avatarUrl={url} {name} pill={false} size={sizeClass} initialClass="text-xs" />
  {/snippet}

  {#snippet commentItem(comment: PublicComment, parent: PublicComment | null)}
    <div
      id={`comment-${comment.id}`}
      class="flex gap-3 rounded-lg transition-colors duration-700 {highlightedId === comment.id
        ? 'bg-accent/10'
        : ''}"
      out:slide={{ duration: 150 }}
    >
      {@render avatar(
        comment.author.avatarUrl,
        comment.author.displayName,
        parent ? 'h-7 w-7' : 'h-10 w-10',
      )}
      <div class="min-w-0 flex-1">
        <p class="flex flex-wrap items-baseline gap-x-2 text-[13px]">
          <span class="font-semibold">{comment.author.displayName}</span>
          {#if comment.author.domain}
            <!-- Föderierter Autor: Instanz sichtbar machen (wie im Fediverse üblich) -->
            <span class="text-xs text-zinc-500">@{comment.author.domain}</span>
          {/if}
          <span class="text-xs text-zinc-500" use:tooltip={formatExactDateTime(comment.createdAt)}>
            {formatRelativeTime(comment.createdAt)}
          </span>
          {#if comment.editedAt !== null}
            <span class="text-xs text-zinc-500" use:tooltip={formatExactDateTime(comment.editedAt)}>
              {t('comments.edited')}
            </span>
          {/if}
        </p>

        {#if editingId === comment.id}
          <div class="mt-2">
            <MentionTextarea
              bind:element={editEl}
              bind:value={editText}
              candidates={mentionCandidates}
              emojiSuggest
              autogrow
              autofocus
              maxlength={2000}
              class={textareaClass}
            />
            <div class="mt-2 flex items-center justify-between gap-2">
              <EmojiPicker onPick={(emoji) => (editText = insertEmoji(editEl, editText, emoji))} />
              <div class="flex items-center gap-2">
                <button type="button" onclick={() => (editingId = null)} class={cancelBtnClass}>
                  {t('common.cancel')}
                </button>
                <button
                  type="button"
                  onclick={() => submitEdit(comment)}
                  disabled={editText.trim() === '' || editSubmitting}
                  class={primaryBtnClass}
                >
                  {t('common.save')}
                </button>
              </div>
            </div>
          </div>
        {:else}
          <!-- Twemoji-Rendering + @Mentions hervorgehoben. select-none + Callout
               aus: kein Markieren; Aktionen laufen übers Kontextmenü
               (Rechtsklick / Langdruck). -->
          <p
            class="mt-0.5 text-sm break-words whitespace-pre-wrap select-none [-webkit-touch-callout:none]"
            use:mentionText={comment.text}
            use:pressMenu={{ onOpen: (e) => openMenu(e, comment, parent) }}
          ></p>
          <div class="mt-1 flex items-center gap-3">
            <button
              type="button"
              onclick={() => void react(comment, 'like')}
              aria-pressed={comment.myReaction === 'like'}
              use:tooltip={comment.myReaction === 'like' ? t('comments.unlike') : t('watch.like')}
              class="flex items-center gap-1 text-xs font-semibold transition-colors {comment.myReaction ===
              'like'
                ? 'text-accent-text'
                : 'text-zinc-400 hover:text-zinc-100'}"
            >
              <svg
                class="h-3.5 w-3.5"
                viewBox="0 0 24 24"
                fill={comment.myReaction === 'like' ? 'currentColor' : 'none'}
                stroke="currentColor"
                stroke-width="1.8"
              >
                <path
                  stroke-linejoin="round"
                  d="M7 11v9m0-9 3.8-7.1a1.7 1.7 0 0 1 3.2.8V9h4.9a2 2 0 0 1 2 2.4l-1.3 6.5a2 2 0 0 1-2 1.6H7m0-9H4a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h3"
                />
              </svg>
              {#if comment.likes > 0}
                <span class="tabular-nums">{formatViews(comment.likes)}</span>
              {/if}
            </button>
            <button
              type="button"
              onclick={() => void react(comment, 'dislike')}
              aria-pressed={comment.myReaction === 'dislike'}
              use:tooltip={comment.myReaction === 'dislike'
                ? t('comments.undislike')
                : t('watch.dislike')}
              class="flex items-center gap-1 text-xs font-semibold transition-colors {comment.myReaction ===
              'dislike'
                ? 'text-accent-text'
                : 'text-zinc-400 hover:text-zinc-100'}"
            >
              <!-- gespiegelter Daumen (nach unten) -->
              <svg
                class="h-3.5 w-3.5 rotate-180"
                viewBox="0 0 24 24"
                fill={comment.myReaction === 'dislike' ? 'currentColor' : 'none'}
                stroke="currentColor"
                stroke-width="1.8"
              >
                <path
                  stroke-linejoin="round"
                  d="M7 11v9m0-9 3.8-7.1a1.7 1.7 0 0 1 3.2.8V9h4.9a2 2 0 0 1 2 2.4l-1.3 6.5a2 2 0 0 1-2 1.6H7m0-9H4a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h3"
                />
              </svg>
              {#if comment.dislikes > 0}
                <span class="tabular-nums">{formatViews(comment.dislikes)}</span>
              {/if}
            </button>
            <button
              type="button"
              onclick={() => openReply(parent ?? comment)}
              class={actionLinkClass}
            >
              {t('comments.reply')}
            </button>
            {#if user && comment.author.id === user.id}
              <button type="button" onclick={() => startEdit(comment)} class={actionLinkClass}>
                {t('comments.edit')}
              </button>
            {/if}
            {#if user && (comment.author.id === user.id || isModeratorRole(user.role))}
              <button
                type="button"
                onclick={() => removeComment(comment, parent)}
                class={actionLinkClass}
              >
                {t('common.delete')}
              </button>
            {/if}
          </div>
        {/if}

        <!-- Inline-Antwort-Eingabe (nur an Top-Level-Kommentaren verankert) -->
        {#if !parent && replyingTo === comment.id && user}
          <div class="mt-3 flex gap-3" transition:slide={{ duration: 150 }}>
            {@render avatar(user.avatarUrl, user.displayName, 'h-7 w-7')}
            <div class="min-w-0 flex-1">
              <MentionTextarea
                bind:element={replyEl}
                bind:value={replyText}
                candidates={mentionCandidates}
                emojiSuggest
                autogrow
                autofocus
                maxlength={2000}
                placeholder={t('comments.replyPlaceholder')}
                class={textareaClass}
              />
              <div class="mt-2 flex items-center justify-between gap-2">
                <EmojiPicker
                  onPick={(emoji) => (replyText = insertEmoji(replyEl, replyText, emoji))}
                />
                <div class="flex items-center gap-2">
                  <button type="button" onclick={() => (replyingTo = null)} class={cancelBtnClass}>
                    {t('common.cancel')}
                  </button>
                  <button
                    type="button"
                    onclick={() => submitReply(comment)}
                    disabled={replyText.trim() === '' || replySubmitting}
                    class={primaryBtnClass}
                  >
                    {t('comments.reply')}
                  </button>
                </div>
              </div>
            </div>
          </div>
        {/if}

        <!-- Antworten -->
        {#if !parent && comment.replies && comment.replies.length > 0}
          {@const expanded = comment.replies.length <= 2 || expandedReplies[comment.id] === true}
          {#if comment.replies.length > 2}
            <button
              type="button"
              onclick={() => (expandedReplies[comment.id] = !expandedReplies[comment.id])}
              class="text-accent-text mt-2 flex items-center gap-1 text-[13px] font-semibold"
            >
              <svg
                class="h-4 w-4 transition-transform {expanded ? 'rotate-180' : ''}"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
              >
                <path stroke-linecap="round" stroke-linejoin="round" d="m6 9 6 6 6-6" />
              </svg>
              {expanded
                ? t('comments.hideReplies')
                : t('comments.showReplies', { count: formatViews(comment.replies.length) })}
            </button>
          {/if}
          {#if expanded}
            <div class="mt-3 space-y-4" transition:slide={{ duration: 150 }}>
              {#each comment.replies as reply (reply.id)}
                {@render commentItem(reply, comment)}
              {/each}
            </div>
          {/if}
        {/if}
      </div>
    </div>
  {/snippet}

  <CommentActionMenu
    bind:open={menuOpen}
    variant={menuVariant}
    x={menuX}
    y={menuY}
    title={menuTitle}
    items={menuItems}
  />
</section>
