<script lang="ts">
  import {
    dismissRepeat,
    getLostViewers,
    getRepeatScan,
    getRepeats,
    newBatch,
    planFolderChoices,
    resolveRepeats,
    startRepeatScan,
    type RepeatChoice,
    type RepeatKind,
    type RepeatPage,
    type RepeatResult,
    type RepeatScan,
  } from '#lib/folder-permissions/repeats.ts';
  import type { FolderPermissionsText } from '#lib/folder-permissions/text.ts';
  import { Button, LoadingSpinner, Text, modalManager, toastManager } from '@immich/ui';
  import { onDestroy } from 'svelte';
  import { locale } from 'svelte-i18n';
  import RepeatFolderReview from './RepeatFolderReview.svelte';
  import RepeatGroupCard from './RepeatGroupCard.svelte';

  let { text, pollMs = 3000 }: { text: FolderPermissionsText; pollMs?: number } = $props();

  const PAGE_SIZE = 20;
  const BULK_SIZE = 25;
  const kinds: RepeatKind[] = ['identical', 'smaller', 'similar'];

  let scan = $state<RepeatScan | null>(null);
  let page = $state<RepeatPage | null>(null);
  let kind = $state<RepeatKind>('identical');
  let pairKey = $state('');
  let offset = $state(0);
  let error = $state<string | null>(null);
  let busy = $state(false);
  let isOneByOne = $state(false);
  let bulkDone = $state<number | null>(null);
  let timer: ReturnType<typeof setTimeout> | undefined;

  const toKey = (folders: [string, string]) => folders.join('\n');
  const folders = $derived(page?.pairs.find((pair) => toKey(pair.folders) === pairKey)?.folders);

  const load = async () => {
    try {
      page = await getRepeats({ kind, folders, offset, limit: PAGE_SIZE });
      if (page.groups.length === 0 && offset > 0) {
        offset = Math.max(0, offset - PAGE_SIZE);
        page = await getRepeats({ kind, folders, offset, limit: PAGE_SIZE });
      }
      if (pairKey && !folders) {
        // The last photo of these two folders is done
        pairKey = '';
        page = await getRepeats({ kind, offset, limit: PAGE_SIZE });
      }
      error = null;
    } catch (loadError) {
      error = (loadError as Error).message;
    }
  };

  const refresh = async () => {
    const wasRunning = scan?.running ?? true;
    try {
      scan = await getRepeatScan();
      error = null;
    } catch (scanError) {
      error = (scanError as Error).message;
    }
    clearTimeout(timer);
    if (scan?.running) {
      timer = setTimeout(() => void refresh(), pollMs);
    } else if (wasRunning && scan?.scannedAt) {
      await load();
    }
  };

  const start = async () => {
    try {
      scan = await startRepeatScan();
      await refresh();
    } catch (startError) {
      error = (startError as Error).message;
    }
  };

  const select = async (change: { kind?: RepeatKind; pairKey?: string; offset?: number }) => {
    kind = change.kind ?? kind;
    pairKey = change.kind ? '' : (change.pairKey ?? pairKey);
    offset = change.offset ?? 0;
    await load();
  };

  const showSkipped = (skipped: RepeatResult['skipped']) => {
    for (const reason of new Set(skipped.map((skip) => skip.reason))) {
      const count = skipped.filter((skip) => skip.reason === reason).length;
      toastManager.warning(`${text.repeats_skipped}: ${count} (${text[`repeats_skip_${reason}`]})`);
    }
  };

  const run = async (action: () => Promise<void>) => {
    busy = true;
    try {
      await action();
    } catch (actionError) {
      toastManager.danger((actionError as Error).message);
    } finally {
      await load();
      busy = false;
    }
  };

  const remove = (choice: RepeatChoice) =>
    run(async () => {
      const { removed, skipped } = await resolveRepeats([choice]);
      if (removed > 0) {
        toastManager.success(`${text.repeats_removed}: ${removed}`);
      }
      showSkipped(skipped);
    });

  const keepAll = (ids: string[]) =>
    run(async () => {
      await dismissRepeat(ids);
    });

  const keepFolder = async (keep: string, from: string) => {
    if (!page || !folders) {
      return;
    }
    const pair = folders;
    const { total } = page;
    const copies = page.groups.flatMap((group) => group.copies);
    const owner = copies.find(({ folder }) => folder === keep)?.ownerId ?? '';
    const lost = getLostViewers(
      copies.filter(({ folder }) => folder === from),
      owner,
      page.viewers,
    );
    const prompt = text.repeats_bulk_confirm
      .replaceAll('{keep}', () => keep)
      .replace('{remove}', () => from)
      .replace('{count}', () => String(total));
    const confirmed = await modalManager.showDialog({
      prompt: lost.length > 0 ? `${prompt} ${text.repeats_lost_viewers} ${lost.join(', ')}.` : prompt,
      confirmText: text.repeats_remove,
    });
    if (!confirmed) {
      return;
    }
    await run(async () => {
      const batch = newBatch();
      const skipped: RepeatResult['skipped'] = [];
      let removed = 0;
      let start = 0;
      bulkDone = 0;
      try {
        for (;;) {
          const next = await getRepeats({ kind: 'identical', folders: pair, offset: start, limit: BULK_SIZE });
          if (next.groups.length === 0) {
            break;
          }
          const choices = planFolderChoices(next.groups, keep, from);
          const result = choices.length > 0 ? await resolveRepeats(choices, batch) : { removed: 0, skipped: [] };
          removed += result.removed;
          skipped.push(...result.skipped);
          bulkDone = removed;
          // A group with a third copy in another folder stays in the list, but no longer for these two folders
          start += next.groups.length - (choices.length - result.skipped.length);
        }
      } finally {
        bulkDone = null;
        toastManager.success(`${text.repeats_removed}: ${removed}`);
        showSkipped(skipped);
      }
    });
  };

  void refresh();

  onDestroy(() => clearTimeout(timer));
</script>

<Text class="mb-4" color="muted">{text.repeats_help}</Text>

{#if error}
  <Text class="mb-4" color="danger">{error}</Text>
{/if}

{#if !scan}
  <LoadingSpinner />
{:else}
  <div class="mb-6 flex flex-wrap items-center gap-4">
    <Button size="small" disabled={scan.running || busy} loading={scan.running} onclick={() => void start()}>
      {scan.scannedAt ? text.repeats_scan_again : text.repeats_scan}
    </Button>
    {#if scan.running}
      <Text size="small">
        {text.repeats_scanning}
        {#if scan.step}
          {text[`repeats_step_${scan.step}`]} ({scan.done} / {scan.total})
        {/if}
      </Text>
    {:else if scan.error}
      <Text size="small" color="danger">{text.repeats_scan_error}: {scan.error}</Text>
    {:else if scan.scannedAt}
      <Text size="small" color="muted">
        {text.repeats_last_scan}: {new Date(scan.scannedAt).toLocaleString($locale ?? undefined)}{scan.failed > 0
          ? `. ${scan.failed} ${text.repeats_unread}`
          : ''}
      </Text>
    {/if}
  </div>
{/if}

{#if page && scan?.scannedAt}
  <div class="mb-3 flex flex-wrap gap-2">
    {#each kinds as item (item)}
      <button
        type="button"
        aria-pressed={kind === item}
        disabled={busy}
        class="rounded-full px-3 py-1 text-sm {kind === item
          ? 'bg-primary text-light'
          : 'bg-subtle hover:bg-primary/20'}"
        onclick={() => void select({ kind: item })}
      >
        {text[`repeats_${item}`]} ({page.counts[item]})
      </button>
    {/each}
  </div>
  <Text class="mb-3" size="small" color="muted">{text[`repeats_${kind}_help`]}</Text>

  {#if page.pairs.length > 0}
    <label class="mb-4 flex flex-wrap items-center gap-2 text-sm">
      {text.repeats_folders}
      <select
        class="max-w-full rounded-lg bg-subtle px-2 py-1"
        aria-label={text.repeats_folders}
        value={pairKey}
        disabled={busy}
        onchange={({ currentTarget }) => void select({ pairKey: currentTarget.value })}
      >
        <option value="">{text.repeats_all_folders}</option>
        {#each page.pairs as pair (toKey(pair.folders))}
          <option value={toKey(pair.folders)}>{pair.folders.join('  ↔  ')} ({pair.count})</option>
        {/each}
      </select>
    </label>
  {/if}

  {#if kind === 'identical' && folders && page.total > 0}
    <div class="mb-4 flex flex-wrap items-center gap-2 text-sm">
      {text.repeats_bulk_help}
      <Button size="small" variant="outline" disabled={busy} onclick={() => void keepFolder(folders[0], folders[1])}>
        {folders[0]}
      </Button>
      <Button size="small" variant="outline" disabled={busy} onclick={() => void keepFolder(folders[1], folders[0])}>
        {folders[1]}
      </Button>
      {#if bulkDone !== null}
        <Text size="small">{text.repeats_bulk_progress} {bulkDone}</Text>
      {/if}
    </div>
  {/if}

  {#if kind !== 'identical' && folders}
    <Button class="mb-4" size="small" variant="outline" disabled={busy} onclick={() => (isOneByOne = !isOneByOne)}>
      {isOneByOne ? text.repeats_review_together : text.repeats_review_one_by_one}
    </Button>
  {/if}

  {#if kind !== 'identical' && folders && !isOneByOne}
    {#key `${kind}\n${pairKey}`}
      <RepeatFolderReview {kind} {folders} {text} onSkipped={showSkipped} onChanged={load} />
    {/key}
  {:else if page.groups.length === 0}
    <Text>{text.repeats_none}</Text>
  {:else}
    <ul class="flex flex-col gap-4">
      {#each page.groups as group (group.copies.map(({ id }) => id).join(','))}
        <RepeatGroupCard
          {group}
          {text}
          viewers={page.viewers}
          suggests={kind !== 'similar'}
          disabled={busy}
          onRemove={(choice) => void remove(choice)}
          onKeepAll={(ids) => void keepAll(ids)}
        />
      {/each}
    </ul>
    <div class="mt-4 flex items-center gap-3">
      <Button
        size="small"
        variant="outline"
        disabled={busy || offset === 0}
        onclick={() => void select({ offset: Math.max(0, offset - PAGE_SIZE) })}
      >
        {text.repeats_previous}
      </Button>
      <Text size="small">{text.repeats_page} {offset + 1}–{offset + page.groups.length} / {page.total}</Text>
      <Button
        size="small"
        variant="outline"
        disabled={busy || offset + PAGE_SIZE >= page.total}
        onclick={() => void select({ offset: offset + PAGE_SIZE })}
      >
        {text.repeats_next}
      </Button>
    </div>
  {/if}
{/if}
