<script lang="ts">
  import { loginHref } from '#lib/loginLink.ts';
  // Kommentare unter FÖDERIERTEN Videos: gelesen wird der vom Server
  // synchronisierte Origin-Thread, eigene Kommentare gehen per ActivityPub
  // an die Original-Instanz. Kein Bearbeiten (AP-Update ist nicht verlässlich
  // föderierbar) — nur Schreiben, Antworten und Löschen eigener Kommentare.
  import { apiFetch } from '#lib/api.ts';
  import { tick, untrack } from 'svelte';
  import { slide } from 'svelte/transition';
  import { goto } from '$app/navigation';
  import type { PublicUser } from '@meshtube/shared';
  import type { PublicComment as BaseComment } from '#lib/components/CommentSection.svelte';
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

  // local=true ⇒ von einem Nutzer DIESER Instanz (nur solche sind hier löschbar)
  type PublicComment = Omit<BaseComment, 'replies'> & {
    local: boolean;
    replies?: PublicComment[];
  };

  let {
    remoteVideoId,
    user,
    initialTotal,
    domain,
  }: {
    remoteVideoId: string;
    user: PublicUser | null;
    /** commentsCount aus dem Remote-Video — Platzhalter, bis die Liste geladen ist */
    initialTotal: number;
    /** Domain der Origin-Instanz (für den Föderations-Hinweis) */
    domain: string;
  } = $props();

  let comments = $state<PublicComment[]>([]);
  let total = $state(0);
  let loading = $state(true);
  let loadFailed = $state(false);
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

  const textareaClass =
    'border-line w-full resize-none overflow-hidden border-b bg-transparent pb-1.5 text-sm transition-colors outline-none placeholder:text-zinc-500 focus:border-zinc-100';
  const cancelBtnClass =
    'hover:bg-surface-3 rounded-full px-4 py-1.5 text-sm font-medium text-zinc-400 transition-colors hover:text-zinc-100';
  const primaryBtnClass =
    'bg-accent hover:bg-accent-hover rounded-full px-4 py-1.5 text-sm font-semibold text-white transition-colors disabled:cursor-not-allowed disabled:opacity-50';
  const actionLinkClass =
    'text-xs font-semibold text-zinc-400 transition-colors hover:text-zinc-100';

  // Erste Seite laden — bei Videowechsel (Navigation auf derselben Route) alles neu aufsetzen
  $effect(() => {
    const id = remoteVideoId;
    void reloadToken;
    comments = [];
    // untrack: Ein neu geladener Zähler der Seite darf nicht die Liste neu
    // aufsetzen und den getippten Entwurf verwerfen
    total = untrack(() => initialTotal);
    loading = true;
    loadFailed = false;
    composerActive = false;
    newText = '';
    replyingTo = null;
    expandedReplies = {};
    let cancelled = false;
    void apiFetch(`/api/v1/subscriptions/remote-videos/${id}/comments`)
      .then((res) => {
        if (!res.ok) throw new Error('load failed');
        return res.json() as Promise<{ items: PublicComment[]; total: number }>;
      })
      .then((page) => {
        if (cancelled) return;
        comments = page.items;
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

  async function apiMessage(res: Response, fallback: string): Promise<string> {
    const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
    return body?.error?.message ?? fallback;
  }

  async function submitComment() {
    const text = newText.trim();
    if (text === '' || submitting) return;
    submitting = true;
    try {
      const res = await apiFetch(`/api/v1/subscriptions/remote-videos/${remoteVideoId}/comments`, {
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

  function openReply(target: PublicComment) {
    if (!user) {
      void goto(loginHref());
      return;
    }
    replyText = '';
    replyingTo = target.id;
  }

  async function submitReply(parent: PublicComment) {
    const text = replyText.trim();
    if (text === '' || replySubmitting) return;
    replySubmitting = true;
    try {
      const res = await apiFetch(`/api/v1/subscriptions/remote-videos/${remoteVideoId}/comments`, {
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
      const res = await apiFetch(
        `/api/v1/subscriptions/remote-videos/${remoteVideoId}/comments/${comment.id}`,
        { method: 'DELETE' },
      );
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
  // Föderierte Kommentare kennen keine Reaktionen — nur Kopieren, Antworten, Löschen.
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
    const items: CommentMenuItem[] = [
      {
        key: 'copy',
        icon: 'copy',
        label: t('comments.copyText'),
        onSelect: () => void copyCommentText(comment),
      },
      {
        key: 'reply',
        icon: 'reply',
        label: t('comments.reply'),
        onSelect: () => openReply(parent ?? comment),
      },
    ];
    if (user && comment.local && (comment.author.id === user.id || user.role === 'admin')) {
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
  <p class="mt-0.5 text-xs text-zinc-500">
    {t('comments.federatedNote', { domain })}
  </p>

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
  {/if}

  {#snippet avatar(url: string | null, name: string, sizeClass: string)}
    <!-- LiveAvatar: Cache-Bust-Retry + Initiale-Fallback bei Ladefehlern -->
    <LiveAvatar avatarUrl={url} {name} pill={false} size={sizeClass} initialClass="text-xs" />
  {/snippet}

  {#snippet commentItem(comment: PublicComment, parent: PublicComment | null)}
    <div class="flex gap-3" out:slide={{ duration: 150 }}>
      {@render avatar(
        comment.author.avatarUrl,
        comment.author.displayName,
        parent ? 'h-7 w-7' : 'h-10 w-10',
      )}
      <div class="min-w-0 flex-1">
        <p class="flex flex-wrap items-baseline gap-x-2 text-[13px]">
          <span class="font-semibold">{comment.author.displayName}</span>
          <span class="text-xs text-zinc-500" use:tooltip={formatExactDateTime(comment.createdAt)}>
            {formatRelativeTime(comment.createdAt)}
          </span>
        </p>

        <!-- Twemoji-Rendering + @Mentions hervorgehoben. select-none + Callout
             aus: kein Markieren; Aktionen übers Kontextmenü. -->
        <p
          class="mt-0.5 text-sm break-words whitespace-pre-wrap select-none [-webkit-touch-callout:none]"
          use:mentionText={comment.text}
          use:pressMenu={{ onOpen: (e) => openMenu(e, comment, parent) }}
        ></p>
        <div class="mt-1 flex items-center gap-3">
          <button
            type="button"
            onclick={() => openReply(parent ?? comment)}
            class={actionLinkClass}
          >
            {t('comments.reply')}
          </button>
          {#if user && comment.local && (comment.author.id === user.id || user.role === 'admin')}
            <button
              type="button"
              onclick={() => removeComment(comment, parent)}
              class={actionLinkClass}
            >
              {t('common.delete')}
            </button>
          {/if}
        </div>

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
