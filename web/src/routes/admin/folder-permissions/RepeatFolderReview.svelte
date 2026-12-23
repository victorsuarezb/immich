<script lang="ts">
  import {
    dismissRepeat,
    getDefaultTarget,
    getLostViewers,
    getRepeats,
    getReview,
    getReviewPlace,
    newBatch,
    resolveRepeats,
    toReviewChoice,
    type RepeatGroup,
    type RepeatResult,
    type RepeatReview,
  } from '#lib/folder-permissions/repeats.ts';
  import type { FolderPermissionsText } from '#lib/folder-permissions/text.ts';
  import { Route } from '#lib/route.ts';
  import { getAssetMediaUrl } from '#lib/utils.ts';
  import { getByteUnitString } from '#lib/utils/byte-units.ts';
  import { AssetMediaSize } from '@immich/sdk';
  import { Button, LoadingSpinner, Text, modalManager, toastManager } from '@immich/ui';
  import { locale } from 'svelte-i18n';

  type Props = {
    kind: 'smaller' | 'similar';
    folders: [string, string];
    text: FolderPermissionsText;
    onSkipped: (skipped: RepeatResult['skipped']) => void;
    onChanged: () => Promise<void>;
  };

  let { kind, folders, text, onSkipped, onChanged }: Props = $props();

  const PAGE_SIZE = 50;
  const REQUEST_SIZE = 10;

  let groups = $state<RepeatGroup[] | null>(null);
  let viewers = $state<Record<string, string[]>>({});
  let chosen = $state<Record<string, string>>({});
  let checked = $state<Record<string, boolean>>({});
  let chosenTarget = $state<string>();
  let done = $state<number | null>(null);
  let busy = $state(false);
  let error = $state<string | null>(null);

  const reviews = $derived((groups ?? []).map((group) => getReview(group, folders, chosen)));
  const target = $derived(chosenTarget ?? getDefaultTarget(groups ?? [], folders));
  const isChecked = ({ key, doubts }: RepeatReview) => checked[key] ?? (kind === 'smaller' && doubts.length === 0);
  const selected = $derived(reviews.filter((review) => isChecked(review)));
  const count = $derived(selected.reduce((total, { copies }) => total + copies.length - 1, 0));
  const lostViewers = $derived([
    ...new Set(
      selected.flatMap((review) => getLostViewers(review.copies, getReviewPlace(review, target).ownerId, viewers)),
    ),
  ]);

  const load = async () => {
    try {
      const found: RepeatGroup[] = [];
      for (;;) {
        const page = await getRepeats({ kind, folders, offset: found.length, limit: PAGE_SIZE });
        found.push(...page.groups);
        viewers = { ...viewers, ...page.viewers };
        if (page.groups.length === 0 || found.length >= page.total) {
          break;
        }
      }
      groups = found;
      error = null;
    } catch (loadError) {
      error = (loadError as Error).message;
    }
  };

  const checkAll = (value: boolean) => {
    for (const { key, doubts } of reviews) {
      checked[key] = value && doubts.length === 0;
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
      await onChanged();
    }
  };

  const markDifferent = ({ key }: RepeatReview) => {
    const group = groups?.find(({ copies }) => key.split(',').every((id) => copies.some((copy) => copy.id === id)));
    if (group) {
      void run(async () => {
        await dismissRepeat(group.copies.map(({ id }) => id));
      });
    }
  };

  const remove = async () => {
    const choices = selected.map((review) => toReviewChoice(review, target));
    const prompt = text.repeats_review_confirm.replace('{count}', () => String(count));
    const confirmed = await modalManager.showDialog({
      prompt: lostViewers.length > 0 ? `${prompt} ${text.repeats_lost_viewers} ${lostViewers.join(', ')}.` : prompt,
      confirmText: text.repeats_remove,
    });
    if (!confirmed) {
      return;
    }
    await run(async () => {
      const batch = newBatch();
      const skipped: RepeatResult['skipped'] = [];
      done = 0;
      try {
        for (let index = 0; index < choices.length; index += REQUEST_SIZE) {
          const result = await resolveRepeats(choices.slice(index, index + REQUEST_SIZE), batch);
          done += result.removed;
          skipped.push(...result.skipped);
        }
      } finally {
        toastManager.success(`${text.repeats_removed}: ${done}`);
        onSkipped(skipped);
        done = null;
      }
    });
  };

  void load();
</script>

{#if error}
  <Text color="danger">{error}</Text>
{:else if !groups}
  <LoadingSpinner />
{:else}
  <Text class="mb-3" size="small" color="muted">
    {text.repeats_review_help}
    {kind === 'similar' ? text.repeats_review_similar : ''}
  </Text>
  <div class="mb-4 flex flex-wrap items-center gap-2 text-sm">
    <Button size="small" variant="outline" disabled={busy} onclick={() => checkAll(true)}>
      {text.repeats_review_check_all}
    </Button>
    <Button size="small" variant="outline" disabled={busy} onclick={() => checkAll(false)}>
      {text.repeats_review_check_none}
    </Button>
    <label class="flex max-w-full flex-wrap items-center gap-2">
      {text.repeats_review_target}
      <select
        class="max-w-full rounded-lg bg-subtle px-2 py-1"
        aria-label={text.repeats_review_target}
        value={target}
        disabled={busy}
        onchange={({ currentTarget }) => (chosenTarget = currentTarget.value)}
      >
        <option value="">{text.repeats_review_target_own}</option>
        {#each folders as folder (folder)}
          <option value={folder}>{folder}</option>
        {/each}
      </select>
    </label>
  </div>

  <ul class="grid grid-cols-1 gap-3 md:grid-cols-2 2xl:grid-cols-3">
    {#each reviews as review (review.key)}
      <li
        class="flex flex-col gap-2 rounded-xl border border-gray-200 p-3 dark:border-gray-700"
        data-testid="repeat-review"
      >
        <div class="grid grid-cols-2 gap-2">
          {#each review.copies as copy (copy.id)}
            <div class="flex min-w-0 flex-col gap-1 text-xs wrap-anywhere">
              <button
                type="button"
                aria-pressed={copy.id === review.keep.id}
                aria-label={`${text.repeats_keep}: ${copy.folder}/${copy.name}`}
                disabled={busy}
                class="relative rounded-md border-4 {copy.id === review.keep.id
                  ? 'border-primary'
                  : 'border-transparent'}"
                onclick={() => (chosen[review.key] = copy.id)}
              >
                <img
                  src={getAssetMediaUrl({ id: copy.id, size: AssetMediaSize.Preview })}
                  alt={copy.name}
                  loading="lazy"
                  class="h-40 w-full bg-subtle object-contain"
                />
                {#if copy.id === review.keep.id}
                  <span class="absolute inset-s-1 top-1 rounded-full bg-primary px-2 py-0.5 text-light">
                    {text.repeats_review_keeps}
                  </span>
                {/if}
              </button>
              <span class="font-semibold">
                {getByteUnitString(copy.size, $locale ?? undefined)} · {copy.width ?? '?'} × {copy.height ?? '?'}
              </span>
              <a class="underline" href={Route.viewAsset({ id: copy.id })} target="_blank" rel="noreferrer">
                {copy.name}
              </a>
              <span class="text-gray-500">{copy.folder}</span>
            </div>
          {/each}
        </div>
        {#each review.doubts as doubt (doubt)}
          <Text size="tiny" color="danger">{text[`repeats_doubt_${doubt}`]}</Text>
        {/each}
        <div class="mt-auto flex flex-wrap items-center justify-between gap-2">
          <label class="flex cursor-pointer items-center gap-2 text-sm font-medium">
            <input
              type="checkbox"
              checked={isChecked(review)}
              disabled={busy}
              onchange={({ currentTarget }) => (checked[review.key] = currentTarget.checked)}
            />
            {text.repeats_review_check}
          </label>
          <Button size="small" variant="ghost" disabled={busy} onclick={() => markDifferent(review)}>
            {text.repeats_review_different}
          </Button>
        </div>
      </li>
    {/each}
  </ul>

  <div
    class="sticky bottom-0 mt-4 flex flex-wrap items-center gap-3 border-t border-gray-200 bg-light py-3 dark:border-gray-700"
  >
    <Button size="small" disabled={busy || count === 0} loading={done !== null} onclick={() => void remove()}>
      {text.repeats_review_remove.replace('{count}', () => String(count))}
    </Button>
    {#if done !== null}
      <Text size="small">{text.repeats_bulk_progress} {done}</Text>
    {:else if lostViewers.length > 0}
      <Text size="small" color="danger" data-testid="repeat-review-lost">
        {text.repeats_lost_viewers}
        {lostViewers.join(', ')}
      </Text>
    {/if}
  </div>
{/if}
